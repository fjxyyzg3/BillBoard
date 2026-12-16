import { Buffer } from "node:buffer";
import {
  ImportDraftRowStatus,
  ImportDraftStatus,
  ImportRowDecision,
  Prisma,
  UserStatus,
} from "@prisma/client";
import { resolveHouseholdContext, type HouseholdSession } from "@/lib/auth/household-context";
import { db, physicalDb } from "@/lib/db";
import { encryptionDatabase } from "@/lib/encryption/database";
import { financialSnapshotOptions, MAX_FINANCIAL_SCAN_BYTES } from "@/lib/encryption/financial-queries";
import { isEncryptedRequest } from "@/lib/encryption/request-context";
import { EncryptionRequestError } from "@/lib/encryption/types";
import {
  getDuplicateCandidatesConfidence,
  toDuplicateCandidates,
} from "@/lib/imports/cross-source-dedupe";
import type { ImportSource } from "@/lib/imports/types";

export const IMPORT_HISTORY_PAGE_SIZE = 20;
export const IMPORT_PENDING_PREVIEW_LIMIT = 3;
export const MAX_IMPORT_DRAFT_ID_LENGTH = 128;
const ENCRYPTED_SCAN_BATCH_SIZE = 500;

export type PendingImportDraftCounts = {
  total: number;
  needsMapping: number;
  possibleDuplicateHigh: number;
  possibleDuplicateLow: number;
  importable: number;
};

export type PendingImportDraftItem = {
  id: string;
  source: ImportSource;
  fileName: string;
  ledgerId: string;
  ledgerName: string;
  ledgerArchivedAt: Date | null;
  createdByMemberId: string;
  createdByMemberName: string;
  createdByMemberInactive: boolean;
  createdAt: Date;
  blockedReason: "INACTIVE_CREATOR" | "ARCHIVED_LEDGER" | null;
  counts: PendingImportDraftCounts;
};

export type CompletedImportDraftCounts = {
  total: number;
  imported: number;
  userSkipped: number;
  sourceDuplicate: number;
  invalid: number;
  activeTransactionCount: number;
};

export type CompletedImportDraftItem = {
  id: string;
  source: ImportSource;
  fileName: string;
  ledgerId: string;
  ledgerName: string;
  ledgerArchivedAt: Date | null;
  createdByMemberId: string;
  createdByMemberName: string;
  createdByMemberInactive: boolean;
  completedAt: Date;
  counts: CompletedImportDraftCounts;
};

/**
 * Internal server-only query descriptor for filtering records/exports by a completed import batch.
 * Never pass this object or its `fingerprints` set to client DTOs or `encodeViewData`.
 */
export type CompletedImportBatchQuery = {
  draftId: string;
  source: ImportSource;
  completedAt: Date;
  ledgerId: string;
  ledgerName: string;
  ledgerArchivedAt: Date | null;
  importedCount: number;
  fingerprints?: ReadonlySet<string>;
};

/**
 * Pure-scalar banner DTO safe for SSR props and encrypted `encodeViewData`.
 */
export type ImportBatchBanner = {
  draftId: string;
  source: ImportSource;
  completedAt: Date;
  ledgerId: string;
  ledgerName: string;
  ledgerArchivedAt: Date | null;
  importedCount: number;
  activeCount: number;
};

type DraftHeaderRow = {
  id: string;
  source: string;
  fileName: string;
  ledgerId: string;
  createdByMemberId: string;
  createdAt: Date;
  completedAt: Date | null;
  ledger: {
    name: string;
    archivedAt: Date | null;
  };
  createdByMember: {
    id: string;
    memberName: string;
    leftAt: Date | null;
    user: {
      status: UserStatus;
    };
  };
};

const draftHeaderSelect = {
  id: true,
  source: true,
  fileName: true,
  ledgerId: true,
  createdByMemberId: true,
  createdAt: true,
  completedAt: true,
  ledger: {
    select: {
      name: true,
      archivedAt: true,
    },
  },
  createdByMember: {
    select: {
      id: true,
      memberName: true,
      leftAt: true,
      user: {
        select: {
          status: true,
        },
      },
    },
  },
} satisfies Prisma.ImportDraftSelect;

function emptyPendingCounts(): PendingImportDraftCounts {
  return {
    total: 0,
    needsMapping: 0,
    possibleDuplicateHigh: 0,
    possibleDuplicateLow: 0,
    importable: 0,
  };
}

