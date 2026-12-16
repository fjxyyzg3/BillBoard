import { ImportRowDecision, type Prisma, TransactionType } from "@prisma/client";
import {
  ALIPAY_SOURCE,
  CMB_SOURCE,
  type ImportSource,
  type PaymentChannelHint,
  WECHAT_PAY_SOURCE,
} from "@/lib/imports/types";

export type DuplicateConfidence = "high" | "low";

export type DuplicateMatchReason =
  | "SAME_MEMBER"
  | "DIFFERENT_MEMBER"
  | "TIME_CLOSE"
  | "TIME_FAR"
  | "DATE_ONLY_SOURCE"
  | "CHANNEL_MATCH"
  | "NOTE_SIMILAR"
  | "MANUAL_RECORD";

export type DuplicateCandidate = {
  amountFen: number;
  categoryId: string;
  id: string;
  occurredAt: string;
  source: string | null;
  type: TransactionType;
  actorMemberId?: string;
  ledgerId?: string;
  note?: string | null;
  confidence?: DuplicateConfidence;
  reasons?: DuplicateMatchReason[];
  channelMatched?: boolean;
};

export type DuplicateCandidateSourceRecord = {
  amountFen: number;
  categoryId: string;
  id: string;
  occurredAt: Date;
  source: string | null;
  type: TransactionType;
  actorMemberId: string;
  ledgerId: string;
  note: string | null;
};

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const CLOSE_TIME_MS = 15 * 60 * 1000;
const WINDOW_TIME_MS = 2 * 60 * 60 * 1000;
const MAX_CANDIDATE_NOTE_LENGTH = 120;

const STRUCTURAL_PREFIXES = /交易对方：|商品：|招商银行：|对手信息：/gu;
const GENERIC_PAYMENT_STOPWORDS =
  /银联快捷支付|快捷支付|银联消费|网上支付|微信支付|招商银行|财付通|支付宝|一卡通|借记卡|储蓄卡|消费|支付|转账|微信/gu;

export function extractPaymentChannelHint(rawPaymentMethod: string): PaymentChannelHint | undefined {
  const value = rawPaymentMethod.trim();
  if (!value) return undefined;
  if (/(?:信用卡|贷记卡)/u.test(value)) return undefined;
  if (/(?:招商银行|招行)/u.test(value)) return "cmb";
  return undefined;
}

export function extractCmbTargetSourceHint(
  text: string | null | undefined,
): typeof WECHAT_PAY_SOURCE | typeof ALIPAY_SOURCE | undefined {
  if (!text) return undefined;
  if (/(?:财付通|微信)/u.test(text)) return WECHAT_PAY_SOURCE;
  if (/支付宝/u.test(text)) return ALIPAY_SOURCE;
  return undefined;
}

export function isDateOnlyTimestamp(source: string | null, occurredAt: Date): boolean {
  if (source === CMB_SOURCE) return true;
  if (source !== null) return false;
  const shanghaiMs = occurredAt.getTime() + SHANGHAI_OFFSET_MS;
  const offsetInDay = ((shanghaiMs % DAY_MS) + DAY_MS) % DAY_MS;
  return offsetInDay === 0;
}

export function isChannelMatched(input: {
  rowSource: ImportSource;
  rowPaymentChannelHint?: PaymentChannelHint;
  rowText: string;
  candidateSource: string | null;
  candidateNote: string | null;
}): boolean {
  if (
    (input.rowSource === WECHAT_PAY_SOURCE || input.rowSource === ALIPAY_SOURCE) &&
    input.candidateSource === CMB_SOURCE
  ) {
    return (
      input.rowPaymentChannelHint === "cmb" &&
      extractCmbTargetSourceHint(input.candidateNote) === input.rowSource
    );
  }
  if (
    input.rowSource === CMB_SOURCE &&
    (input.candidateSource === WECHAT_PAY_SOURCE || input.candidateSource === ALIPAY_SOURCE)
  ) {
    return extractCmbTargetSourceHint(input.rowText) === input.candidateSource;
  }
  return false;
}

function extractTokens(text: string | null | undefined): string[] {
  if (!text) return [];
  const cleaned = text
    .replace(STRUCTURAL_PREFIXES, " ")
    .replace(GENERIC_PAYMENT_STOPWORDS, " ")
    .toLowerCase();
  const matches = cleaned.match(/[\u4e00-\u9fff]{2,}|[a-z0-9]{2,}/gu);
  return matches ?? [];
}

