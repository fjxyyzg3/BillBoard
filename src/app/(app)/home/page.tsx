import { getPageMetadata } from "@/lib/page-metadata";
import { loadHomePage } from "./loader";
import { HomeView } from "./view";

export function generateMetadata() {
  return getPageMetadata((messages) => messages.home.title);
}

export default async function HomePage(props: Parameters<typeof loadHomePage>[0]) {
  return <HomeView data={await loadHomePage(props)} />;
}