function emptyCompletedCounts(): CompletedImportDraftCounts {
  return {
    total: 0,
    imported: 0,
    userSkipped: 0,
    sourceDuplicate: 0,
    invalid: 0,
    activeTransactionCount: 0,
  };
}

function getBlockedReason(draft: DraftHeaderRow): "INACTIVE_CREATOR" | "ARCHIVED_LEDGER" | null {
  const creatorInactive =
    draft.createdByMember.leftAt !== null || draft.createdByMember.user.status !== UserStatus.ACTIVE;
  if (creatorInactive) return "INACTIVE_CREATOR";
  if (draft.ledger.archivedAt !== null) return "ARCHIVED_LEDGER";
  return null;
}

function isImportedBatchRow(status: ImportDraftRowStatus, userDecision: ImportRowDecision): boolean {
  return (
    userDecision === ImportRowDecision.KEEP &&
    (status === ImportDraftRowStatus.READY || status === ImportDraftRowStatus.POSSIBLE_DUPLICATE)
  );
}

function addPendingRowStats(
  counts: PendingImportDraftCounts,
  status: ImportDraftRowStatus,
  userDecision: ImportRowDecision,
  duplicateConfidence: "high" | "low" | null,
  increment = 1,
) {
  counts.total += increment;
  if (status === ImportDraftRowStatus.NEEDS_MAPPING) {
    counts.needsMapping += increment;
  } else if (status === ImportDraftRowStatus.POSSIBLE_DUPLICATE) {
    if (duplicateConfidence === "low") {
      counts.possibleDuplicateLow += increment;
    } else {
      counts.possibleDuplicateHigh += increment;
    }
  }
  if (isImportedBatchRow(status, userDecision)) {
    counts.importable += increment;
  }
}

function addCompletedRowStats(
  counts: CompletedImportDraftCounts,
  status: ImportDraftRowStatus,
  userDecision: ImportRowDecision,
  increment = 1,
) {
  counts.total += increment;
  if (isImportedBatchRow(status, userDecision)) {
    counts.imported += increment;
  } else if (
    status === ImportDraftRowStatus.USER_SKIPPED ||
    (status === ImportDraftRowStatus.POSSIBLE_DUPLICATE && userDecision === ImportRowDecision.SKIP)
  ) {
    counts.userSkipped += increment;
  } else if (status === ImportDraftRowStatus.SOURCE_DUPLICATE) {
    counts.sourceDuplicate += increment;
  } else if (status === ImportDraftRowStatus.INVALID) {
    counts.invalid += increment;
  }
}

function mapPendingDraftItem(
  draft: DraftHeaderRow,
  counts: PendingImportDraftCounts,
): PendingImportDraftItem {
  const createdByMemberInactive =
    draft.createdByMember.leftAt !== null || draft.createdByMember.user.status !== UserStatus.ACTIVE;
  return {
    id: draft.id,
    source: draft.source as ImportSource,
    fileName: draft.fileName,
    ledgerId: draft.ledgerId,
    ledgerName: draft.ledger.name,
    ledgerArchivedAt: draft.ledger.archivedAt,
    createdByMemberId: draft.createdByMemberId,
    createdByMemberName: draft.createdByMember.memberName,
    createdByMemberInactive,
    createdAt: draft.createdAt,
    blockedReason: getBlockedReason(draft),
    counts,
  };
}

function mapCompletedDraftItem(
  draft: DraftHeaderRow,
  counts: CompletedImportDraftCounts,
): CompletedImportDraftItem {
  const createdByMemberInactive =
    draft.createdByMember.leftAt !== null || draft.createdByMember.user.status !== UserStatus.ACTIVE;
  return {
    id: draft.id,
    source: draft.source as ImportSource,
    fileName: draft.fileName,
    ledgerId: draft.ledgerId,
    ledgerName: draft.ledger.name,
    ledgerArchivedAt: draft.ledger.archivedAt,
    createdByMemberId: draft.createdByMemberId,
    createdByMemberName: draft.createdByMember.memberName,
    createdByMemberInactive,
    completedAt: draft.completedAt ?? draft.createdAt,
    counts,
  };
}

