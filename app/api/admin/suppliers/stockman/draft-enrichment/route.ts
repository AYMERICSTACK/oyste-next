import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdmin } from "@/lib/auth/admin-session";
import { applyDraftEnrichment, draftEnrichmentManifest, previewDraftEnrichment, rollbackDraftEnrichment } from "@/lib/suppliers/stockman/draft-enrichment";
import { resolutionFailure } from "@/lib/suppliers/stockman/global-import/runtime-errors";
import { acceptsStockmanAdminOrigin } from "@/lib/suppliers/stockman/admin-origin";
import { prisma } from "@/lib/db/prisma";

export const runtime = "nodejs";
export const maxDuration = 60;
const headers = { "Cache-Control":"private, no-store" };
const schema = z.discriminatedUnion("action", [
  z.object({action:z.literal("preview"),manifest:draftEnrichmentManifest}).strict(),
  z.object({action:z.literal("apply"),manifest:draftEnrichmentManifest,preview:z.string().regex(/^[a-f0-9]{64}$/),confirmed:z.literal(true)}).strict(),
  z.object({action:z.literal("rollback"),auditId:z.string().min(10).max(80),confirmed:z.literal(true)}).strict(),
]);

export async function GET() {
  const actor=await getCurrentAdmin();
  if(actor?.status!=="ACTIVE"||actor.role!=="SUPER_ADMIN")return NextResponse.json({message:"Accès réservé."},{status:403,headers});
  const records=await prisma.auditLog.findMany({where:{action:"STOCKMAN_DRAFT_ENRICHMENT"},select:{id:true,createdAt:true},
    orderBy:{createdAt:"desc"},take:25});
  const restored=await prisma.auditLog.findMany({where:{action:"STOCKMAN_DRAFT_ENRICHMENT_RESTORED",entityId:{in:records.map(row=>row.id)}},
    select:{entityId:true}});
  const restoredIds=new Set(restored.map(row=>row.entityId));
  return NextResponse.json({history:records.map(row=>({id:row.id,date:row.createdAt,restored:restoredIds.has(row.id)}))},{headers});
}

export async function POST(request: Request) {
  const actor = await getCurrentAdmin();
  if (actor?.status !== "ACTIVE" || actor.role !== "SUPER_ADMIN" || !acceptsStockmanAdminOrigin(request)) {
    return NextResponse.json({message:"Accès réservé au superadministrateur."},{status:403,headers});
  }
  const body = schema.safeParse(await request.json().catch(()=>null));
  if (!body.success) return NextResponse.json({message:"Fichier d’enrichissement invalide."},{status:400,headers});
  try {
    const result = body.data.action==="preview" ? await previewDraftEnrichment(body.data.manifest)
      : body.data.action==="rollback" ? await rollbackDraftEnrichment(body.data.auditId,actor.id)
      : await applyDraftEnrichment(body.data.manifest,body.data.preview,actor.id);
    return NextResponse.json(result,{headers});
  } catch (error) {
    const {status,...data}=resolutionFailure(error);
    return NextResponse.json(data,{status,headers});
  }
}
