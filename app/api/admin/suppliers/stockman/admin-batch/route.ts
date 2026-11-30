import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdmin } from "@/lib/auth/admin-session";
import { adminBatchManifest, authorizeAdminStockmanBatch, prepareAdminStockmanSelection, previewAdminStockmanBatch, stockmanBatchCandidates } from "@/lib/suppliers/stockman/global-import/admin-batch";
import { resolutionFailure } from "@/lib/suppliers/stockman/global-import/runtime-errors";
import { progress, stepRun } from "@/lib/suppliers/stockman/global-import/service";
import { acceptsStockmanAdminOrigin } from "@/lib/suppliers/stockman/admin-origin";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const schema = z.discriminatedUnion("action", [
  z.object({ action:z.literal("candidates") }).strict(),
  z.object({ action:z.literal("prepare"), parents:z.array(z.string().min(1).max(80)).min(1).max(100) }).strict(),
  z.object({ action: z.literal("preview"), manifest: adminBatchManifest }).strict(),
  z.object({ action: z.literal("authorize"), manifest: adminBatchManifest, preview: z.string().regex(/^[a-f0-9]{64}$/), confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("step"), runId: z.uuid() }).strict(),
]);

export async function GET() {
  const actor = await getCurrentAdmin();
  if (actor?.status !== "ACTIVE" || actor.role !== "SUPER_ADMIN") return NextResponse.json({ message: "Accès réservé." }, { status: 403, headers });
  const events = await progress();
  return NextResponse.json({ runs: events.filter(event => event.action === "STOCKMAN_V297_RUN" && event.metadata.adminApproval)
    .map(event => ({ id: event.runId, date: event.date })) }, { headers });
}

export async function POST(request: Request) {
  const actor = await getCurrentAdmin();
  if (actor?.status !== "ACTIVE" || actor.role !== "SUPER_ADMIN") {
    return NextResponse.json({ message: "Accès réservé." }, { status: 403, headers });
  }
  if (!acceptsStockmanAdminOrigin(request)) return NextResponse.json({ message: "Origine du navigateur refusée." }, { status:403,headers });
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ message: "Manifeste ou action invalide." }, { status: 400, headers });
  try {
    const action = body.data;
    const result = action.action === "candidates" ? { candidates:await stockmanBatchCandidates() }
      : action.action === "prepare" ? await prepareAdminStockmanSelection(action.parents)
      : action.action === "preview" ? await previewAdminStockmanBatch(action.manifest)
      : action.action === "authorize" ? await authorizeAdminStockmanBatch(action.manifest, action.preview, actor.id)
      : await stepRun(action.runId, actor.id, true);
    return NextResponse.json(result, { headers });
  } catch (error) {
    const { status, ...data } = resolutionFailure(error);
    return NextResponse.json(data, { status, headers });
  }
}
