import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createHouseholdCode, createKeyRing, encodeHouseholdCode, sealKeyRing } from "@/lib/encryption/crypto";
import { runEncryptionContext } from "@/lib/encryption/request-context";
import { AMOUNT_VISIBILITY_COOKIE, serializeAmountVisibilityCookie } from "@/lib/privacy/amount-visibility";
import { deriveAmountVisibilityScope } from "@/lib/privacy/amount-visibility-server";

vi.mock("server-only", () => ({}));

if (existsSync(".env")) process.loadEnvFile(".env");
if (existsSync(".env.example")) process.loadEnvFile(".env.example");

const state = vi.hoisted(() => ({
  session: undefined as
    | { id: string; email: string; name: string; householdId: string; memberId: string; appSessionId: string; role: "OWNER" }
    | undefined,
  cookieMap: new Map<string, string>(),
  deletedCookies: [] as string[],
}));

vi.mock("@/auth", () => ({
  signOut: vi.fn(async () => undefined),
}));
vi.mock("@/lib/auth/session", () => ({
  requireAppSession: vi.fn(async () => {
    if (!state.session) throw new Error("Unauthorized");
    return state.session;
  }),
  requireAccountSession: vi.fn(async () => {
    if (!state.session) throw new Error("Unauthorized");
    return state.session;
  }),
}));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({
    origin: "http://localhost:2500",
    host: "localhost:2500",
    "x-forwarded-proto": "http",
    "sec-fetch-site": "same-origin",
  })),
  cookies: vi.fn(async () => ({
    get: (name: string) => {
      const value = state.cookieMap.get(name);
      return value === undefined ? undefined : { name, value };
    },
    delete: (name: string) => {
      state.cookieMap.delete(name);
      state.deletedCookies.push(name);
    },
  })),
}));
vi.mock("@/lib/i18n-server", () => ({
  getServerLocale: vi.fn(async () => "zh-CN"),
}));

let db: typeof import("@/lib/db").db;
let signOutCurrentAccount: typeof import("@/lib/auth/sign-out").signOutCurrentAccount;
let viewPOST: typeof import("@/app/api/household/view/route").POST;
const householdIds: string[] = [];
const userIds: string[] = [];

beforeAll(async () => {
  ({ db } = await import("@/lib/db"));
  ({ signOutCurrentAccount } = await import("@/lib/auth/sign-out"));
  ({ POST: viewPOST } = await import("@/app/api/household/view/route"));
});

afterAll(async () => {
  const raw = new PrismaClient();
  try {
    if (householdIds.length) await raw.household.deleteMany({ where: { id: { in: householdIds } } });
    if (userIds.length) await raw.user.deleteMany({ where: { id: { in: userIds } } });
  } finally {
    await raw.$disconnect();
  }
});

describe("amount visibility sign-out and encrypted shell propagation", () => {
  it("propagates initialAmountHidden through /api/household/view without exposing appSessionId and clears cookie on sign-out", async () => {
    const raw = new PrismaClient();
    const user = await raw.user.create({
      data: { email: `vis-${randomUUID()}@example.test`, displayName: "Vis User", passwordHash: "not-used" },
    });
    userIds.push(user.id);
    const household = await raw.household.create({
      data: { name: "Vis Household" },
    });
    householdIds.push(household.id);
    const member = await raw.householdMember.create({
      data: { householdId: household.id, userId: user.id, memberName: "Vis Member", role: "OWNER" },
    });
    const appSession = await raw.appSession.create({
      data: { sessionKey: randomUUID(), userId: user.id, memberId: member.id, expiresAt: new Date(Date.now() + 3_600_000) },
    });

    state.session = {
      id: user.id,
      email: user.email,
      name: user.displayName,
      householdId: household.id,
      memberId: member.id,
      appSessionId: appSession.id,
      role: "OWNER",
    };

    const code = createHouseholdCode(household.id);
    const ring = createKeyRing(code);
    await raw.householdEncryption.create({
      data: {
        householdId: household.id,
        mode: "ENCRYPTED",
        revision: 1,
        generation: ring.generation,
        keyVersion: ring.currentKeyVersion,
        sealedKeyRing: await sealKeyRing(code, ring),
      },
    });
    await runEncryptionContext(
      {
        session: state.session,
        mode: "ENCRYPTED",
        configMode: "ENCRYPTED",
        revision: 1,
        ring: structuredClone(ring),
        expiresAt: Date.now() + 180_000,
        disposed: false,
        readOnly: false,
      },
      async () => {
        await db.ledger.create({ data: { householdId: household.id, name: "Default", isDefault: true } });
      },
    );
    await raw.$disconnect();

    const scope = deriveAmountVisibilityScope({
      householdId: household.id,
      memberId: member.id,
      appSessionId: appSession.id,
    });
    state.cookieMap.set(AMOUNT_VISIBILITY_COOKIE, serializeAmountVisibilityCookie(scope, true));

    const response = await viewPOST(
      new Request("http://localhost:2500/api/household/view", {
        method: "POST",
        headers: {
          origin: "http://localhost:2500",
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          page: "records",
          search: "",
          encryption: { code: encodeHouseholdCode(code), revision: 1 },
        }),
      }),
    );

    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(appSession.id);
    const payload = JSON.parse(text) as { shell: { initialAmountHidden: boolean; amountVisibilityScope: string } };
    expect(payload.shell.initialAmountHidden).toBe(true);
    expect(payload.shell.amountVisibilityScope).toBe(scope);

    // Sign out clears bb_amount_hidden cookie.
    await signOutCurrentAccount({ redirectTo: "/login" });
    expect(state.deletedCookies).toContain(AMOUNT_VISIBILITY_COOKIE);
    expect(state.cookieMap.has(AMOUNT_VISIBILITY_COOKIE)).toBe(false);
  });
});
