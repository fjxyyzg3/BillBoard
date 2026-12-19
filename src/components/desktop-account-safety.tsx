"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { desktopOperationBusy, parseDesktopMessage } from "@/lib/desktop-updater";
import type { Locale } from "@/lib/i18n";

/** Account pages have no updater UI, but still report work for the native close guard. */
export function DesktopAccountSafety({ identity, locale }: { identity: string; locale: Locale }) {
  const pathname = usePathname();
  useEffect(() => {
    const bridge = window.BillBoardDesktop;
    if (!bridge || typeof bridge.postMessage !== "function" || typeof bridge.subscribe !== "function") return;
    function safety() {
      return {
        ready: true,
        busy: desktopOperationBusy() || Boolean(document.querySelector('[aria-busy="true"],[data-desktop-update-blocked="true"]')),
        dirty: Boolean(document.querySelector('[data-desktop-update-dirty="true"]')),
        identity,
        locale,
      };
    }
    const listener = (event: { data: string }) => {
      const message = parseDesktopMessage(event.data);
      // A previous page's installation intent never carries into account management.
      if (message && "type" in message && message.type === "prepare") {
        bridge!.postMessage(JSON.stringify({ command: "prepared", ...safety(), ready: false, requestId: message.requestId }));
      }
    };
    const unsubscribe = bridge.subscribe(listener);
    function heartbeat() { bridge!.postMessage(JSON.stringify({ command: "safety", ...safety() })); }
    heartbeat();
    const timer = window.setInterval(heartbeat, 1000);
    return () => {
      window.clearInterval(timer);
      unsubscribe();
      bridge.postMessage(JSON.stringify({ command: "safety", ready: false, busy: true, dirty: true, identity: "", locale }));
    };
  }, [pathname, identity, locale]);
  return null;
}
