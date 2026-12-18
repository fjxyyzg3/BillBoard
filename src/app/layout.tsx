import type { Metadata } from "next";
import { cookies } from "next/headers";
import { ChristmasTheme } from "@/components/christmas-theme";
import { ImportReviewHistoryGuard } from "@/components/import-review-history-guard";
import { EncryptionLifecycle } from "@/components/encryption-lifecycle";
import { getMessages } from "@/lib/i18n";
import { getServerLocale } from "@/lib/i18n-server";
import { isOpsAdminInstance } from "@/lib/ops/config";
import { CHRISTMAS_THEME, THEME_COOKIE } from "@/lib/theme";
import "./globals.css";
import "./christmas.css";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getServerLocale();
  const messages = getMessages(locale);

  return {
    title: messages.metadata.title,
    description: messages.metadata.description,
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getServerLocale();
  const christmas = !isOpsAdminInstance() && (await cookies()).get(THEME_COOKIE)?.value === CHRISTMAS_THEME;

  return (
    <html lang={locale}>
      <body className="min-h-screen bg-[var(--ios-bg)] text-[var(--ios-text)] antialiased">
        <ImportReviewHistoryGuard />
        <EncryptionLifecycle />
        <ChristmasTheme initialEnabled={christmas}>{children}</ChristmasTheme>
      </body>
    </html>
  );
}