export function isNoteSimilar(
  rowText: string | null | undefined,
  candidateNote: string | null | undefined,
): boolean {
  const rowTokens = extractTokens(rowText);
  const candidateTokens = extractTokens(candidateNote);
  if (rowTokens.length === 0 || candidateTokens.length === 0) {
    return false;
  }

  const rowNormalized = rowTokens.join("");
  const candidateNormalized = candidateTokens.join("");
  if (rowNormalized.length < 2 || candidateNormalized.length < 2) {
    return false;
  }

  if (
    rowNormalized.includes(candidateNormalized) ||
    candidateNormalized.includes(rowNormalized)
  ) {
    return true;
  }

  let matchedInRow = 0;
  for (const token of new Set(rowTokens)) {
    if (candidateNormalized.includes(token)) {
      matchedInRow += token.length;
    }
  }
  let matchedInCandidate = 0;
  for (const token of new Set(candidateTokens)) {
    if (rowNormalized.includes(token)) {
      matchedInCandidate += token.length;
    }
  }

  const overlapLength = Math.max(matchedInRow, matchedInCandidate);
  const shorterLength = Math.min(rowNormalized.length, candidateNormalized.length);
  return overlapLength >= 2 && overlapLength / shorterLength >= 0.4;
}

export function truncateCandidateNote(note: string | null | undefined): string | null {
  const trimmed = note?.trim();
  if (!trimmed) return null;
  if (trimmed.length <= MAX_CANDIDATE_NOTE_LENGTH) return trimmed;
  return `${trimmed.slice(0, MAX_CANDIDATE_NOTE_LENGTH)}…`;
}

export function buildImportRowDedupeText(row: {
  note?: string | null;
  primaryCategory?: string | null;
  secondaryCategory?: string | null;
}): string {
  return [row.note, row.primaryCategory, row.secondaryCategory]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(" ");
}

function evaluateCandidateScore(input: {
  rowSource: ImportSource;
  rowOccurredAt: Date;
  rowActorMemberId: string | null;
  rowText: string;
  candidateOccurredAt: Date;
  candidateSource: string | null;
  candidateActorMemberId?: string;
  candidateNote?: string | null;
  channelMatched: boolean;
}): { confidence: DuplicateConfidence; reasons: DuplicateMatchReason[] } {
  const reasons: DuplicateMatchReason[] = [];
  const sameMember = Boolean(
    input.rowActorMemberId &&
      input.candidateActorMemberId &&
      input.rowActorMemberId === input.candidateActorMemberId,
  );
  const differentMember = Boolean(
    input.rowActorMemberId &&
      input.candidateActorMemberId &&
      input.rowActorMemberId !== input.candidateActorMemberId,
  );

  if (sameMember) reasons.push("SAME_MEMBER");
  else if (differentMember) reasons.push("DIFFERENT_MEMBER");

  const dateOnly =
    isDateOnlyTimestamp(input.rowSource, input.rowOccurredAt) ||
    isDateOnlyTimestamp(input.candidateSource, input.candidateOccurredAt);
  const diffMs = Math.abs(input.rowOccurredAt.getTime() - input.candidateOccurredAt.getTime());

  if (dateOnly) {
    reasons.push("DATE_ONLY_SOURCE");
  } else if (diffMs <= CLOSE_TIME_MS) {
    reasons.push("TIME_CLOSE");
  } else if (diffMs > WINDOW_TIME_MS) {
    reasons.push("TIME_FAR");
  }

  if (input.channelMatched) {
    reasons.push("CHANNEL_MATCH");
  }

  const noteSimilar = isNoteSimilar(input.rowText, input.candidateNote);
  if (noteSimilar) {
    reasons.push("NOTE_SIMILAR");
  }

  const isManual = input.candidateSource === null;
  if (isManual) {
    reasons.push("MANUAL_RECORD");
  }

  const isHigh =
    sameMember &&
    ((!dateOnly && diffMs <= CLOSE_TIME_MS) ||
      input.channelMatched ||
      (noteSimilar && (dateOnly || diffMs <= WINDOW_TIME_MS)) ||
      (isManual && (dateOnly || diffMs <= WINDOW_TIME_MS)));

  return {
    confidence: isHigh ? "high" : "low",
    reasons,
  };
}

export function sortDuplicateCandidates(candidates: DuplicateCandidate[]): DuplicateCandidate[] {
  return [...candidates].sort((left, right) => {
    const leftRank = (left.confidence ?? "high") === "high" ? 0 : 1;
    const rightRank = (right.confidence ?? "high") === "high" ? 0 : 1;
    if (leftRank !== rightRank) return leftRank - rightRank;
    return Date.parse(left.occurredAt) - Date.parse(right.occurredAt);
  });
}

