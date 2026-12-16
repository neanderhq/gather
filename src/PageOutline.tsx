import type { PageHeading } from "./pageToolsModel.ts";

export function PageOutline({ headings, onJump }: { headings: PageHeading[]; onJump: (id: string) => void }) {
  if (!headings.length) return null;
  const base = Math.min(...headings.map(h => h.level));
  return <nav className="pw-page-tools" aria-label="Table of contents"><details><summary>On this page</summary>
    <ul>{headings.map(heading => <li key={heading.id} style={{ paddingInlineStart: `${(heading.level - base) * 12}px` }}><button type="button" className="wiki-text-link" onClick={() => onJump(heading.id)}>{heading.text}</button></li>)}</ul></details>
  </nav>;
}
