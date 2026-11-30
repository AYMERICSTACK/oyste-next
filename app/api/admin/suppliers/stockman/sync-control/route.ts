import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdmin } from "@/lib/auth/admin-session";
import { prisma } from "@/lib/db/prisma";
import { readStockmanReplacementHolds } from "@/lib/suppliers/stockman/reference-replacements";
import { getSharedStockmanScope } from "@/lib/suppliers/stockman/shared-commercial-scope";
import { inspectStockmanSessionPersistence } from "@/lib/suppliers/stockman/session-store";
import { readStockmanSyncControl, stockmanSyncControlKey, stockmanSyncMode } from "@/lib/suppliers/stockman/sync-control";
import { acceptsStockmanAdminOrigin } from "@/lib/suppliers/stockman/admin-origin";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const schema = z.object({ mode: stockmanSyncMode, version: z.iso.datetime().nullable(), confirmed: z.literal(true) }).strict();

export async function GET() {
  const admin = await getCurrentAdmin();
  if (admin?.status !== "ACTIVE") return NextResponse.json({ message: "Non autorisé." }, { status: 401, headers });
  const [control, job, logs] = await Promise.all([
    readStockmanSyncControl(),
    prisma.stockmanDiscoveryJob.findFirst({
      where: { options: { path: ["scheduledCommercialRead"], equals: true } },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, phase: true, createdAt: true, finishedAt: true, diagnostics: true },
    }),
    prisma.auditLog.findMany({ where: { action: "STOCKMAN_COMMERCIAL_SYNC_BATCH" }, orderBy: { createdAt: "desc" },
      take: 10, select: { id: true, entityId: true, createdAt: true, metadata: true } }),
  ]);
  const pendingReconnection = Boolean((job?.diagnostics as { sessionBlockedAt?: string } | null)?.sessionBlockedAt);
  return NextResponse.json({
    control, canChange: admin.role === "SUPER_ADMIN",
    canObserve: process.env.STOCKMAN_SCHEDULED_COMMERCIAL_READS === "true",
    canApply: process.env.STOCKMAN_SCHEDULED_COMMERCIAL_SYNC === "true",
    job: job && { id: job.id, status: job.status, phase: job.phase, createdAt: job.createdAt, finishedAt: job.finishedAt, pendingReconnection },
    logs: logs.map(({ metadata, ...entry }) => {
      const data = metadata as { result?: string; entries?: Array<{ reference?: string; outcome?: string; anomalies?: string[] }> } | null;
      return { ...entry, result: data?.result, entries: (data?.entries ?? []).map(({reference, outcome, anomalies})=>({reference, outcome, anomalies})) };
    }),
  }, { headers });
}

export async function PUT(request: Request) {
  const admin = await getCurrentAdmin();
  if (admin?.status !== "ACTIVE" || admin.role !== "SUPER_ADMIN" || !acceptsStockmanAdminOrigin(request)) {
    return NextResponse.json({ message: "Action réservée au superadministrateur." }, { status: 403, headers });
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: "Validation de la modification requise." }, { status: 400, headers });
  const { mode, version } = parsed.data;
  if (mode !== "OFF") {
    const [scope, session] = await Promise.all([getSharedStockmanScope(), inspectStockmanSessionPersistence()]);
    if (process.env.STOCKMAN_SCHEDULED_COMMERCIAL_READS !== "true" || !scope || !session.decryptOk) {
      return NextResponse.json({ message: "Le relevé nécessite un périmètre enregistré et une session revendeur lisible." }, { status: 423, headers });
    }
  }
  if (mode === "APPLY" && process.env.STOCKMAN_SCHEDULED_COMMERCIAL_SYNC !== "true") {
    return NextResponse.json({ message: "L’application automatique demeure désactivée pour cet environnement." }, { status: 423, headers });
  }
  const change = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(193701, 4)`;
    const before = await readStockmanSyncControl(tx);
    if (before.version !== version) return "CONFLICT";
    if (before.mode === mode) return "SAME";
    if (mode === "APPLY") {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(193701, 7)`;
      if ((await readStockmanReplacementHolds(tx)).size < 38) return "REGISTRY";
    }
    const value = { mode, since: new Date().toISOString() };
    await tx.siteSetting.upsert({ where: { key: stockmanSyncControlKey },
      create: { key: stockmanSyncControlKey, value, isPublic: false }, update: { value, isPublic: false } });
    await tx.auditLog.create({ data: { userId: admin.id, entityId: stockmanSyncControlKey,
      entityType: "SiteSetting", action: "STOCKMAN_SYNC_MODE_CHANGED", metadata: { before: before.mode, ...value } } });
    return "OK";
  }, { timeout: 25000 });
  if (change === "CONFLICT") return NextResponse.json({ message: "Le réglage a changé. Rechargez le panneau." }, { status: 409, headers });
  if (change === "REGISTRY") return NextResponse.json({ message: "Le registre des 38 anciens codes doit être confirmé." }, { status: 423, headers });
  return NextResponse.json({ control: await readStockmanSyncControl() }, { headers });
}
