# Roles and access

Source-checked on November 25, 2026. The current feature and verification status is in [acceptance evidence](ACCEPTANCE.md). See also [setup](SETUP.md), [walkthrough](WALKTHROUGH.md) and [handover](HANDOVER.md).

## Two different kinds of role

Workspace membership is **Admin, Editor or Viewer**. Page grants are **editor, commenter or viewer**. A workspace Editor is not automatically an editor of a restricted page. Matching user/group grants combine at the highest role. Workspace Viewers are capped at viewer even if granted editor or commenter.

**Owner** is the person responsible for a page, not a workspace role or superuser. A **guest** is not a member: they are invited to a page by email and can open that page and the pages inside it, nothing else. A **public link** is a bearer link to a separately published, immutable snapshot, not membership or live page access.

## Action matrix

All private actions require active membership in the same workspace. Except restore and publication management, page actions below refer to active pages. “Editor”, “Commenter” and “Viewer” columns mean the **effective page role**, after inheritance and the workspace Viewer cap. “Conditional” means ownership alone grants nothing for that action; apply the effective-role/destination rules below.

| Action | Page owner | Workspace Admin | Effective Editor | Effective Commenter | Effective Viewer | Nonmember | Public link holder |
| --- | --- | --- | --- | --- | --- | --- | --- |
| View | Conditional | Yes | Yes | Yes | Yes | No | Snapshot only |
| Edit/rename/upload/tags/restore revision | Conditional | Yes | Yes | No | No | No | No |
| Comment/reply/react/resolve/reopen | Conditional | Yes | Yes | Yes | No | No | No |
| Share private page/change page grants | Conditional | Yes | Yes | No | No | No | No |
| Publish public snapshot | Owner + effective editor | Yes | Only if also owner | No | No | No | No |
| Move/reorder | Conditional | Destination rules | Destination + tree rules | No | No | No | No |
| Archive | Conditional | Yes | Tree rules | No | No | No | No |
| Restore archived tree | Archived-root rules | Yes | Archived-root rules | No | No | No | No |
| Export Markdown | Conditional | Yes | Yes | Yes | Yes | No | No private export endpoint |
| Import Markdown/create | Destination editor required | Yes | Destination editor required | Destination editor required elsewhere | Destination editor required elsewhere; workspace Viewer cannot | No | No |
| Manage members/invitations/groups | Only if workspace Admin | Yes | Only if workspace Admin | No | No | No | No |
| Browse paginated audit log | No | Yes | No | No | No | No | No |

**Creating a workspace** depends on no page: every active member (Admin, Editor or Viewer) of any workspace can create another one and becomes the Admin of that new one only. Their role in the workspaces they are already in stays the same, and nobody from those gets access to the new one. Somebody who is only a guest cannot create one. The same request sent twice makes one workspace; a person can create 5 in an hour and 20 in all.

An effective Commenter/Viewer on one restricted page may be an editor at a different destination; page-local roles do not govern creation elsewhere. The audit log is available only to workspace Admins and is paginated; non-admin requests are denied. Resolved audit targets may show a page title or member name/email while retaining the raw target ID; cross-company labels are not revealed. Public readers can read/copy the snapshot HTML; there is no public Markdown export API. A user may manually use its Save as PDF action, which invokes OS/browser printing, not a server-generated PDF download.

### Guests

A guest has an account and a `guest` membership without a workspace role. What they can open comes only from the pages shared with them, so “Everyone in the workspace” never includes them.

- **Can, on a page shared with them and the pages inside it:** read, with comments, versions, activity, files and Markdown export. A commenter also comments. An editor also edits text, title, icon, tags and files, adds pages inside it and restores versions.
- **Never, with any page role:** see or change who has access, invite, move, reorder, duplicate, archive, restore archived pages, import, publish, change the owner or the review, open the archive, the audit log or any workspace setting, or list members, groups and invitations. `server/guest-access.ts` lists what a guest may ask for; every other address is refused.
- A page inside with its own list of people stays closed unless the guest is on that list. A page above that the guest cannot open is not mentioned at all.
- Mentions in comments reach a guest who can open the page. A guest sees names, not email addresses, and mentioning somebody tells them nothing about who is in the workspace.

**Inviting.** Whoever can edit a page and is a member may share it with members, groups and new addresses, as viewer, commenter or editor. Sharing only adds access. Adding somebody to the whole workspace is for Admins. An invitation works for 48 hours, once, only for the invited address, and only while its sender can still edit the page. A link opens only the page it names. The answer is the same whether or not the address has an account elsewhere.

