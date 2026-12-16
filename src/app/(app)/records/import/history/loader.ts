import { AppEventType } from "@prisma/client";
import { requireAppSession } from "@/lib/auth/session";
import { getServerLocale } from "@/lib/i18n-server";
import { listImportHistory } from "@/lib/imports/history";
import { recordAppEvent } from "@/lib/ops/record-event";

type ImportHistoryPageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

function parsePageParam(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return 1;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1;
}

export async function loadImportHistoryPage({ searchParams }: ImportHistoryPageProps) {
  const sessionUser = await requireAppSession();
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const requestedPage = parsePageParam(resolvedSearchParams?.page);

  await recordAppEvent({
    eventType: AppEventType.PAGE_VIEW,
    householdId: sessionUser.householdId,
    memberId: sessionUser.memberId,
    path: "/records/import/history",
    summary: "访问 导入历史",
  }).catch(() => undefined);

  const [locale, history] = await Promise.all([
    getServerLocale(),
    listImportHistory(sessionUser, requestedPage),
  ]);

  return {
    locale,
    ...history,
  };
}
