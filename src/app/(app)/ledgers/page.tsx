import { getPageMetadata } from "@/lib/page-metadata";
import { loadLedgersPage } from "./loader";
import { LedgersView } from "./view";

export function generateMetadata() {
  return getPageMetadata((messages) => messages.ledgers.title);
}

export default async function LedgersPage() {
  return <LedgersView data={await loadLedgersPage()} />;
}
