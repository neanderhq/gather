import type { AccessSummary, Grant } from "./pagesApi";
import { grantLabel } from "./sharingModel";

const can = (role: string | null | undefined) => role === "editor" ? "can edit" : role === "commenter" ? "can comment" : role === "viewer" ? "can read" : "can’t open it";
/** In words: what the reader may do, and who gets in through the place the page is in. */
export function PermissionDetails({ summary, inherits, inside = false, label }: { summary: AccessSummary; inherits: boolean; /** It is a subpage. */ inside?: boolean; label: (grant: Grant) => string }) {
  const above = summary.inherited, source = above?.source.replace(/^Page: (.*)$/s, "“$1”").replace(/^Workspace$/, "the workspace").replace(/^(An inaccessible ancestor|Unavailable inheritance source)$/, "a page you can’t open");
  const manage = summary.canManage, everyone = <p>Everyone in the workspace can open this page.</p>;
  // Who may change it has the choice right above, so the words here only add what the choice doesn't say.
  return <>
    {inherits && above && !(manage && above.workspaceAccess && !inside) && <section aria-label="Who can open it">
      {above.workspaceAccess ? everyone : manage && above.entriesVisible ? <ul className="pw-permission-summary">{above.grants.map(grant => <li key={`${grant.principalType}:${grant.principalId}`}><span>{label(grant)}</span><span>{grantLabel(grant.role)}</span></li>)}</ul>
        : <p>{above.source === "People chosen earlier" ? "Only the people and groups chosen for it earlier can open this page." : `Everyone who can open ${source} can open this page.`} You can’t see who that is.</p>}
    </section>}
    {inherits && manage && !!above?.extra?.length && <section aria-label="People added to a page above"><p>Added to a page above, so they can open this one, too:</p>
      <ul className="pw-permission-summary">{above.extra.map(grant => <li key={`${grant.principalType}:${grant.principalId}:${grant.role}`}><span>{label(grant)}{grant.guest && " · Guest"}</span><span>{grantLabel(grant.role)}</span></li>)}</ul></section>}
    {!inherits && !manage && <p>Only chosen people and groups can open this page.</p>}
    <p>You <strong>{can(summary.workspaceRole === "admin" ? "editor" : summary.role)}</strong>{summary.workspaceRole === "admin" ? ", because admins can always open and edit everything." : "."}{!manage && " Only people who can edit may change who can open it."}</p>
  </>;
}