async function computeEncryptedDraftCounts(
  tx: Prisma.TransactionClient,
  input: {
    householdId: string;
    pendingDrafts: DraftHeaderRow[];
    completedDrafts: DraftHeaderRow[];
  },
): Promise<{
  pendingCounts: Map<string, PendingImportDraftCounts>;
  completedCounts: Map<string, CompletedImportDraftCounts>;
}> {
  const pendingCounts = new Map<string, PendingImportDraftCounts>(
    input.pendingDrafts.map((draft) => [draft.id, emptyPendingCounts()]),
  );
  const completedCounts = new Map<string, CompletedImportDraftCounts>(
    input.completedDrafts.map((draft) => [draft.id, emptyCompletedCounts()]),
  );
  const completedSourceByDraftId = new Map<string, string>(
    input.completedDrafts.map((draft) => [draft.id, draft.source]),
  );
  const allDraftIds = [
    ...input.pendingDrafts.map((draft) => draft.id),
    ...input.completedDrafts.map((draft) => draft.id),
  ];

  if (allDraftIds.length === 0) {
    return { pendingCounts, completedCounts };
  }

  // Track (source, sourceFingerprint) -> draftIds for completed drafts on this page.
  const completedFingerprintToDraftIds = new Map<string, Set<string>>();
  let afterRowId: string | undefined;
  let byteCount = 0;

  while (true) {
    const chunk = await tx.importDraftRow.findMany({
      where: {
        draftId: { in: allDraftIds },
        ...(afterRowId ? { id: { gt: afterRowId } } : {}),
      },
      orderBy: { id: "asc" },
      take: ENCRYPTED_SCAN_BATCH_SIZE,
      select: {
        id: true,
        draftId: true,
        status: true,
        userDecision: true,
        sourceFingerprint: true,
        duplicateCandidates: true,
      },
    });
    byteCount += Buffer.byteLength(JSON.stringify(chunk), "utf8");
    if (byteCount > MAX_FINANCIAL_SCAN_BYTES) {
      throw new EncryptionRequestError("ENCRYPTION_BUDGET");
    }

    for (const row of chunk) {
      const pending = pendingCounts.get(row.draftId);
      if (pending) {
        const confidence =
          row.status === ImportDraftRowStatus.POSSIBLE_DUPLICATE
            ? getDuplicateCandidatesConfidence(toDuplicateCandidates(row.duplicateCandidates))
            : null;
        addPendingRowStats(pending, row.status, row.userDecision, confidence);
        continue;
      }

      const completed = completedCounts.get(row.draftId);
      if (completed) {
        addCompletedRowStats(completed, row.status, row.userDecision);
        if (isImportedBatchRow(row.status, row.userDecision) && row.sourceFingerprint) {
          const source = completedSourceByDraftId.get(row.draftId);
          if (source) {
            const key = `${source}\0${row.sourceFingerprint}`;
            const set = completedFingerprintToDraftIds.get(key) ?? new Set<string>();
            set.add(row.draftId);
            completedFingerprintToDraftIds.set(key, set);
          }
        }
      }
    }

    if (chunk.length < ENCRYPTED_SCAN_BATCH_SIZE) break;
    afterRowId = chunk[chunk.length - 1]!.id;
  }

  if (completedFingerprintToDraftIds.size > 0) {
    let afterTxId: string | undefined;
    while (true) {
      const chunk = await tx.transaction.findMany({
        where: {
          householdId: input.householdId,
          deletedAt: null,
          ...(afterTxId ? { id: { gt: afterTxId } } : {}),
        },
        orderBy: { id: "asc" },
        take: ENCRYPTED_SCAN_BATCH_SIZE,
        select: {
          id: true,
          source: true,
          sourceFingerprint: true,
        },
      });
      byteCount += Buffer.byteLength(JSON.stringify(chunk), "utf8");
      if (byteCount > MAX_FINANCIAL_SCAN_BYTES) {
        throw new EncryptionRequestError("ENCRYPTION_BUDGET");
      }

      for (const txRow of chunk) {
        if (!txRow.source || !txRow.sourceFingerprint) continue;
        const draftIds = completedFingerprintToDraftIds.get(`${txRow.source}\0${txRow.sourceFingerprint}`);
        if (!draftIds) continue;
        for (const draftId of draftIds) {
          const counts = completedCounts.get(draftId);
          if (counts) counts.activeTransactionCount += 1;
        }
      }

      if (chunk.length < ENCRYPTED_SCAN_BATCH_SIZE) break;
      afterTxId = chunk[chunk.length - 1]!.id;
    }
  }

  return { pendingCounts, completedCounts };
}

