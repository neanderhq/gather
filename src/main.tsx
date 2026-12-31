import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import { createRoot } from "react-dom/client";
import "./globals.css";
import "./house/motion.css";
import "./house/loader.css";
import "./house/actions-and-data.css";
import { Hints } from "./Hints";
import App from "./App";
// Last, so the shared look wins over everything before it.
import "./house/standard.css";
createRoot(document.getElementById("root")!).render(<><App/><Hints/></>);
