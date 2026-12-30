import { FileText } from "lucide-react";
import { iconShapes } from "../server/icon-shapes.ts";
import { readIcon } from "../server/page-icon.ts";

/** The sign in front of a page's name: its emoji, its icon, or the document sign. The name beside it says what it is, so it is not read aloud. */
export function PageIcon({ icon }: { icon?: string | null }) {
  const own = readIcon(icon);
  if (!own) return <FileText data-page-icon="" aria-hidden="true"/>;
  if ("emoji" in own) return <span data-page-icon="emoji" aria-hidden="true">{own.emoji}</span>;
  return <svg data-page-icon="" data-icon-color={own.color} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconShapes[own.name] }}/>;
}