async function computeUnencryptedDraftCounts(
  tx: Prisma.TransactionClient,
  input: {
    householdId: string;
    pendingDrafts: DraftHeaderRow[];
    completedDrafts: DraftHeaderRow[];
  },
): Promise<{
  pendingCounts: Map<string, PendingImportDraftCounts>;
  completedCounts: Map<string, CompletedImportDraftCounts>;
}> {
  const pendingCounts = new Map<string, PendingImportDraftCounts>(
    input.pendingDrafts.map((draft) => [draft.id, emptyPendingCounts()]),
  );
  const completedCounts = new Map<string, CompletedImportDraftCounts>(
    input.completedDrafts.map((draft) => [draft.id, emptyCompletedCounts()]),
  );
  const pendingDraftIds = input.pendingDrafts.map((draft) => draft.id);
  const completedDraftIds = input.completedDrafts.map((draft) => draft.id);
  const allDraftIds = [...pendingDraftIds, ...completedDraftIds];

  if (allDraftIds.length === 0) {
    return { pendingCounts, completedCounts };
  }

  const [grouped, pendingDuplicateRows, activeCounts] = await Promise.all([
    tx.importDraftRow.groupBy({
      by: ["draftId", "status", "userDecision"],
      where: { draftId: { in: allDraftIds } },
      _count: { _all: true },
    }),
    pendingDraftIds.length > 0
      ? tx.importDraftRow.findMany({
          where: {
            draftId: { in: pendingDraftIds },
            status: ImportDraftRowStatus.POSSIBLE_DUPLICATE,
          },
          select: {
            draftId: true,
            duplicateCandidates: true,
          },
        })
      : Promise.resolve([]),
    completedDraftIds.length > 0
      ? tx.$queryRaw<Array<{ draftId: string; activeCount: number }>>(Prisma.sql`
          SELECT r.draft_id AS "draftId", COUNT(DISTINCT t.id)::int AS "activeCount"
          FROM "ImportDraftRow" r
          JOIN "ImportDraft" d ON d.id = r.draft_id
          JOIN "Transaction" t
            ON t.household_id = d.household_id
           AND t.source = d.source
           AND t.source_fingerprint = r.source_fingerprint
           AND t.deleted_at IS NULL
          WHERE d.id IN (${Prisma.join(completedDraftIds)})
            AND d.household_id = ${input.householdId}
            AND d.status = 'COMPLETED'
            AND r.status IN ('READY', 'POSSIBLE_DUPLICATE')
            AND r.user_decision = 'KEEP'
            AND r.source_fingerprint IS NOT NULL
          GROUP BY r.draft_id
        `)
      : Promise.resolve([]),
  ]);

  for (const group of grouped) {
    const count = group._count._all;
    const pending = pendingCounts.get(group.draftId);
    if (pending) {
      pending.total += count;
      if (group.status === ImportDraftRowStatus.NEEDS_MAPPING) {
        pending.needsMapping += count;
      }
      if (isImportedBatchRow(group.status, group.userDecision)) {
        pending.importable += count;
      }
      continue;
    }

    const completed = completedCounts.get(group.draftId);
    if (completed) {
      addCompletedRowStats(completed, group.status, group.userDecision, count);
    }
  }

  for (const row of pendingDuplicateRows) {
    const pending = pendingCounts.get(row.draftId);
    if (!pending) continue;
    const confidence = getDuplicateCandidatesConfidence(
      toDuplicateCandidates(row.duplicateCandidates),
    );
    if (confidence === "low") {
      pending.possibleDuplicateLow += 1;
    } else {
      pending.possibleDuplicateHigh += 1;
    }
  }

  for (const active of activeCounts) {
    const completed = completedCounts.get(active.draftId);
    if (completed) {
      completed.activeTransactionCount = Number(active.activeCount);
    }
  }

  return { pendingCounts, completedCounts };
}

