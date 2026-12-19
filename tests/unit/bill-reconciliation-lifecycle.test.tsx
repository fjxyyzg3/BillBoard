import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserStateLifecycle } from "@/components/browser-state-lifecycle";
import { BROWSER_STATE_CHANNEL, clearAccountBrowserState } from "@/lib/client/browser-state-cleanup";
import { reconciliationApplicationStorageKey, RECONCILIATION_APPLICATION_STORAGE_KEY } from "@/lib/reports/bill-reconciliation-controller";

const harness = vi.hoisted(() => ({ effects: [] as Array<() => void | (() => void)> }));
vi.mock("react", async (original) => ({ ...await original<typeof import("react")>(), useEffect: (effect: () => void | (() => void)) => { harness.effects.push(effect); } }));

describe("reconciliation result-check pointer lifecycle", () => {
  let localData: Map<string, string>;
  let sessionData: Map<string, string>;
  const deletedDbs: string[] = [];
  const postedMessages: Array<{ channel: string; data: unknown }> = [];
  const channels: Array<{ name: string; onmessage: ((event: { data: string }) => void) | null }> = [];

  beforeEach(() => {
    localData = new Map([
      [RECONCILIATION_APPLICATION_STORAGE_KEY, "identity-bound-pending-uuid"],
      [reconciliationApplicationStorageKey("household:member", "00000000-0000-4000-8000-000000000002"), "second-pending-uuid"],
    ]);
    sessionData = new Map([
      ["billboard:encryption-identity:v1", "legacy-identity"],
      ["billboard:active-entry-identity:v1", "household:member"],
      ["billboard:transaction-draft:v1:member", "draft"],
    ]);
    harness.effects = [];
    deletedDbs.length = 0;
    postedMessages.length = 0;
    channels.length = 0;
    vi.stubGlobal("window", {
      localStorage: {
        get length() { return localData.size; },
        key: (index: number) => [...localData.keys()][index] ?? null,
        removeItem: (key: string) => { localData.delete(key); },
      },
      sessionStorage: {
        get length() { return sessionData.size; },
        key: (index: number) => [...sessionData.keys()][index] ?? null,
        getItem: (key: string) => sessionData.get(key) ?? null,
        removeItem: (key: string) => { sessionData.delete(key); },
      },
    });
    vi.stubGlobal("indexedDB", {
      deleteDatabase: (name: string) => { deletedDbs.push(name); },
    });
    vi.stubGlobal("BroadcastChannel", class {
      name: string;
      onmessage: ((event: { data: string }) => void) | null = null;
      constructor(name: string) { this.name = name; channels.push(this); }
      postMessage(data: unknown) { postedMessages.push({ channel: this.name, data }); }
      close() {}
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("clears reconciliation pointers, session state, legacy IndexedDB, and broadcasts clear on sign-out", () => {
    clearAccountBrowserState();
    expect(localData.has(RECONCILIATION_APPLICATION_STORAGE_KEY)).toBe(false);
    expect(localData.size).toBe(0);
    expect(sessionData.size).toBe(0);
    expect(deletedDbs).toEqual(["billboard-household-keys-v1"]);
    expect(postedMessages).toEqual([{ channel: BROWSER_STATE_CHANNEL, data: "clear" }]);
  });

  it("never throws when browser storage or IndexedDB is unavailable", () => {
    vi.stubGlobal("window", {
      get localStorage() { throw new Error("Storage blocked"); },
      get sessionStorage() { throw new Error("Storage blocked"); },
    });
    vi.stubGlobal("indexedDB", {
      deleteDatabase: () => { throw new Error("IndexedDB blocked"); },
    });
    expect(() => clearAccountBrowserState()).not.toThrow();
  });

  it("clears another tab’s pointer when a shared clear broadcast arrives", () => {
    BrowserStateLifecycle();
    const cleanup = harness.effects[0]();
    expect(channels[0].name).toBe(BROWSER_STATE_CHANNEL);
    channels[0].onmessage?.({ data: "clear" });
    expect(localData.has(RECONCILIATION_APPLICATION_STORAGE_KEY)).toBe(false);
    expect(localData.size).toBe(0);
    expect(sessionData.size).toBe(0);
    expect(deletedDbs).toEqual(["billboard-household-keys-v1"]);
    cleanup?.();
  });
});
