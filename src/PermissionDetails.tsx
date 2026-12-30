import type { AccessSummary, Grant } from "./pagesApi";

const can = (role: string | null | undefined) => role === "editor" ? "can edit" : role === "commenter" ? "can comment" : role === "viewer" ? "can read" : "can’t open it";
/** In words: what the reader may do, and who gets in through the place the page is in. */
export function PermissionDetails({ summary, inherits, label }: { summary: AccessSummary; inherits: boolean; label: (grant: Grant) => string }) {
  const above = summary.inherited, source = above?.source.replace(/^Page: (.*)$/s, "“$1”").replace(/^Workspace$/, "the workspace").replace(/^(An inaccessible ancestor|Unavailable inheritance source)$/, "a page you can’t open");
  return <>
    <p>You <strong>{can(summary.workspaceRole === "admin" ? "editor" : summary.role)}</strong>{summary.workspaceRole === "admin" ? ", because admins can always open and edit everything." : "."}{!summary.canManage && " Only people who can edit may change who can open it."}</p>
    {inherits && <section aria-label="Who can open it">
      <p>{above?.workspaceAccess ? "Everyone in the workspace can open this page." : above?.source === "People chosen earlier" ? "Only the people and groups chosen for it earlier can open this page." : `Everyone who can open ${source} can open this page.`}</p>
      {!above?.workspaceAccess && (summary.canManage && above?.entriesVisible ? <ul className="pw-permission-summary">{above.grants.map(grant => <li key={`${grant.principalType}:${grant.principalId}`}><span>{label(grant)}</span><span>{can(grant.role)}</span></li>)}</ul> : <p>You can’t see who that is.</p>)}
    </section>}
    {!inherits && <p>Only the people and groups chosen here can open this page{summary.canManage ? ", wherever it is" : ""}.</p>}
  </>;
}
