import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { isRecordAmountFilter, type RecordAmountFilter } from "@/lib/records/amount-filter";
import { MAX_RECORD_SEARCH_LENGTH } from "@/lib/records/filter";
import { z } from "zod";
import type { EntryContext } from "@/lib/transactions/entry-context";
import type { LedgerScope } from "@/lib/ledgers/selection";

const TOKEN_VERSION = "v3";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const MAX_TOKEN_LENGTH = 4096;
const TOKEN_AAD_PREFIX = "billboard-record-search";
const AMOUNT_TOKEN_AAD_PREFIX = "billboard-record-amount";

export type RecordReadContext = { householdId: string; memberId: string; scope: LedgerScope };
type FilterContext = RecordReadContext | EntryContext;
const readContextSchema = z.object({
  householdId: z.string().min(1),
  memberId: z.string().min(1),
  scope: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("household") }),
    z.object({ kind: z.literal("ledger"), ledgerId: z.string().min(1) }),
  ]),
});

function normalizeContext(context: FilterContext): RecordReadContext | undefined {
  if (!context || typeof context !== "object") return undefined;
  const parsed = readContextSchema.safeParse("scope" in context ? context : {
    householdId: context.householdId, memberId: context.memberId,
    scope: { kind: "ledger", ledgerId: context.ledgerId },
  });
  return parsed.success ? parsed.data : undefined;
}

type RecordFilterTokenPayload = {
  context: RecordReadContext;
  search?: string;
  amount?: RecordAmountFilter;
};

function getTokenKey() {
  const secret = process.env.AUTH_SECRET;

  if (!secret) {
    throw new Error("AUTH_SECRET is required to protect record search tokens");
  }

  return createHash("sha256").update(secret).digest();
}

function getAdditionalAuthenticatedData(context: RecordReadContext, purpose: string) {
  const scope = [context.householdId, context.memberId, context.scope.kind,
    ...(context.scope.kind === "ledger" ? [context.scope.ledgerId] : [])].map(encodeURIComponent).join(":");
  return Buffer.from(`${purpose}:${TOKEN_VERSION}:${scope}`, "utf8");
}

function encode(value: Buffer) {
  return value.toString("base64url");
}

function createToken(payload: RecordFilterTokenPayload, purpose: string): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", getTokenKey(), iv);
  cipher.setAAD(getAdditionalAuthenticatedData(payload.context, purpose));
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payload)),
    cipher.final(),
  ]);

  return [TOKEN_VERSION, encode(iv), encode(cipher.getAuthTag()), encode(encrypted)].join(".");
}

function decodeToken(
  token: string | undefined,
  context: FilterContext,
  purpose: string,
): Partial<RecordFilterTokenPayload> | undefined {
  const normalizedContext = normalizeContext(context);
  if (!token || token.length > MAX_TOKEN_LENGTH || !normalizedContext) {
    return undefined;
  }

  const parts = token.split(".");

  if (parts.length !== 4 || parts[0] !== TOKEN_VERSION) {
    return undefined;
  }

  try {
    const iv = Buffer.from(parts[1], "base64url");
    const authTag = Buffer.from(parts[2], "base64url");
    const encrypted = Buffer.from(parts[3], "base64url");

    if (iv.length !== IV_LENGTH || authTag.length !== AUTH_TAG_LENGTH || encrypted.length === 0) {
      return undefined;
    }

    const decipher = createDecipheriv("aes-256-gcm", getTokenKey(), iv);
    decipher.setAAD(getAdditionalAuthenticatedData(normalizedContext, purpose));
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    const payload = JSON.parse(decrypted.toString("utf8")) as Partial<RecordFilterTokenPayload>;

    const parsedContext = readContextSchema.safeParse(payload.context);
    if (!parsedContext.success || !getAdditionalAuthenticatedData(parsedContext.data, purpose).equals(getAdditionalAuthenticatedData(normalizedContext, purpose))) {
      return undefined;
    }

    return payload;
  } catch {
    return undefined;
  }
}

export function createRecordSearchToken(search: string, context: FilterContext): string | undefined {
  const normalizedSearch = search.trim();

  const normalizedContext = normalizeContext(context);
  if (!normalizedSearch || normalizedSearch.length > MAX_RECORD_SEARCH_LENGTH || !normalizedContext) {
    return undefined;
  }

  return createToken({ context: normalizedContext, search: normalizedSearch }, TOKEN_AAD_PREFIX);
}

export function decodeRecordSearchToken(
  token: string | undefined,
  context: FilterContext,
): string | undefined {
  const payload = decodeToken(token, context, TOKEN_AAD_PREFIX);
  const normalized = typeof payload?.search === "string" ? payload.search.trim() : "";
  return normalized && normalized.length <= MAX_RECORD_SEARCH_LENGTH ? normalized : undefined;
}

export function createRecordAmountToken(
  amount: RecordAmountFilter | undefined,
  context: FilterContext,
): string | undefined {
  const normalizedContext = normalizeContext(context);
  if (!isRecordAmountFilter(amount) || !normalizedContext) {
    return undefined;
  }

  return createToken({ context: normalizedContext, amount }, AMOUNT_TOKEN_AAD_PREFIX);
}

export function decodeRecordAmountToken(
  token: string | undefined,
  context: FilterContext,
): RecordAmountFilter | undefined {
  const payload = decodeToken(token, context, AMOUNT_TOKEN_AAD_PREFIX);
  return isRecordAmountFilter(payload?.amount) ? payload.amount : undefined;
}
