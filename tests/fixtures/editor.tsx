import { useState } from "react";
import { createRoot } from "react-dom/client";
import { PageView, type PageEvents } from "../../src/PageView";
import { pagesApi } from "../../src/pagesApi";
import { collabApi } from "../../src/collabApi";
import "../../src/globals.css";
import "../../src/house/motion.css";
import "../../src/house/actions-and-data.css";
import "../../src/pages.css";
import "../../src/house/standard.css";

const params = new URLSearchParams(location.search);
const companyId = params.get("company")!, pageId = params.get("page")!, userId = params.get("user")!;
const api = pagesApi(companyId), collab = collabApi(companyId);
const events: PageEvents = { onOpen() {}, onShare() {}, onAction() {}, onUnsaved() {}, onTitle() {}, onIcon() {}, onCrumbs() {}, onChanged() {} };
function Fixture() {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return <div data-app-shell=""><div data-app-main=""><header data-ui="shell-header"><div ref={setSlot} data-page-actions=""/></header><main data-app-content=""><PageView api={api} collab={collab} members={[]} userId={userId} isAdmin={params.get("admin") === "1"} pageId={pageId} slot={slot} events={events}/></main></div></div>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);
