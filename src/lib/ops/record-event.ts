import { randomUUID } from "node:crypto";
import { Prisma, type AppEventType } from "@prisma/client";
import { db } from "@/lib/db";
import {
  sanitizeAppEventMetadata,
  sanitizeAppEventPath,
  sanitizeAppEventSummary,
  type AppEventMetadataInput,
} from "@/lib/ops/event-metadata";

const appEventRetentionDays = 90;
const appEventRetentionMs = appEventRetentionDays * 24 * 60 * 60 * 1000;

async function deleteExpiredEvents(transaction: Prisma.TransactionClient, cutoff: Date) {
  const households = await transaction.$queryRaw<Array<{ id: string }>>`
    SELECT h.id FROM "Household" h
    WHERE EXISTS (SELECT 1 FROM "AppEvent" e WHERE e.household_id = h.id AND e.created_at < ${cutoff})
    ORDER BY h.id FOR UPDATE OF h SKIP LOCKED
  `;
  const ids = households.map((household) => household.id);
  await transaction.appEvent.deleteMany({
    where: { createdAt: { lt: cutoff }, OR: [{ householdId: null }, ...(ids.length ? [{ householdId: { in: ids } }] : [])] },
  });
}

export type RecordAppEventInput = {
  eventType: AppEventType;
  householdId?: string | null;
  memberId?: string | null;
  metadata?: AppEventMetadataInput | null;
  now?: Date;
  path?: string | null;
  summary?: string | null;
};

export async function recordAppEvent(input: RecordAppEventInput) {
  try {
    const createdAt = input.now ?? new Date();
    const cutoff = new Date(createdAt.getTime() - appEventRetentionMs);
    const metadata = sanitizeAppEventMetadata(input.metadata);
    const path = sanitizeAppEventPath(input.path);
    const summary = sanitizeAppEventSummary(input.summary);

    await db.$transaction(async (transaction) => {
      const householdId = input.householdId ?? null;
      const memberId = householdId ? input.memberId ?? null : null;
      if (memberId) {
        const member = await transaction.householdMember.findFirst({
          where: { id: memberId, householdId: householdId! },
          select: { id: true },
        });
        if (!member) return;
      }
      await transaction.appEvent.create({
        data: {
          id: randomUUID(),
          createdAt,
          eventType: input.eventType,
          householdId,
          memberId,
          path,
          summary,
          metadata: metadata ?? Prisma.DbNull,
        },
      });
      await deleteExpiredEvents(transaction, cutoff);
    }, { timeout: 5000, maxWait: 3000 });
  } catch {
    return undefined;
  }
}
