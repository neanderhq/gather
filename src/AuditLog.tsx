import { useEffect, useState } from "react";
import { ScrollText } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Pager, Problem, TableFrame } from "./controls";
import { collabApi, type AuditEvent } from "./collabApi";
import { count, Person } from "./PageLists";
import { dayTime, EmptyState, errorMessage, LoadingRows } from "./shell";

const pageSize = 25;
/** What happened, in plain words. The thing it happened to follows as its own cell. */
const words: Record<string, string> = {
  "company.created": "created the workspace", "company.renamed": "renamed the workspace", "company.logo_changed": "changed the logo", "company.logo_removed": "removed the logo",
  "membership.created": "joined the workspace", "membership.changed": "changed a member", "membership.role_changed": "changed the role of a member", "membership.deactivated": "deactivated a member", "membership.reactivated": "came back to the workspace", "membership.guest_joined": "joined as a guest", "membership.guest_became_member": "made a guest a member", "membership.guest_removed": "removed a guest",
  "invitation.created": "invited somebody", "invitation.sent_again": "sent an invitation again", "invitation.role_changed": "changed the role in an invitation", "invitation.cancelled": "cancelled an invitation", "invitation.accepted": "accepted an invitation",
  "group.created": "created a group", "group.renamed": "renamed a group", "group.removed": "removed a group", "group.member_added": "added somebody to a group", "group.member_removed": "removed somebody from a group",
  "space.created": "created a space", "space.renamed": "renamed a space", "space.archived": "archived a space", "space.restored": "restored a space", "space.grants_changed": "changed who can open a space",
  "page.created": "created a page", "page.discarded": "left an empty page", "page.renamed": "renamed a page", "page.moved": "moved a page", "page.icon_changed": "changed the icon of a page", "page.duplicated": "duplicated a page", "page.archived": "archived a page", "page.restored": "restored a page",
  "page.grants_changed": "changed who can open a page", "page.invited": "invited somebody to a page", "page.invitation_sent_again": "sent an invitation to a page again", "page.invitation_changed": "changed an invitation to a page", "page.invitation_cancelled": "cancelled an invitation to a page", "page.invitation_accepted": "accepted an invitation to a page", "page.owner_changed": "changed the owner of a page", "page.review_interval_changed": "changed how often a page is reviewed",
  "page.public_snapshot_published": "made a page public", "page.public_snapshot_updated": "updated a public page", "page.public_link_replaced": "made a new public link", "page.public_snapshot_revoked": "ended a public page",
  "attachment.uploaded": "added a file to a page", "tag.renamed": "renamed a tag", "tag.removed": "removed a tag",
};
export const actionWords = (action: string) => words[action] ?? action.replaceAll(/[._]/g, " ");

export function AuditLog({ companyId }: { companyId: string }) {
  const [offset, setOffset] = useState(0), [rows, setRows] = useState<AuditEvent[] | null>(null), [total, setTotal] = useState(0), [busy, setBusy] = useState(true), [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setBusy(true); setError("");
    collabApi(companyId).auditLog(offset, pageSize).then(result => { if (active) { setRows(result.events); setTotal(result.total); } })
      .catch(failure => { if (active) setError(errorMessage(failure)); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [companyId, offset, attempt]);
  return <>
    {error && <Problem retry={() => setAttempt(value => value + 1)}>{error}</Problem>}
    <TableFrame label="Audit log"><Table aria-busy={busy}>
      <TableHeader><TableRow><TableHead data-list-count="" className="min-w-36 whitespace-nowrap tabular-nums">{rows ? count(total, "event") : "Events"}</TableHead><TableHead>What happened</TableHead><TableHead>Where</TableHead><TableHead>When</TableHead></TableRow></TableHeader>
      <TableBody>{rows?.map(event => <TableRow key={event.id}>
        <TableCell><Person id={event.actorId} name={event.actorName}/></TableCell><TableCell className="min-w-52 whitespace-normal first-letter:uppercase">{actionWords(event.action)}</TableCell>
        <TableCell className="min-w-44 whitespace-normal [overflow-wrap:anywhere]">{event.targetLabel ?? (event.action.startsWith("tag.") ? event.target : "—")}</TableCell><TableCell className="whitespace-nowrap"><time dateTime={event.timestamp}>{dayTime(event.timestamp)}</time></TableCell>
      </TableRow>)}</TableBody>
    </Table>
      {!rows && !error && <LoadingRows label="Loading the audit log"/>}
      {rows && !rows.length && <EmptyState icon={<ScrollText/>} title="Nothing recorded yet">Changes to people and pages are listed here.</EmptyState>}
    </TableFrame>
    <Pager offset={offset} size={pageSize} total={Math.min(total, 100_000)} noun="events" busy={busy} onChange={setOffset}/>
  </>;
}
