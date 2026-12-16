import { requireAppSession } from "@/lib/auth/session";
import { getHouseholdEncryptionStatus } from "@/lib/encryption/request";
import { getPageMetadata } from "@/lib/page-metadata";
import { loadImportHistoryPage } from "./loader";
import { ImportHistoryView } from "./view";

export function generateMetadata() {
  return getPageMetadata((messages) => messages.import.history.title);
}

export default async function ImportHistoryPage(
  props: Parameters<typeof loadImportHistoryPage>[0],
) {
  const session = await requireAppSession();
  const status = await getHouseholdEncryptionStatus(session);
  if (status.mode !== "UNENCRYPTED") return null;
  return <ImportHistoryView data={await loadImportHistoryPage(props)} />;
}
