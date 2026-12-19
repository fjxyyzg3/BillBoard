import { getPageMetadata } from "@/lib/page-metadata";
import { loadAddPage } from "./loader";
import { AddView } from "./view";

export function generateMetadata() {
  return getPageMetadata((messages) => messages.add.title);
}

export default async function AddPage(props: Parameters<typeof loadAddPage>[0]) {
  return <AddView data={await loadAddPage(props)} />;
}
