import { getPageMetadata } from "@/lib/page-metadata";
import { loadRecordsPage } from "./loader";
import { RecordsView } from "./view";

export function generateMetadata() {
  return getPageMetadata((messages) => messages.records.title);
}

export default async function RecordsPage(props: Parameters<typeof loadRecordsPage>[0]) {
  return <RecordsView data={await loadRecordsPage(props)} />;
}
