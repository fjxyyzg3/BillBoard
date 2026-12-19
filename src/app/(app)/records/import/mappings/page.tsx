import { getPageMetadata } from "@/lib/page-metadata";
import { loadMappingsPage } from "./loader";
import { MappingsView } from "./view";

export function generateMetadata() {
  return getPageMetadata((messages) => messages.import.manageMappings);
}

export default async function MappingsPage() {
  return <MappingsView data={await loadMappingsPage()} />;
}
