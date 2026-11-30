import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db/prisma";
import { isCollectiveStockmanImport, stockmanSource } from "./order-policy";
import { maintenanceDigest } from "./global-import/maintenance";
import { ResolutionError } from "./global-import/runtime-errors";

const blockedText = new Set(["PM30R/1", "PSE12NM800", "PSE12NM1600", "PSE12NM2000"]);
const string = z.string().trim().min(1).max(2000);
const asset = z.url().max(2000).refine(value => {
  const url = new URL(value);
  return url.protocol === "https:" && ["stockman.fr","www.stockman.fr"].includes(url.hostname)
    && !url.username && !url.password && !/(?:tarif|pricelist|price.list|tariff)/i.test(url.pathname);
});
const pathKey = (value: string) => {
  try { const url = new URL(value); return decodeURIComponent(url.pathname).replace(/^\/(fr|en)\//i,"/").toLowerCase(); }
  catch { return value; }
};
const nameKey = (value: string) => value.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().trim();
const variant = z.object({
  variantId: z.string().uuid(), reference: z.string().min(1).max(80), expectedUpdatedAt: z.iso.datetime(),
  changes: z.object({
    images: z.array(z.object({url:asset, proof:string})).max(24),
    documents: z.array(z.object({url:asset, proof:string, type:z.literal("TECHNICAL_SHEET")})).max(24),
    features: z.array(z.object({label:z.string().min(1).max(250), value:string, source:asset})).max(100),
    text: z.object({currentDescription:z.string(), proposedDescription:z.string().min(1).max(15000),
      currentName:z.string(), proposedName:z.string().min(1).max(500)}).nullable(),
  }),
});
export const draftEnrichmentManifest = z.object({
  runId: z.uuid(), families: z.array(z.object({
    productId:z.uuid(), expectedUpdatedAt: z.iso.datetime(), variants:z.array(variant).min(1).max(200),
  })).min(1).max(100),
});
type Enrichment = z.infer<typeof draftEnrichmentManifest>;
type Tx = Prisma.TransactionClient;
const fail = (message: string) => { throw new ResolutionError("ENRICHMENT_REVIEW_REQUIRED", message, 409); };
const bag = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const snapshot = { name:true, label:true, updatedAt:true, sourceData:true, features:{select:{id:true,label:true,value:true},orderBy:{id:"asc"}} } as const;
const snapshotHash = <T extends {updatedAt: Date}>(row:T) => maintenanceDigest({...row,updatedAt:row.updatedAt.toISOString()});

async function calculate(tx: Tx, input: Enrichment) {
  const ids = input.families.map(family => family.productId);
  const requested = input.families.flatMap(family => family.variants.map(entry => entry.variantId));
  if (new Set(ids).size !== ids.length || new Set(requested).size !== requested.length) fail("Identifiants en doublon dans le lot.");
  const run = await tx.auditLog.findFirst({ where: { entityId: input.runId, action: "STOCKMAN_V297_RUN" }, select:{id:true} });
  if (!run) fail("Le journal d’import est introuvable.");
  const created = await tx.auditLog.findMany({ where: { entityId: input.runId, action: "STOCKMAN_V297_CREATED" }, select:{metadata:true} });
  const importedIds = new Set(created.map(row=>bag(row.metadata).productId));
  const parents = await tx.product.findMany({ where: { id: { in: ids } }, select: {
    id:true, publicationStatus:true, publishedAt:true, updatedAt:true, sourceData:true, supplier: { select:{slug:true} },
    variants:{ where:{id:{in:requested}}, select:{id:true,code:true,...snapshot} },
  } });
  return input.families.flatMap(family => {
    const parent = parents.find(row=>row.id===family.productId);
    if (!parent || !importedIds.has(parent.id) || parent.supplier?.slug !== "stockman" || parent.publicationStatus !== "DRAFT" ||
        parent.publishedAt || !isCollectiveStockmanImport(parent.sourceData) || bag(bag(parent.sourceData).v297).runId !== input.runId ||
        parent.updatedAt.toISOString() !== family.expectedUpdatedAt) return fail("Un parent a changé ou ne fait pas partie des brouillons autorisés.");
    return family.variants.map(entry => {
      const existing = parent.variants.find(row=>row.id===entry.variantId);
      if (!existing || existing.code !== entry.reference || !isCollectiveStockmanImport(existing.sourceData) ||
          bag(bag(existing.sourceData).v297).runId !== input.runId || existing.updatedAt.toISOString() !== entry.expectedUpdatedAt) {
        return fail("Une variante a changé ou ne fait pas partie du lot.");
      }
      const stockman = stockmanSource(existing.sourceData);
      const beforeImages = Array.isArray(stockman.images) ? stockman.images.filter((item):item is string=>typeof item==="string") : [];
      const beforeDocs = Array.isArray(stockman.documents) ? stockman.documents : [];
      const imageKeys = new Set(beforeImages.map(pathKey));
      const docKeys = new Set(beforeDocs.map(item=>pathKey(String(bag(item).url??""))));
      const facts = new Map(existing.features.map(item=>[nameKey(item.label),item.value]));
      const added = {
        images:entry.changes.images.filter(item=>{const key=pathKey(item.url); if(imageKeys.has(key))return false; imageKeys.add(key); return true;}),
        documents:entry.changes.documents.filter(item=>{const key=pathKey(item.url); if(docKeys.has(key))return false; docKeys.add(key); return true;}),
        features:entry.changes.features.filter(item=>{
          const key=nameKey(item.label);
          if(facts.has(key) && facts.get(key)!==item.value) return fail("Une caractéristique existe déjà avec une autre valeur.");
          if(facts.has(key))return false;
          facts.set(key,item.value);
          return true;
        }),
        text:entry.changes.text,
      };
      if (blockedText.has(entry.reference) && (added.text || added.features.length)) return fail("Une contradiction fournisseur doit être levée pour cette référence.");
      if (added.text && (stockman.description !== added.text.currentDescription || existing.name!==added.text.currentName)) {
        return fail("Le texte a changé depuis la préparation du lot.");
      }
      return {existing, stockman, beforeImages, beforeDocs, added, parentId:parent.id};
    });
  });
}
function details(plan: Awaited<ReturnType<typeof calculate>>) {
  return plan.filter(row=>row.added.text||row.added.images.length||row.added.documents.length||row.added.features.length)
    .map(row=>({ reference:row.existing.code, id:row.existing.id, changes:row.added }));
}

export async function previewDraftEnrichment(input: Enrichment) {
  return prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const changes = details(await calculate(tx,input));
    return {changes, preview:maintenanceDigest({input,changes}), canApply:process.env.STOCKMAN_DRAFT_ENRICHMENT_ENABLED==="true"};
  },{isolationLevel:"RepeatableRead",timeout:20000});
}

