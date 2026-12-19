import { getPageMetadata } from "@/lib/page-metadata";
import { loadReconciliationPage } from "./loader";
import { ReconciliationView } from "./view";

export function generateMetadata() {
  return getPageMetadata((messages) => messages.billAnalysis.title);
}

export default async function ReconciliationPage(props: Parameters<typeof loadReconciliationPage>[0]) {
  return <ReconciliationView data={await loadReconciliationPage(props)} />;
}
