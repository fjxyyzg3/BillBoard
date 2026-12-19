"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AccountSignOutForm } from "@/components/browser-state-lifecycle";
import { clearAccountBrowserState } from "@/lib/client/browser-state-cleanup";
import type { Locale, Messages } from "@/lib/i18n";

export function AccountAccessState({ labels, signOut }: { labels: Messages["accountAccess"]; signOut: () => Promise<void>; locale?: Locale }) {
  useEffect(() => {
    clearAccountBrowserState();
  }, []);

  return <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 px-6 py-12">
    <h1 className="bb-section-title">{labels.title}</h1>
    <p className="text-sm leading-relaxed text-[var(--bb-muted)]">{labels.description}</p>
    <p className="text-sm text-[var(--bb-muted)]">{labels.availability}</p>
    <Link className="inline-flex min-h-11 items-center justify-center rounded-xl border border-[var(--bb-warm-line)] bg-white px-4 py-3 text-sm font-medium" href="/account">{labels.account}</Link>
    <AccountSignOutForm action={signOut}>
      <button className="min-h-11 w-full rounded-xl bg-[var(--bb-primary)] px-4 py-3 font-semibold text-white" type="submit">{labels.logout}</button>
    </AccountSignOutForm>
  </main>;
}