export async function applyDraftEnrichment(input: Enrichment, preview: string, actor: string) {
  if (process.env.STOCKMAN_DRAFT_ENRICHMENT_ENABLED!=="true") throw new ResolutionError("ENRICHMENT_DISABLED","Enrichissement désactivé.",423);
  return prisma.$transaction(async tx=>{
    await tx.$executeRawUnsafe('LOCK TABLE "Product", "ProductVariant", "ProductVariantFeature" IN SHARE ROW EXCLUSIVE MODE');
    const replay=await tx.auditLog.findFirst({where:{entityId:preview,action:"STOCKMAN_DRAFT_ENRICHMENT"},select:{id:true,metadata:true}});
    if(replay && bag(replay.metadata).inputHash===maintenanceDigest(input)) return {auditId:replay.id,changed:0};
    const plan=await calculate(tx,input);
    const changes=details(plan);
    if (maintenanceDigest({input,changes})!==preview) fail("Les données ont changé depuis l’aperçu.");
    const targets=new Set(changes.map(row=>row.id));
    const journal=[];
    for(const row of plan.filter(item=>targets.has(item.existing.id))) {
      const {existing, added, stockman}=row;
      const next={...stockman,
        ...(added.images.length ? {images:[...row.beforeImages,...added.images.map(item=>item.url)]} : {}),
        ...(added.documents.length ? {documents:[...row.beforeDocs,...added.documents.map(item=>({name:"Fiche technique STOCKMAN",url:item.url,type:item.type}))]} : {}),
        ...(added.text ? {description:added.text.proposedDescription} : {})};
      const after=await tx.productVariant.update({where:{id:existing.id},data:{
        ...(added.text ? {name:added.text.proposedName,label:added.text.proposedName} : {}),
        sourceData:{...bag(existing.sourceData),stockman:next} as Prisma.InputJsonValue,
        features:{create:added.features.map(({label,value})=>({label,value}))},
      },select:snapshot});
      const oldIds=new Set(existing.features.map(item=>item.id));
      journal.push({id:existing.id,parentId:row.parentId,before:{name:existing.name,label:existing.label,sourceData:existing.sourceData},
        afterHash:snapshotHash(after),newFeatureIds:after.features.filter(item=>!oldIds.has(item.id)).map(item=>item.id),changes:added});
    }
    if(!journal.length) return {auditId:null,changed:0};
    const audit=await tx.auditLog.create({data:{action:"STOCKMAN_DRAFT_ENRICHMENT",entityType:"StockmanImport",entityId:preview,userId:actor,
      metadata:{runId:input.runId,inputHash:maintenanceDigest(input),journal} as unknown as Prisma.InputJsonValue}});
    return {auditId:audit.id,changed:journal.length};
  },{timeout:30000});
}

