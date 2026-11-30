import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db/prisma";

export const stockmanSyncControlKey = "stockman.sync-control.v1";
export const stockmanSyncMode = z.enum(["OFF", "OBSERVE", "APPLY"]);
const stored = z.object({ mode: stockmanSyncMode, since: z.iso.datetime() }).strict();
type SyncMode = z.infer<typeof stockmanSyncMode>;

export async function readStockmanSyncControl(db: Pick<Prisma.TransactionClient, "siteSetting"> = prisma) {
  const row = await db.siteSetting.findUnique({ where: { key: stockmanSyncControlKey }, select: { value: true, updatedAt: true, isPublic: true } });
  const parsed = stored.safeParse(row && !row.isPublic ? row.value : null);
  return {
    mode: parsed.success ? parsed.data.mode : "OFF" as const,
    since: parsed.success ? new Date(parsed.data.since) : null,
    version: row?.updatedAt.toISOString() ?? null,
  };
}

export function allowsStockmanScheduledRead(mode: SyncMode, env = process.env) {
  return mode !== "OFF" && env.STOCKMAN_SCHEDULED_COMMERCIAL_READS === "true";
}