**Ending.** Taking a guest off a page closes it with the next request. Removing a guest in Settings also removes all their page access here. Making a guest a member keeps the pages shared with them.

A copied link proves only that somebody has the link. If the address has no account yet, the person who opens it chooses the password, so send it to nobody but the invited person.

### Important boundaries

- Admin bypass applies to all **active** pages, including explicit empty page overrides. It does not bypass workspace membership/company isolation or allow normal reads of archived pages. Demotion/deactivation removes the exception.
- Comment messages may be edited and deleted only by their own author with comment access. Nobody else can, not even an Admin. Whoever may comment can resolve and reopen any conversation, also one of somebody who has left.
- Whoever may comment may react to a comment or reply with emojis, guests included: one per person and emoji, and only while the conversation is open. Everybody who can read the comments sees who reacted. Reactions go with a deleted comment. Only its author is told, under Notifications, without an email.
- A reply always belongs to a first comment. A reply to a reply lands on the same level.
- Any effective viewer can read comments, revisions and page activity, download that page's private attachments and export its Markdown. Page activity is separate from the stored workspace audit log, which only workspace Admins can browse.
- An accessible page's owner may change the review interval and mark reviewed even without effective editor, unless their workspace role is Viewer. Effective editors can also do this. Reassigning ownership requires effective editor; the new owner must be an active member able to view the page. Ownership grants no otherwise missing access.
- Comment mention suggestions exclude the signed-in user and are restricted to active same-workspace members who can access the page; the endpoint returns at most eight matches. Mention notifications also recheck page access.
- The app checks for due reviews on startup and schedules follow-up checks once per minute and deduplicated once per due period. The callback checks page owner access before delivery. The managed schedule remains active across web-instance restarts and resumes pending work. Email failures remain visible and can be retried.
- Markdown import chooses the title from the exported title marker, then the first H1, then the filename. The H1 remains in the imported page body.
- Publishing requires owner **or** Admin **and** effective editor. An active owner/Admin can inspect/revoke an existing publication even after archival. Public snapshots do not track later edits; revoke them explicitly. Private attachment bytes remain private.
- Duplication needs source visibility and editor at the copy's destination (beside the original). Only the visible, active subtree is copied; hidden subtrees are skipped. The copier owns the new pages; explicit restrictions are copied with the copier added as editor. This is not a complete backup.

## Overrides, inheritance and moves

1. With inheritance enabled, access walks to the nearest ancestor with explicit settings; otherwise it reaches the top of the workspace. Matching user/group grants at that target determine access, not a union of every ancestor.
2. A page at the top without its own list is open to active members as editors, subject to the workspace Viewer cap. Team spaces of earlier versions became main pages (`spaces.page_id`): a limited space is now a main page with the same people and groups, an open one follows the workspace. The `spaces` table and the `space_id` columns stay, so an earlier version can still run on the data.
3. A page with inheritance **off** and **zero grants** denies non-Admins. It does not become workspace-open. Restoring inheritance removes the page's own grants. Removing one's own edit access requires explicit self-lockout confirmation.
4. Moving requires editor on the source and destination, rejects cycles and cross-company targets, and checks the whole affected tree. Non-Admins must be able to **view every descendant**, not edit every child. Traversal includes archived descendants; because normal visibility excludes them, they can block move/archive. Admin bypasses that descendant guard.
5. The move preview compares audiences and roles. Changed access requires explicit acknowledgement with a current impact token; stale confirmation is rejected. Explicit overrides remain in place. Inheriting pages follow the new ancestry. A page moved to the top is open to the workspace unless it has its own list.
6. Archiving preserves IDs, content, history and restrictions. Restore authorization uses editor access at the **archived root**, not normal active-page access or a child's independent grant. Restore returns that archived tree; if the former parent is missing/archived, its root returns at the top of the workspace and keeps the people it had: the list it followed is copied to it. Previously separately archived descendants retain their own archive roots.

Gather public snapshots are an application capability under these matrix rules. Neander Publish deploys the entire app, and template publication registers reusable images/source metadata; neither operation copies a live workspace's data.

## Source map

- [Schema](../server/schema.ts), [permission evaluation](../server/permissions.ts), [page actions, tree guards, duplication and publication](../server/pages.ts).
- [Sharing impact](../server/sharing.ts), [reviews/ownership](../server/review.ts), [comments](../server/comments.ts), [workspace administration](../server/app.ts).