export function scoreCrossSourceCandidates(input: {
  rowSource: ImportSource;
  rowType: TransactionType;
  rowOccurredAt: Date;
  rowActorMemberId: string | null;
  rowText: string;
  rowPaymentChannelHint?: PaymentChannelHint;
  candidates: DuplicateCandidateSourceRecord[];
}): DuplicateCandidate[] {
  const scored: DuplicateCandidate[] = [];

  for (const candidate of input.candidates) {
    if (candidate.type !== input.rowType) {
      continue;
    }

    const channelMatched = isChannelMatched({
      rowSource: input.rowSource,
      rowPaymentChannelHint: input.rowPaymentChannelHint,
      rowText: input.rowText,
      candidateSource: candidate.source,
      candidateNote: candidate.note,
    });
    const { confidence, reasons } = evaluateCandidateScore({
      rowSource: input.rowSource,
      rowOccurredAt: input.rowOccurredAt,
      rowActorMemberId: input.rowActorMemberId,
      rowText: input.rowText,
      candidateOccurredAt: candidate.occurredAt,
      candidateSource: candidate.source,
      candidateActorMemberId: candidate.actorMemberId,
      candidateNote: candidate.note,
      channelMatched,
    });

    scored.push({
      id: candidate.id,
      amountFen: candidate.amountFen,
      categoryId: candidate.categoryId,
      occurredAt: candidate.occurredAt.toISOString(),
      source: candidate.source,
      type: candidate.type,
      actorMemberId: candidate.actorMemberId,
      ledgerId: candidate.ledgerId,
      note: truncateCandidateNote(candidate.note),
      confidence,
      reasons,
      ...(channelMatched ? { channelMatched: true } : {}),
    });
  }

  return sortDuplicateCandidates(scored);
}

export function recomputeCandidatesForActorMember(input: {
  candidates: DuplicateCandidate[];
  rowSource: ImportSource;
  rowOccurredAt: Date | null;
  rowActorMemberId: string | null;
  rowText: string;
}): DuplicateCandidate[] {
  if (!input.rowOccurredAt || input.candidates.length === 0) {
    return input.candidates;
  }

  const recomputed = input.candidates.map((candidate) => {
    // Preserve legacy candidates that do not carry actorMemberId as high confidence.
    if (!candidate.actorMemberId) {
      return candidate;
    }
    const candidateOccurredAt = new Date(candidate.occurredAt);
    if (Number.isNaN(candidateOccurredAt.getTime())) {
      return candidate;
    }
    const channelMatched = Boolean(candidate.channelMatched);
    const { confidence, reasons } = evaluateCandidateScore({
      rowSource: input.rowSource,
      rowOccurredAt: input.rowOccurredAt!,
      rowActorMemberId: input.rowActorMemberId,
      rowText: input.rowText,
      candidateOccurredAt,
      candidateSource: candidate.source,
      candidateActorMemberId: candidate.actorMemberId,
      candidateNote: candidate.note,
      channelMatched,
    });

    return {
      ...candidate,
      confidence,
      reasons,
    };
  });

  return sortDuplicateCandidates(recomputed);
}

export function toDuplicateCandidates(value: Prisma.JsonValue | null): DuplicateCandidate[] {
  return Array.isArray(value) ? (value as DuplicateCandidate[]) : [];
}

export function getDuplicateCandidatesConfidence(
  candidates: DuplicateCandidate[],
): DuplicateConfidence | null {
  if (candidates.length === 0) return null;
  return candidates.some((candidate) => (candidate.confidence ?? "high") === "high")
    ? "high"
    : "low";
}

export function defaultDecisionForDuplicateCandidates(
  candidates: DuplicateCandidate[],
): ImportRowDecision {
  return getDuplicateCandidatesConfidence(candidates) === "low"
    ? ImportRowDecision.KEEP
    : ImportRowDecision.SKIP;
}

export function resolveRecomputedPossibleDuplicateDecision(input: {
  currentDecision: ImportRowDecision;
  oldCandidates: DuplicateCandidate[];
  newCandidates: DuplicateCandidate[];
}): ImportRowDecision {
  const oldDefault = defaultDecisionForDuplicateCandidates(input.oldCandidates);
  if (input.currentDecision !== oldDefault) {
    return input.currentDecision;
  }
  return defaultDecisionForDuplicateCandidates(input.newCandidates);
}
