"use client";

import Link from "next/link";
import { useEffect, useRef, type ComponentProps } from "react";
import { useVoiceAccounting } from "@/components/voice-accounting-provider";
import { createVoicePress } from "@/lib/voice/press";

const TOUCH_CLICK_SUPPRESS_MS = 400;

export function VoiceEntryLink({ children, onClick, className, ...props }: ComponentProps<typeof Link>) {
  const voice = useVoiceAccounting();
  const latest = useRef(voice);
  useEffect(() => { latest.current = voice; }, [voice]);
  const suppressClick = useRef(false);
  const suppressResetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const held = useRef(false);
  const touchPrevented = useRef(false);
  const activePointerId = useRef<number | null>(null);
  const routeRef = useRef("");
  const linkRef = useRef<HTMLAnchorElement>(null);
  const pressRef = useRef<ReturnType<typeof createVoicePress> | null>(null);

  useEffect(() => {
    const clearHoldProtection = () => {
      document.documentElement.classList.remove("bb-voice-holding");
    };
    const clearSuppressReset = () => {
      clearTimeout(suppressResetTimer.current);
      suppressResetTimer.current = undefined;
    };
    const scheduleSuppressReset = () => {
      clearSuppressReset();
      suppressResetTimer.current = setTimeout(() => {
        suppressClick.current = false;
        linkRef.current?.removeAttribute("data-voice-consumed");
      }, TOUCH_CLICK_SUPPRESS_MS);
    };
    const resetGesture = () => {
      held.current = false;
      activePointerId.current = null;
      touchPrevented.current = false;
      clearHoldProtection();
    };
    const press = createVoicePress({
      onLongPress: () => {
        if (document.hidden || routeRef.current !== window.location.pathname + window.location.search) {
          press.cancel();
          resetGesture();
          return;
        }
        suppressClick.current = true;
        linkRef.current?.setAttribute("data-voice-consumed", "true");
        window.getSelection()?.removeAllRanges();
        latest.current.begin("hold");
      },
      onCancelChange: (armed) => latest.current.armCancel(armed),
    });
    pressRef.current = press;

    const interrupt = () => {
      if (!held.current) return;
      const wasTouchPrevented = touchPrevented.current;
      resetGesture();
      press.cancel();
      suppressClick.current = true;
      if (wasTouchPrevented) scheduleSuppressReset();
      latest.current.cancel();
    };
    const visibility = () => { if (document.hidden) interrupt(); };
    const preventSelect = (event: Event) => {
      if (held.current) event.preventDefault();
    };
    const onWindowPointerMove = (event: PointerEvent) => {
      if (!held.current || event.pointerId !== activePointerId.current) return;
      press.move(event.pointerId, event.clientY);
    };
    const onWindowPointerUp = (event: PointerEvent) => {
      if (!held.current || event.pointerId !== activePointerId.current) return;
      const wasTouchPrevented = touchPrevented.current;
      const outcome = press.end(event.pointerId);
      if (outcome === "ignored") return;
      resetGesture();
      const link = linkRef.current;
      if (link?.hasPointerCapture?.(event.pointerId)) link.releasePointerCapture(event.pointerId);
      if (outcome === "submit") {
        suppressClick.current = true;
        if (wasTouchPrevented) scheduleSuppressReset();
        latest.current.finish();
      } else if (outcome === "cancel") {
        suppressClick.current = true;
        if (wasTouchPrevented) scheduleSuppressReset();
        latest.current.cancel();
      } else if (outcome === "short" && wasTouchPrevented && link) {
        const rect = link.getBoundingClientRect();
        const inside = event.clientX >= rect.left && event.clientX <= rect.right
          && event.clientY >= rect.top && event.clientY <= rect.bottom;
        if (inside) {
          // touchstart.preventDefault() suppresses native click; synthesize short-tap navigation when released on the link.
          suppressClick.current = false;
          link.click();
          suppressClick.current = true;
          scheduleSuppressReset();
        }
      }
    };
    const onWindowPointerCancel = (event: PointerEvent) => {
      if (!held.current || event.pointerId !== activePointerId.current) return;
      interrupt();
    };
    const onTouchStart = (event: TouchEvent) => {
      // Stop iOS WebKit's native long-press text selection loupe and link callout before the hold threshold fires.
      if (!event.cancelable) return;
      if (event.touches.length === 1) {
        event.preventDefault();
        touchPrevented.current = true;
      } else if (held.current) {
        event.preventDefault();
      }
    };

    const link = linkRef.current;
    link?.addEventListener("touchstart", onTouchStart, { passive: false });
    window.addEventListener("pointermove", onWindowPointerMove, true);
    window.addEventListener("pointerup", onWindowPointerUp, true);
    window.addEventListener("pointercancel", onWindowPointerCancel, true);
    window.addEventListener("blur", interrupt);
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("selectstart", preventSelect, true);
    return () => {
      link?.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("pointermove", onWindowPointerMove, true);
      window.removeEventListener("pointerup", onWindowPointerUp, true);
      window.removeEventListener("pointercancel", onWindowPointerCancel, true);
      window.removeEventListener("blur", interrupt);
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("selectstart", preventSelect, true);
      clearSuppressReset();
      interrupt();
      press.cancel();
      pressRef.current = null;
    };
  }, []);

  // Keep iOS link previews and text selection loupe from taking over the recording gesture.
  return <Link {...props} ref={linkRef} aria-keyshortcuts="Space" className={`${className ?? ""} touch-none select-none [-webkit-touch-callout:none]`} title={voice.hint}
    onContextMenu={(event) => event.preventDefault()}
    onDragStart={(event) => event.preventDefault()}
    onPointerDown={(event) => {
      if (!event.isPrimary || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      clearTimeout(suppressResetTimer.current);
      suppressResetTimer.current = undefined;
      routeRef.current = window.location.pathname + window.location.search;
      suppressClick.current = false;
      if (event.pointerType !== "touch") touchPrevented.current = false;
      linkRef.current?.removeAttribute("data-voice-consumed");
      if (pressRef.current?.begin(event.pointerId, event.clientY)) {
        held.current = true;
        activePointerId.current = event.pointerId;
        document.documentElement.classList.add("bb-voice-holding");
        if (event.pointerType === "mouse") event.currentTarget.setPointerCapture(event.pointerId);
      }
    }}
    onKeyDown={(event) => {
      clearTimeout(suppressResetTimer.current);
      suppressResetTimer.current = undefined;
      suppressClick.current = false;
      if (event.key === " " && !event.repeat) { event.preventDefault(); latest.current.begin("manual"); }
    }}
    onClick={(event) => {
      if (suppressClick.current) { event.preventDefault(); suppressClick.current = false; linkRef.current?.removeAttribute("data-voice-consumed"); return; }
      onClick?.(event);
    }}>{children}</Link>;
}
