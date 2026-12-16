import { constants, type Stats } from "node:fs";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import { Prisma } from "@prisma/client";
import type { HouseholdSession } from "@/lib/auth/household-context";
import { resolveCompletedImportBatchInTx } from "@/lib/imports/history";
import { authorizeLedgerReadScope } from "@/lib/ledgers/server";
import { authorizeMemberReadScope } from "@/lib/records/member-filter";
import { matchesRecordFilter, resolveSearchCategoryIds, toPrismaTransactionType } from "@/lib/records/filter";
import { db } from "@/lib/db";
import { acquireResourceLease, assertResourceLease, releaseResourceLease, ResourceBusyError, ResourceExpiredError } from "@/lib/resources/admission";
import { RecordExportError, type RecordExportInput } from "./input";
import { createRecordExportFile, RECORD_EXPORT_TTL_MS } from "./temp-file";
import { writeRecordExportWorkbook, type RecordExportRow } from "./workbook";
import { isEncryptedRequest } from "@/lib/encryption/request-context";
import { decryptExportFile, ENCRYPTED_EXPORT_OVERHEAD } from "./encrypted-file";

type ExportSession = HouseholdSession & { id: string; appSessionId: string };
const BATCH_SIZE = 500;
const GENERATION_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 110_000;

export function recordExportError(error: unknown): RecordExportError {
  if (error instanceof RecordExportError) return error;
  if (error instanceof ResourceBusyError) return new RecordExportError("busy");
  if (error instanceof ResourceExpiredError) return new RecordExportError("timeout");
  if (error instanceof Error && ["Unauthorized", "Ledger is unavailable"].includes(error.message)) return new RecordExportError("unauthorized");
  return new RecordExportError("unavailable");
}

function sameSession(left: ExportSession, right: ExportSession) {
  return left.id === right.id && left.appSessionId === right.appSessionId
    && left.householdId === right.householdId && left.memberId === right.memberId;
}

