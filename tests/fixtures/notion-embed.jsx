import { createRoot } from "react-dom/client";
import { NotionPageEditor } from "../../src/neander-design-pack/notion/0.1.0/NotionPageEditor";
import { NotionThemeProvider } from "../../src/neander-design-pack/notion/0.1.0/ui/theme";
import "../../src/neander-design-pack/notion/0.1.0/pack.css";

let requests = 0;
createRoot(document.getElementById("root")).render(<NotionThemeProvider theme="light">
  <NotionPageEditor page={{ id: "embed-fixture", title: "Embed fixture", blocks: [] }}
    onUpdatePage={async () => true}
    resources={{ pages: [], actions: { async onResolveEmbed() {
      if (++requests === 1) return null;
      return { title: "Approved fixture", src: location.origin + "/tests/fixtures/approved-embed", sandbox: "" };
    } } }} />
</NotionThemeProvider>);