const restoreEntry = z.object({
  id:z.uuid(), parentId:z.uuid(), afterHash:z.string().regex(/^[a-f0-9]{64}$/),
  newFeatureIds:z.array(z.string()).max(100),
  before:z.object({name:z.string(),label:z.string().nullable(),sourceData:z.record(z.string(),z.unknown())}),
});

export async function rollbackDraftEnrichment(auditId:string, actor:string) {
  if(process.env.STOCKMAN_DRAFT_ENRICHMENT_ROLLBACK!=="true") throw new ResolutionError("ENRICHMENT_DISABLED","Retour arrière non autorisé.",423);
  return prisma.$transaction(async tx=>{
    await tx.$executeRawUnsafe('LOCK TABLE "Product", "ProductVariant", "ProductVariantFeature" IN SHARE ROW EXCLUSIVE MODE');
    const already=await tx.auditLog.findFirst({where:{entityId:auditId,action:"STOCKMAN_DRAFT_ENRICHMENT_RESTORED"},select:{id:true}});
    if(already) return {auditId:already.id,changed:0};
    const audit=await tx.auditLog.findFirst({where:{id:auditId,action:"STOCKMAN_DRAFT_ENRICHMENT"},select:{metadata:true}});
    const journal=z.array(restoreEntry).min(1).max(2000).safeParse(bag(audit?.metadata).journal);
    if(!journal.success) return fail("Journal d’enrichissement introuvable ou incompatible.");
    for(const row of journal.data) {
      const current=await tx.productVariant.findUnique({where:{id:row.id},select:{...snapshot,productId:true,product:{select:{publicationStatus:true,publishedAt:true}}}});
      if(!current || current.productId!==row.parentId || current.product.publicationStatus!=="DRAFT" || current.product.publishedAt) {
        return fail("Le retour arrière est réservé aux brouillons inchangés.");
      }
      const {productId: _parent,product: _product,...fields}=current;
      if(snapshotHash(fields)!==row.afterHash) return fail("Une variante a été modifiée depuis l’enrichissement.");
    }
    for(const row of journal.data) {
      await tx.productVariant.update({where:{id:row.id},data:{
        ...row.before, sourceData:row.before.sourceData as Prisma.InputJsonValue,
        features:{deleteMany:{id:{in:row.newFeatureIds}}},
      }});
    }
    const restored=await tx.auditLog.create({data:{action:"STOCKMAN_DRAFT_ENRICHMENT_RESTORED",entityType:"StockmanImport",entityId:auditId,
      userId:actor,metadata:{variantIds:journal.data.map(row=>row.id)}}});
    return {auditId:restored.id,changed:journal.data.length};
  },{timeout:30000});
}
