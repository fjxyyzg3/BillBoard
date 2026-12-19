import { getPageMetadata } from "@/lib/page-metadata";
import { loadImportPage } from "./loader";
import { ImportView } from "./view";

export function generateMetadata() {
  return getPageMetadata((messages) => messages.import.title);
}

export default async function ImportPage(props: Parameters<typeof loadImportPage>[0]) {
  return <ImportView data={await loadImportPage(props)} />;
}
