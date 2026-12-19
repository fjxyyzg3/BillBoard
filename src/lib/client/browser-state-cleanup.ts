import { clearReconciliationApplicationPointers } from "@/lib/reports/bill-reconciliation-controller";
import { clearEntryBrowserState } from "@/lib/transactions/entry-context";

export const BROWSER_STATE_CHANNEL = "billboard-browser-state";
const LEGACY_INDEXED_DB_NAME = "billboard-household-keys-v1";
const EXTRA_SESSION_KEYS = [
  "billboard:active-entry-identity:v1",
  "billboard:active-entry-context:v1",
  "billboard:encryption-identity:v1",
  "billboard:bill-analysis-pending:v1",
];

export function clearLocalBrowserState(): void {
  try {
    if (typeof window !== "undefined") {
      clearEntryBrowserState(window.sessionStorage);
      for (const key of EXTRA_SESSION_KEYS) window.sessionStorage.removeItem(key);
    }
  } catch {
    // Best-effort cleanup never blocks sign-out or account transitions.
  }

  try {
    if (typeof window !== "undefined") {
      clearReconciliationApplicationPointers(window.localStorage);
    }
  } catch {
    // Identity-bound metadata cannot grant access when browser storage is unavailable.
  }

  try {
    if (typeof indexedDB !== "undefined") {
      indexedDB.deleteDatabase(LEGACY_INDEXED_DB_NAME);
    }
  } catch {
    // Ignore unsupported or restricted IndexedDB environments.
  }
}

export function clearAccountBrowserState(): void {
  clearLocalBrowserState();
  try {
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(BROWSER_STATE_CHANNEL);
      channel.postMessage("clear");
      channel.close();
    }
  } catch {
    // Ignore restricted broadcast channels.
  }
}