export async function listPendingImportDraftPreviews(
  sessionUser: HouseholdSession,
  limit = IMPORT_PENDING_PREVIEW_LIMIT,
): Promise<{ totalPendingCount: number; drafts: PendingImportDraftItem[] }> {
  const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? limit : IMPORT_PENDING_PREVIEW_LIMIT;
  const encrypted = isEncryptedRequest();
  const txOptions = encrypted
    ? financialSnapshotOptions
    : { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 10_000, timeout: 15_000 };

  return db.$transaction(async (tx) => {
    await resolveHouseholdContext(tx, sessionUser);

    const totalPendingCount = await tx.importDraft.count({
      where: {
        householdId: sessionUser.householdId,
        status: ImportDraftStatus.PENDING,
      },
    });
    if (totalPendingCount === 0) {
      return { totalPendingCount: 0, drafts: [] };
    }

    const pendingDrafts = await tx.importDraft.findMany({
      where: {
        householdId: sessionUser.householdId,
        status: ImportDraftStatus.PENDING,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: safeLimit,
      select: draftHeaderSelect,
    });

    const { pendingCounts } = encrypted
      ? await computeEncryptedDraftCounts(tx, {
          householdId: sessionUser.householdId,
          pendingDrafts,
          completedDrafts: [],
        })
      : await computeUnencryptedDraftCounts(tx, {
          householdId: sessionUser.householdId,
          pendingDrafts,
          completedDrafts: [],
        });

    return {
      totalPendingCount,
      drafts: pendingDrafts.map((draft) =>
        mapPendingDraftItem(draft, pendingCounts.get(draft.id) ?? emptyPendingCounts()),
      ),
    };
  }, txOptions);
}

export async function listImportHistory(
  sessionUser: HouseholdSession,
  requestedPage = 1,
): Promise<{
  pending: PendingImportDraftItem[];
  completed: CompletedImportDraftItem[];
  page: number;
  pageCount: number;
  totalCompleted: number;
}> {
  const encrypted = isEncryptedRequest();
  const txOptions = encrypted
    ? financialSnapshotOptions
    : { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 10_000, timeout: 15_000 };

  return db.$transaction(async (tx) => {
    await resolveHouseholdContext(tx, sessionUser);

    const [pendingDrafts, totalCompleted] = await Promise.all([
      tx.importDraft.findMany({
        where: {
          householdId: sessionUser.householdId,
          status: ImportDraftStatus.PENDING,
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: draftHeaderSelect,
      }),
      tx.importDraft.count({
        where: {
          householdId: sessionUser.householdId,
          status: ImportDraftStatus.COMPLETED,
        },
      }),
    ]);

    const pageCount = Math.max(1, Math.ceil(totalCompleted / IMPORT_HISTORY_PAGE_SIZE));
    const page =
      Number.isSafeInteger(requestedPage) && requestedPage >= 1
        ? Math.min(requestedPage, pageCount)
        : 1;

    const completedDrafts =
      totalCompleted > 0
        ? await tx.importDraft.findMany({
            where: {
              householdId: sessionUser.householdId,
              status: ImportDraftStatus.COMPLETED,
            },
            orderBy: [{ completedAt: "desc" }, { id: "desc" }],
            skip: (page - 1) * IMPORT_HISTORY_PAGE_SIZE,
            take: IMPORT_HISTORY_PAGE_SIZE,
            select: draftHeaderSelect,
          })
        : [];

    const { pendingCounts, completedCounts } = encrypted
      ? await computeEncryptedDraftCounts(tx, {
          householdId: sessionUser.householdId,
          pendingDrafts,
          completedDrafts,
        })
      : await computeUnencryptedDraftCounts(tx, {
          householdId: sessionUser.householdId,
          pendingDrafts,
          completedDrafts,
        });

    return {
      pending: pendingDrafts.map((draft) =>
        mapPendingDraftItem(draft, pendingCounts.get(draft.id) ?? emptyPendingCounts()),
      ),
      completed: completedDrafts.map((draft) =>
        mapCompletedDraftItem(draft, completedCounts.get(draft.id) ?? emptyCompletedCounts()),
      ),
      page,
      pageCount,
      totalCompleted,
    };
  }, txOptions);
}

export async function deletePendingImportDraft(
  draftId: string,
  sessionUser: HouseholdSession,
): Promise<{ deletedDraftId: string }> {
  const normalizedDraftId = draftId.trim();
  if (!normalizedDraftId || normalizedDraftId.length > MAX_IMPORT_DRAFT_ID_LENGTH) {
    throw new Error("Import draft not found");
  }

  return physicalDb.$transaction(
    async (physical) => {
      const tx = encryptionDatabase(physical, true);
      // Canonical lock order: Household -> HouseholdMember/User -> AppSession -> ImportDraft FOR UPDATE
      await resolveHouseholdContext(tx, sessionUser, { lock: true });

      const lockedDrafts = await tx.$queryRaw<Array<{ id: string; status: ImportDraftStatus }>>`
        SELECT "id", "status"
        FROM "ImportDraft"
        WHERE "id" = ${normalizedDraftId}
          AND "household_id" = ${sessionUser.householdId}
        FOR UPDATE
      `;

      const draft = lockedDrafts[0];
      if (!draft) {
        throw new Error("Import draft not found");
      }
      if (draft.status !== ImportDraftStatus.PENDING) {
        throw new Error("Completed import draft cannot be deleted");
      }

      // Recheck active session after acquiring the draft lock.
      await resolveHouseholdContext(tx, sessionUser, { lock: true });

      const deleted = await tx.importDraft.deleteMany({
        where: {
          id: draft.id,
          householdId: sessionUser.householdId,
          status: ImportDraftStatus.PENDING,
        },
      });
      if (deleted.count !== 1) {
        throw new Error("Completed import draft cannot be deleted");
      }

      return { deletedDraftId: draft.id };
    },
    { maxWait: 10_000, timeout: 30_000 },
  );
}

export async function resolveCompletedImportBatchInTx(
  tx: Prisma.TransactionClient,
  draftId: string,
  householdId: string,
  options: { loadFingerprints?: boolean } = {},
): Promise<CompletedImportBatchQuery | null> {
  const normalizedDraftId = draftId.trim();
  if (!normalizedDraftId || normalizedDraftId.length > MAX_IMPORT_DRAFT_ID_LENGTH) {
    return null;
  }

  const draft = await tx.importDraft.findFirst({
    where: {
      id: normalizedDraftId,
      householdId,
      status: ImportDraftStatus.COMPLETED,
    },
    select: {
      id: true,
      source: true,
      completedAt: true,
      createdAt: true,
      ledgerId: true,
      ledger: {
        select: {
          name: true,
          archivedAt: true,
        },
      },
    },
  });

  if (!draft) {
    return null;
  }

  if (options.loadFingerprints) {
    const fingerprints = new Set<string>();
    let importedCount = 0;
    let afterRowId: string | undefined;
    let byteCount = 0;

    while (true) {
      const chunk = await tx.importDraftRow.findMany({
        where: {
          draftId: draft.id,
          status: { in: [ImportDraftRowStatus.READY, ImportDraftRowStatus.POSSIBLE_DUPLICATE] },
          userDecision: ImportRowDecision.KEEP,
          ...(afterRowId ? { id: { gt: afterRowId } } : {}),
        },
        orderBy: { id: "asc" },
        take: ENCRYPTED_SCAN_BATCH_SIZE,
        select: {
          id: true,
          sourceFingerprint: true,
        },
      });
      byteCount += Buffer.byteLength(JSON.stringify(chunk), "utf8");
      if (byteCount > MAX_FINANCIAL_SCAN_BYTES) {
        throw new EncryptionRequestError("ENCRYPTION_BUDGET");
      }

      for (const row of chunk) {
        importedCount += 1;
        if (row.sourceFingerprint) {
          fingerprints.add(row.sourceFingerprint);
        }
      }

      if (chunk.length < ENCRYPTED_SCAN_BATCH_SIZE) break;
      afterRowId = chunk[chunk.length - 1]!.id;
    }

    return {
      draftId: draft.id,
      source: draft.source as ImportSource,
      completedAt: draft.completedAt ?? draft.createdAt,
      ledgerId: draft.ledgerId,
      ledgerName: draft.ledger.name,
      ledgerArchivedAt: draft.ledger.archivedAt,
      importedCount,
      fingerprints,
    };
  }

  const importedCount = await tx.importDraftRow.count({
    where: {
      draftId: draft.id,
      status: { in: [ImportDraftRowStatus.READY, ImportDraftRowStatus.POSSIBLE_DUPLICATE] },
      userDecision: ImportRowDecision.KEEP,
    },
  });

  return {
    draftId: draft.id,
    source: draft.source as ImportSource,
    completedAt: draft.completedAt ?? draft.createdAt,
    ledgerId: draft.ledgerId,
    ledgerName: draft.ledger.name,
    ledgerArchivedAt: draft.ledger.archivedAt,
    importedCount,
  };
}

export async function resolveCompletedImportBatchQuery(
  draftId: string,
  sessionUser: HouseholdSession,
): Promise<CompletedImportBatchQuery | null> {
  const normalizedDraftId = draftId.trim();
  if (!normalizedDraftId || normalizedDraftId.length > MAX_IMPORT_DRAFT_ID_LENGTH) {
    return null;
  }

  const encrypted = isEncryptedRequest();
  const txOptions = encrypted
    ? financialSnapshotOptions
    : { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 10_000, timeout: 15_000 };

  return db.$transaction(async (tx) => {
    await resolveHouseholdContext(tx, sessionUser);
    return resolveCompletedImportBatchInTx(tx, normalizedDraftId, sessionUser.householdId, {
      loadFingerprints: encrypted,
    });
  }, txOptions);
}
