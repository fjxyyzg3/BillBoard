import type { Metadata } from "next";
import { cookies } from "next/headers";
import { ThemeProvider } from "@/components/christmas-theme";
import { ImportReviewHistoryGuard } from "@/components/import-review-history-guard";
import { BrowserStateLifecycle } from "@/components/browser-state-lifecycle";
import { getMessages } from "@/lib/i18n";
import { getServerLocale } from "@/lib/i18n-server";
import { isOpsAdminInstance } from "@/lib/ops/config";
import { parseTheme, THEME_COOKIE } from "@/lib/theme";
import "./globals.css";
import "./christmas.css";
import "./winter.css";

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
  const theme = isOpsAdminInstance() ? "default" : parseTheme((await cookies()).get(THEME_COOKIE)?.value);

  return (
    <html lang={locale}>
      <body className="min-h-screen bg-[var(--ios-bg)] text-[var(--ios-text)] antialiased">
        <ImportReviewHistoryGuard />
        <BrowserStateLifecycle />
        <ThemeProvider initialTheme={theme}>{children}</ThemeProvider>
      </body>
    </html>
  );
}
