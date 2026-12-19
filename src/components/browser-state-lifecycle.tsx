"use client";

import { useEffect, type ComponentProps } from "react";
import { BROWSER_STATE_CHANNEL, clearAccountBrowserState, clearLocalBrowserState } from "@/lib/client/browser-state-cleanup";

export function BrowserStateLifecycle() {
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    let channel: BroadcastChannel | undefined;
    try {
      channel = new BroadcastChannel(BROWSER_STATE_CHANNEL);
      channel.onmessage = (event) => {
        if (event.data === "clear") clearLocalBrowserState();
      };
    } catch {
      return;
    }
    return () => {
      try { channel?.close(); } catch { /* ignore */ }
    };
  }, []);
  return null;
}

export function AccountSignOutForm({ action, children, ...props }: Omit<ComponentProps<"form">, "action"> & { action: () => Promise<void> }) {
  return (
    <form
      {...props}
      action={async () => {
        clearAccountBrowserState();
        await action();
      }}
    >
      {children}
    </form>
  );
}