function sameFile(left: Stats, right: Stats) { return left.dev === right.dev && left.ino === right.ino && left.size === right.size; }

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export async function generateRecordExport(session: ExportSession, input: RecordExportInput, options: { signal?: AbortSignal } = {}) {
  if (!session.id || !session.appSessionId) throw new RecordExportError("unauthorized");
  if (options.signal?.aborted) throw new RecordExportError("cancelled");
  const lease = await db.$transaction(async (tx) => {
    await authorizeLedgerReadScope(tx, session, input.ledgerId);
    await authorizeMemberReadScope(tx, session.householdId, input.actorMemberId);
    if (input.filters?.importDraftId) {
      const batch = await resolveCompletedImportBatchInTx(tx, input.filters.importDraftId, session.householdId, {
        loadFingerprints: false,
      });
      if (!batch) throw new RecordExportError("invalid_input");
    }
    return acquireResourceLease(tx, session, "export");
  }, { maxWait: 10_000, timeout: 15_000 }).catch((error) => { throw recordExportError(error); });
  const startedAt = Date.now();
  const generationDeadline = AbortSignal.timeout(GENERATION_TIMEOUT_MS);
  const cancelled = new AbortController();
  const signal = AbortSignal.any([lease.signal, cancelled.signal, ...(options.signal ? [options.signal] : [])]);
  const generationSignal = AbortSignal.any([signal, generationDeadline]);
  let temporary: Awaited<ReturnType<typeof createRecordExportFile>> | undefined;
  let handle: fs.FileHandle | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let downloadTimer: ReturnType<typeof setTimeout> | undefined;
  let cleanupRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let disposal: Promise<void> | undefined;
  let claimed = false;
  let reading: Promise<unknown> = Promise.resolve();
  const encrypted = isEncryptedRequest();
  const fileKey = randomBytes(32);
  let openedBytes: Buffer | undefined;
  const abortDownload = () => { void dispose().catch(() => undefined); };

  function checkSignal() {
    if (options.signal?.aborted || cancelled.signal.aborted) throw new RecordExportError("cancelled");
    if (lease.signal.aborted || Date.now() - startedAt >= RECORD_EXPORT_TTL_MS) throw new RecordExportError("timeout");
  }

  async function recheck() {
    checkSignal();
    await db.$transaction(async (tx) => {
      await authorizeLedgerReadScope(tx, session, input.ledgerId);
      await authorizeMemberReadScope(tx, session.householdId, input.actorMemberId);
      if (input.filters?.importDraftId) {
        const batch = await resolveCompletedImportBatchInTx(tx, input.filters.importDraftId, session.householdId, {
          loadFingerprints: false,
        });
        if (!batch) throw new RecordExportError("invalid_input");
      }
      await assertResourceLease(tx, lease);
    });
  }

  async function dispose() {
    signal.removeEventListener("abort", abortDownload);
    cancelled.abort();
    disposal ??= (async () => {
      clearTimeout(expiryTimer);
      clearTimeout(downloadTimer);
      clearTimeout(cleanupRetryTimer);
      await reading.catch(() => undefined);
      await handle?.close();
      handle = undefined;
      openedBytes?.fill(0); openedBytes = undefined; fileKey.fill(0);
      // Keep the resource occupied if private cleanup fails; its lease still expires.
      await temporary?.dispose();
      await releaseResourceLease(lease);
    })().catch((error) => {
      disposal = undefined;
      const remaining = RECORD_EXPORT_TTL_MS - (Date.now() - startedAt);
      if (remaining > 0 && !lease.signal.aborted) {
        cleanupRetryTimer = setTimeout(() => { void dispose().catch(() => undefined); }, Math.min(1000, remaining));
        cleanupRetryTimer.unref?.();
      }
      throw error;
    });
    return disposal;
  }

  try {
    temporary = await createRecordExportFile();
    const filename = temporary.filename;
    const result = await db.$transaction(async (tx) => {
      const filters = input.filters;
      const importBatch = filters?.importDraftId
        ? await resolveCompletedImportBatchInTx(tx, filters.importDraftId, session.householdId, {
            loadFingerprints: encrypted,
          })
        : null;
      if (filters?.importDraftId && !importBatch) {
        throw new RecordExportError("invalid_input");
      }
      const searchCategoryIds = filters?.search
        ? resolveSearchCategoryIds(
            await tx.category.findMany({ where: { isActive: true }, select: { id: true, name: true } }),
            filters.search,
            input.locale,
          )
        : undefined;
      const unencryptedSearchWhere: Prisma.TransactionWhereInput = !encrypted && filters?.search
        ? {
            OR: [
              { note: { contains: filters.search, mode: "insensitive" } },
              { actorMember: { memberName: { contains: filters.search, mode: "insensitive" } } },
              ...(searchCategoryIds && searchCategoryIds.length > 0 ? [{ categoryId: { in: searchCategoryIds } }] : []),
            ],
          }
        : {};
      const unencryptedDetailWhere: Prisma.TransactionWhereInput = !encrypted && filters
        ? {
            ...(filters.type ? { type: toPrismaTransactionType(filters.type) } : {}),
            ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
            ...(filters.amountFilter
              ? {
                  amountFen:
                    filters.amountFilter.mode === "exact"
                      ? filters.amountFilter.valueFen
                      : {
                          ...(filters.amountFilter.minFen !== undefined ? { gte: filters.amountFilter.minFen } : {}),
                          ...(filters.amountFilter.maxFen !== undefined ? { lte: filters.amountFilter.maxFen } : {}),
                        },
                }
              : {}),
            ...unencryptedSearchWhere,
          }
        : {};

      const exportSelect = {
        id: true, amountFen: true, occurredAt: true, note: true, type: true, source: true, categoryId: true,
        ...(encrypted && importBatch ? { sourceFingerprint: true } : {}),
        ledger: { select: { name: true, archivedAt: true } },
        category: { select: { name: true } },
        actorMember: { select: { memberName: true, leftAt: true, user: { select: { status: true } } } },
        createdByMember: { select: { memberName: true, leftAt: true, user: { select: { status: true } } } },
      } satisfies Prisma.TransactionSelect;

      async function fetchUnencryptedBatchIds(cursor: string | undefined): Promise<string[]> {
        const batch = importBatch!;
        const conditions: Prisma.Sql[] = [
          Prisma.sql`t.household_id = ${session.householdId}`,
          Prisma.sql`t.deleted_at IS NULL`,
          Prisma.sql`t.source = ${batch.source}`,
          Prisma.sql`EXISTS (
            SELECT 1
            FROM "ImportDraftRow" r
            WHERE r.draft_id = ${batch.draftId}
              AND r.status IN ('READY', 'POSSIBLE_DUPLICATE')
              AND r.user_decision = 'KEEP'
              AND r.source_fingerprint = t.source_fingerprint
          )`,
          Prisma.sql`t.occurred_at >= ${input.range.from}`,
          Prisma.sql`t.occurred_at <= ${input.range.to}`,
        ];
        if (input.ledgerId) conditions.push(Prisma.sql`t.ledger_id = ${input.ledgerId}`);
        if (input.actorMemberId) conditions.push(Prisma.sql`t.actor_member_id = ${input.actorMemberId}`);
        if (filters?.type) conditions.push(Prisma.sql`t.type = ${toPrismaTransactionType(filters.type)}::"TransactionType"`);
        if (filters?.categoryId) conditions.push(Prisma.sql`t.category_id = ${filters.categoryId}`);
        if (filters?.amountFilter) {
          if (filters.amountFilter.mode === "exact") {
            conditions.push(Prisma.sql`t.amount_fen = ${filters.amountFilter.valueFen}`);
          } else {
            if (filters.amountFilter.minFen !== undefined) conditions.push(Prisma.sql`t.amount_fen >= ${filters.amountFilter.minFen}`);
            if (filters.amountFilter.maxFen !== undefined) conditions.push(Prisma.sql`t.amount_fen <= ${filters.amountFilter.maxFen}`);
          }
        }
        if (filters?.search) {
          const pattern = `%${escapeLikePattern(filters.search)}%`;
          const branches: Prisma.Sql[] = [
            Prisma.sql`t.note ILIKE ${pattern} ESCAPE '\\'`,
            Prisma.sql`m.member_name ILIKE ${pattern} ESCAPE '\\'`,
          ];
          if (searchCategoryIds && searchCategoryIds.length > 0) {
            branches.push(Prisma.sql`t.category_id IN (${Prisma.join(searchCategoryIds)})`);
          }
          conditions.push(Prisma.sql`(${Prisma.join(branches, " OR ")})`);
        }
        if (cursor) conditions.push(Prisma.sql`t.id > ${cursor}`);

        const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT t.id
          FROM "Transaction" t
          JOIN "HouseholdMember" m ON m.id = t.actor_member_id
          WHERE ${Prisma.join(conditions, " AND ")}
          ORDER BY t.id ASC
          LIMIT ${BATCH_SIZE}
        `);
        return rows.map((row) => row.id);
      }

      async function* rows(): AsyncGenerator<RecordExportRow> {
        let cursor: string | undefined;
        while (true) {
          if (generationSignal.aborted) throw new RecordExportError(options.signal?.aborted ? "cancelled" : "timeout");
          await recheck();
          let batch;
          if (!encrypted && importBatch) {
            const ids = await fetchUnencryptedBatchIds(cursor);
            if (ids.length === 0) break;
            batch = await tx.transaction.findMany({
              where: { id: { in: ids } },
              orderBy: { id: "asc" },
              select: exportSelect,
            });
          } else {
            batch = await tx.transaction.findMany({
              where: {
                householdId: session.householdId, deletedAt: null,
                ...(input.ledgerId ? { ledgerId: input.ledgerId } : {}),
                ...(input.actorMemberId ? { actorMemberId: input.actorMemberId } : {}),
                ...(!encrypted ? { occurredAt: { gte: input.range.from, lte: input.range.to } } : {}),
                ...unencryptedDetailWhere,
                ...(cursor ? { id: { gt: cursor } } : {}),
              },
              orderBy: { id: "asc" }, take: BATCH_SIZE,
              select: exportSelect,
            });
          }
          for (const row of batch) {
            if (encrypted) {
              const matched = matchesRecordFilter(
                {
                  type: row.type,
                  categoryId: row.categoryId,
                  amountFen: row.amountFen,
                  occurredAt: row.occurredAt,
                  note: row.note,
                  actorMemberName: row.actorMember.memberName,
                  source: row.source,
                  sourceFingerprint: "sourceFingerprint" in row ? (row.sourceFingerprint as string | null) : undefined,
                },
                {
                  rangeBounds: input.range,
                  type: filters?.type,
                  categoryId: filters?.categoryId,
                  amountFilter: filters?.amountFilter,
                  search: filters?.search,
                  searchCategoryIds,
                  ...(importBatch ? { importBatch } : {}),
                },
              );
              if (!matched) continue;
            }
            yield {
            ledgerName: row.ledger.name, ledgerArchived: row.ledger.archivedAt !== null,
            actorMemberName: row.actorMember.memberName, actorMemberInactive: row.actorMember.leftAt !== null || row.actorMember.user.status !== "ACTIVE",
            createdByMemberName: row.createdByMember.memberName, createdByMemberInactive: row.createdByMember.leftAt !== null || row.createdByMember.user.status !== "ACTIVE",
            type: row.type, categoryName: row.category.name, amountFen: row.amountFen,
            occurredAt: row.occurredAt, note: row.note, source: row.source,
            };
          }
          if (batch.length < BATCH_SIZE) break;
          cursor = batch[batch.length - 1]!.id;
        }
      }
      return writeRecordExportWorkbook(filename, rows(), input.locale, { signal: generationSignal, encryptionKey: fileKey });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 5_000, timeout: GENERATION_TIMEOUT_MS + 5_000 });
    await recheck();
    await temporary.check();
    const generatedStat = await fs.lstat(filename);
    if (!generatedStat.isFile() || generatedStat.isSymbolicLink() || generatedStat.size !== result.byteLength + ENCRYPTED_EXPORT_OVERHEAD) throw new RecordExportError("unavailable");
    expiryTimer = setTimeout(() => { void dispose().catch(() => undefined); }, Math.max(1, RECORD_EXPORT_TTL_MS - (Date.now() - startedAt)));
    expiryTimer.unref?.();
    signal.addEventListener("abort", abortDownload, { once: true });

    return {
      rowCount: result.rowCount,
      filename: `billboard-records_${input.from}_${input.to}.xlsx`,
      dispose,
      async claim(current: ExportSession) {
        try {
          if (claimed || !sameSession(session, current)) throw new RecordExportError("unauthorized");
          checkSignal();
          claimed = true;
          await recheck();
          await temporary!.check();
          handle = await fs.open(/* turbopackIgnore: true */ filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
          if (!sameFile(generatedStat, await handle.stat())) throw new RecordExportError("unavailable");
          openedBytes = decryptExportFile(await handle.readFile(), fileKey);
          if (openedBytes.length !== result.byteLength) throw new RecordExportError("unavailable");
          downloadTimer = setTimeout(() => { void dispose().catch(() => undefined); }, DOWNLOAD_TIMEOUT_MS);
          downloadTimer.unref?.();
          let offset = 0;
          const body = new ReadableStream<Uint8Array>({
            async pull(controller) {
              let bytes: Buffer | undefined;
              try {
                reading = (async () => {
                  await recheck();
                  if (!handle || !openedBytes) throw new RecordExportError("timeout");
                  const length = Math.min(128 * 1024, result.byteLength - offset);
                  bytes = Buffer.from(openedBytes.subarray(offset, offset + length)); offset += length;
                })();
                await reading;
                if (offset >= result.byteLength) await dispose();
                if (bytes?.length) controller.enqueue(bytes);
                if (offset >= result.byteLength) controller.close();
              } catch (error) {
                controller.error(recordExportError(error));
                await dispose().catch(() => undefined);
              }
            },
            async cancel() { await dispose(); },
          });
          return { body, byteLength: result.byteLength };
        } catch (error) {
          await dispose().catch(() => undefined);
          throw recordExportError(error);
        }
      },
    };
  } catch (error) {
    const timedOut = (generationDeadline.aborted || lease.signal.aborted) && !options.signal?.aborted;
    await dispose().catch(() => undefined);
    if (timedOut) throw new RecordExportError("timeout");
    throw recordExportError(error);
  }
}
