import { getPageMetadata } from "@/lib/page-metadata";
import { loadImportHistoryPage } from "./loader";
import { ImportHistoryView } from "./view";

export function generateMetadata() {
  return getPageMetadata((messages) => messages.import.history.title);
}

export default async function ImportHistoryPage(
  props: Parameters<typeof loadImportHistoryPage>[0],
) {
  return <ImportHistoryView data={await loadImportHistoryPage(props)} />;
}
