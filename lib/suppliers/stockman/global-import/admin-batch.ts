import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db/prisma";
import catalogue from "@/data/stockman/catalogue-produits.json";
import { inventory } from "./service";
import { maintenanceDigest, maintenanceManifest, planMaintenance } from "./maintenance";
import { inCommercialScope, SCOPE_VERSION } from "./scope";
import { selectApprovedStockmanGroups } from "./approved-selection";
import { groupDecision, planGlobal } from "./planner";
import { ResolutionError } from "./runtime-errors";

export const adminBatchManifest = maintenanceManifest.extend({ registry: z.tuple([]) });
type Manifest = z.infer<typeof adminBatchManifest>;

export async function stockmanBatchCandidates() {
  return prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const current = await inventory(tx);
    return planGlobal(catalogue.products.filter(inCommercialScope), current).groups.map(group => ({
      parent: group.key, name: group.name, references: group.products.map(product => product.reference),
      fresh: group.products.every(product => {
        const age=Date.now()-Date.parse(product.purchaseObservation?.readAt??"");
        return age >= 0 && age < 86_400_000;
      }),
    }));
  }, { isolationLevel:"RepeatableRead", timeout:20000 });
}

export async function prepareAdminStockmanSelection(parents:string[]) {
  return prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const current=await inventory(tx);
    const groups=planGlobal(catalogue.products.filter(inCommercialScope),current).groups.filter(group=>parents.includes(group.key));
    if (groups.length!==parents.length) throw new ResolutionError("PLAN_CHANGED","Une famille a changé. Actualisez les candidats.",409);
    const manifest=adminBatchManifest.safeParse({
      scopeVersion:SCOPE_VERSION,registry:[],
      families: groups.map(group=>({
        familyCode:group.key,name:group.name,approvedCategoryId:group.categoryId,sourceUrl:group.products[0].sourceUrl,
        verifiedAt:group.verifiedAt,excluded:[],
        products:group.products.map(product=>({
          reference:product.reference,name:product.name,description:product.description,sourceUrl:product.sourceUrl,
          images:product.images,documents:product.documents,features:product.features,weightKg:product.weightKg,
          purchaseObservation:product.purchaseObservation,expectedSaleHT:current.prices.get(product.reference),
        })),
      })),
    });
    if(!manifest.success) throw new ResolutionError("PROOF_MISSING","Complétez les preuves ou observations des familles avant la simulation.",409);
    return {manifest:manifest.data};
  }, { isolationLevel:"RepeatableRead", timeout:20000 });
}

async function calculate(tx: Prisma.TransactionClient, input: Manifest) {
  const current = await inventory(tx);
  if ((current.replacementHolds?.size ?? 0) < 38) throw new ResolutionError("REGISTRY_REQUIRED", "Le registre doit être validé.", 423);
  const proof = planMaintenance(input, current, Date.now());
  const replaced = new Set(proof.parents);
  const plan = planGlobal(catalogue.products.filter(inCommercialScope), {
    ...current, evidence: [...current.evidence.filter(group => !replaced.has(group.familyCode)), ...proof.evidence],
  });
  const selection = input.families.map(family => ({
    parent: family.familyCode, categoryId: family.approvedCategoryId, references: family.products.map(product => product.reference),
  }));
  const { accepted: groups, unavailable } = selectApprovedStockmanGroups(plan.groups, selection);
  if (unavailable.length) throw new ResolutionError("PLAN_CHANGED", "Des familles ne sont plus disponibles.", 409);
  const expectedPrices = Object.fromEntries(proof.references.map(reference => [reference, current.prices.get(reference)]));
  const preview = maintenanceDigest({ manifest: input, groups: groups.map(groupDecision), expectedPrices });
  return { groups, selection, expectedPrices, preview };
}

export async function previewAdminStockmanBatch(input: Manifest) {
  return prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const { selection, expectedPrices, preview } = await calculate(tx, input);
    return { selection, expectedPrices, preview, canAuthorize: process.env.STOCKMAN_ADMIN_BATCHES_ENABLED === "true" };
  }, { isolationLevel: "RepeatableRead", timeout: 20000 });
}

export async function authorizeAdminStockmanBatch(input: Manifest, preview: string, actor: string) {
  if (process.env.STOCKMAN_ADMIN_BATCHES_ENABLED !== "true") {
    throw new ResolutionError("COMMERCIAL_WRITES_DISABLED", "Les lots depuis le back-office sont désactivés.", 423);
  }
  return prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(193701, 5)`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(193701, 7)`;
    const existing = await tx.auditLog.findFirst({ where: {
      action: "STOCKMAN_V297_RUN", metadata: { path: ["adminApproval", "preview"], equals: preview },
    }, select: { entityId: true } });
    if (existing?.entityId) return { runId: existing.entityId };
    const plan = await calculate(tx, input);
    if (plan.preview !== preview) throw new ResolutionError("PLAN_CHANGED", "Le plan a changé depuis l’aperçu.", 409);
    const runId = randomUUID();
    const expiresAt = new Date(Math.min(Date.now()+86_400_000, ...input.families.flatMap(family =>
      family.products.map(product=>Date.parse(product.purchaseObservation.readAt)+86_400_000)))).toISOString();
    await tx.auditLog.create({ data: { userId: actor, action: "STOCKMAN_V297_RUN", entityType: "StockmanImport", entityId: runId,
      metadata: { scopeVersion: SCOPE_VERSION, runId, groups: plan.groups, expectedPrices: plan.expectedPrices,
        adminApproval: { preview, selection: plan.selection, expiresAt } } as Prisma.InputJsonValue } });
    return { runId };
  }, { timeout: 25000 });
}
