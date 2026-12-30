import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Bell, CircleUserRound, History, KeyRound, Mail, Monitor, Moon, Network, PanelsTopLeft, Plus, Settings2, Sun, SunMoon, Tags, UserPlus, Users, UsersRound, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { api, pictureText, pictureUrl, type Identity, type Member, type Workspace, type WorkspaceRole } from "./api";
import { AuditLog } from "./AuditLog";
import { collabApi } from "./collabApi";
import { ConfirmDialog, ListSearch, matches, MoreMenu, NameDialog, Pager, Problem, Status, TableFrame, type Tone } from "./controls";
import type { ManagedEmailStatus } from "./email-status";
import { ChoiceCards } from "./house/choice-cards";
import { GroupAvatar } from "./house/group-avatar";
import { InitialsAvatar } from "./house/initials-avatar";
import { InlineText } from "./house/inline-text";
import { ListWindow } from "./house/list-window";
import { PageEnter, PanelEnter, PendingLabel } from "./house/motion";
import { MultiSelect } from "./house/multi-select";
import { PageHeading } from "./house/app-shell";
import { PictureSetting } from "./house/picture-setting";
import { SecretInput } from "./house/secret-input";
import { SettingRow, SettingRows } from "./house/setting-row";
import { themeKey } from "./house/theme";
import { Link, useNav } from "./nav";
import { count, Person } from "./PageLists";
import type { SharingTarget, TreePage } from "./pagesApi";
import { copyText, day, EmptyState, errorMessage, LoadingRows, roleLabel, SegmentTabs, tapSmall, tapY } from "./shell";
import { toast } from "./toast";

const personal = [["profile", "Profile"], ["password", "Password"], ["notifications", "Notifications"], ["appearance", "Appearance"]] as const;
const company = [["general", "General"], ["members", "Members"], ["groups", "Groups"], ["spaces", "Spaces"], ["tags", "Tags"], ["audit-log", "Audit log"]] as const;
type Section = (typeof personal)[number][0] | (typeof company)[number][0];
const icons: Record<Section, LucideIcon> = { profile: CircleUserRound, password: KeyRound, notifications: Bell, appearance: SunMoon, general: Settings2, members: Users, groups: Network, spaces: PanelsTopLeft, tags: Tags, "audit-log": History };
// Everyone may look up who is here; the rest of the workspace belongs to administrators.
const openToAll = new Set<Section>(["members", "groups", "spaces"]);
const allowed = (admin: boolean) => [...personal, ...company.filter(([key]) => admin || openToAll.has(key))];
function sectionOf(address: string, admin: boolean): Section {
  const [path, query] = address.split("?"), asked = path.split("/")[2] || new URLSearchParams(query).get("section") || "profile";
  return allowed(admin).find(([key]) => key === asked)?.[0] ?? "profile";
}
export const settingsTitle = (address: string, admin: boolean) => `${allowed(admin).find(([key]) => key === sectionOf(address, admin))![1]} settings`;

const countHead = "min-w-36 whitespace-nowrap tabular-nums";
const nameButton = `font-medium text-left ${tapSmall}`;
const roles = (["admin", "editor", "viewer"] as const).map(value => ({ value, label: roleLabel(value) }));
type Props = { address: string; identity: Identity; companyId: string; workspace: Workspace | null; pages: TreePage[]; refresh: () => Promise<boolean>; reload: () => Promise<void>; onShare: (target: SharingTarget) => void };
type Part = Props & { base: string; admin: boolean; workspace: Workspace; /** Runs one change, loads the lists again and says how it went. */ change: (path: string, method: string, body?: unknown, done?: string) => Promise<void>; quick: (path: string, method: string, body?: unknown, done?: string) => void };

export function Settings(props: Props) {
  const { address, identity, companyId, workspace, refresh, reload } = props, admin = identity.companies.find(item => item.companyId === companyId)?.role === "admin", section = sectionOf(address, admin), title = allowed(admin).find(([key]) => key === section)![1];
  const base = `/api/companies/${companyId}`;
  async function change(path: string, method: string, body?: unknown, done?: string) {
    try { await api(base + path, method, body ?? {}); if (done) toast(done); } finally { if (await refresh()) await reload(); }
  }
  const quick = (path: string, method: string, body?: unknown, done?: string) => void change(path, method, body, done).catch(failure => toast(errorMessage(failure), { problem: true }));
  const group = (caption: string, items: readonly (readonly [Section, string])[]) => <div role="group" aria-label={caption} className="flex gap-1 md:mb-4 md:flex-col md:gap-0.5">
    <p className="hidden px-3 py-1 text-xs font-medium text-muted-foreground md:block">{caption}</p>
    {items.map(([key, label]) => { const Icon = icons[key]; return <Button key={key} variant="ghost" asChild className={`h-9 justify-start gap-2.5 px-3 font-medium text-muted-foreground aria-[current=page]:bg-(--nav-active) aria-[current=page]:text-foreground ${tapY}`}><Link to={`/settings/${key}`} aria-current={key === section ? "page" : undefined}><Icon aria-hidden="true" className="size-4"/>{label}</Link></Button>; })}
  </div>;
  const nav = useRef<HTMLElement>(null);
  // On a phone the sections are one row, and the open one may stand outside it.
  useEffect(() => {
    const show = () => { const row = nav.current, open = row?.querySelector<HTMLElement>('[aria-current="page"]'); if (row && open && row.scrollWidth > row.clientWidth) row.scrollLeft += open.getBoundingClientRect().left - row.getBoundingClientRect().left - (row.clientWidth - open.offsetWidth) / 2; };
    show(); void document.fonts?.ready.then(show);
  }, [section]);
  const part = workspace && { ...props, base, admin, workspace, change, quick };
  return <div className="flex flex-col gap-6">
    <PageHeading title="Settings"/>
    <div className="flex flex-col gap-6 md:flex-row md:gap-8">
      <nav ref={nav} aria-label="Settings" data-stick="" className="flex w-full shrink-0 gap-1 max-md:overflow-x-auto! md:w-[206px] md:flex-col">{group("You", personal)}{group("Workspace", allowed(admin).slice(personal.length))}</nav>
      <section aria-labelledby="section-heading" className="flex min-w-0 flex-1 flex-col gap-3"><PageEnter page={section}><div className="flex flex-col gap-3">
        <h2 id="section-heading" className="text-lg font-semibold tracking-normal">{title}</h2>
        {section === "profile" ? <Profile {...props}/> : section === "password" ? <Password/> : section === "notifications" ? <Notifications {...props}/> : section === "appearance" ? <Appearance/>
          : section === "audit-log" ? <AuditLog companyId={companyId}/>
          : !part ? <div data-panel=""><LoadingRows label={`Loading ${title.toLowerCase()}`}/></div>
          : section === "general" ? <General {...part}/> : section === "members" ? <Members {...part}/> : section === "groups" ? <Groups {...part}/> : section === "spaces" ? <Spaces {...part}/> : <TagList {...part}/>}
      </div></PageEnter></section>
    </div>
  </div>;
}
const SavedAtOnce = () => <p className="text-sm text-muted-foreground">Changes are saved as you make them.</p>;

function Profile({ identity, companyId, refresh, reload }: Props) {
  const { user } = identity, role = identity.companies.find(item => item.companyId === companyId)?.role ?? "viewer";
  const done = async () => { await refresh(); await reload(); };
  return <><SavedAtOnce/><SettingRows>
    <PictureSetting id="picture" label="Picture" photo help="Shown beside your name to everyone in the workspace." picture={pictureUrl(companyId, { userId: user.id, picture: user.picture })} empty={<InitialsAvatar id={user.id} name={user.name}/>}
      onSave={async picture => { await api("/api/me/picture", "PUT", { picture: await pictureText(picture) }); await done(); }}/>
    <InlineText id="name" label="Name" value={user.name} maxLength={80} autoComplete="name" onSave={async name => { await api("/api/me", "PATCH", { name }); await done(); }}/>
    <SettingRow id="email" label="Email" help="You sign in with this address, so it can’t be changed here."><span>{user.email}</span></SettingRow>
    <SettingRow id="role" label="Role" help={role === "admin" ? "You manage this workspace." : "An admin manages your role."}><span>{roleLabel(role)}</span></SettingRow>
  </SettingRows></>;
}

function Password() {
  const [busy, setBusy] = useState(false), [error, setError] = useState<{ field: string; text: string } | null>(null), [round, setRound] = useState(0);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { current, next, again } = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    if (!current) return setError({ field: "current", text: "Enter your current password." });
    if (next.length < 12) return setError({ field: "next", text: "Use at least 12 characters." });
    if (next !== again) return setError({ field: "again", text: "The two new passwords are not the same." });
    setBusy(true); setError(null);
    try { await api("/api/me/password", "POST", { currentPassword: current, newPassword: next }); toast("Your password is changed. Other devices are signed out."); setRound(value => value + 1); }
    catch (failure) { setError({ field: "current", text: errorMessage(failure) }); }
    finally { setBusy(false); }
  }
  const field = (id: string, label: string, autoComplete: string, help?: string) => <SettingRow id={id} label={label} help={help} control="field" error={error?.field === id ? error.text : undefined}>
    <SecretInput id={id} name={id} autoComplete={autoComplete} maxLength={128} disabled={busy} aria-invalid={error?.field === id || undefined} aria-describedby={error?.field === id ? `${id}-error` : help ? `${id}-help` : undefined}/></SettingRow>;
  return <SettingRows key={round} onSubmit={submit} foot={<Button type="submit" disabled={busy} aria-busy={busy}><PendingLabel busy={busy} label="Change password" pending="Saving…"/></Button>}>
    {field("current", "Current password", "current-password")}{field("next", "New password", "new-password", "At least 12 characters.")}{field("again", "New password again", "new-password")}
  </SettingRows>;
}

function Notifications({ identity, refresh }: Props) {
  const [own, setOwn] = useState(identity.preferences);
  async function save(change: Partial<Identity["preferences"]>) {
    const before = own;
    setOwn({ ...own, ...change });
    try { await api("/api/me", "PATCH", change); await refresh(); toast("Saved"); }
    catch (failure) { setOwn(before); toast(errorMessage(failure), { problem: true }); }
  }
  const row = (key: keyof Identity["preferences"], label: string, help: string) => <SettingRow id={key} label={label} help={help} control="switch"><Switch id={key} checked={own[key]} aria-describedby={`${key}-help`} className={tapSmall} onCheckedChange={value => void save({ [key]: value })}/></SettingRow>;
  return <><SavedAtOnce/><SettingRows>
    {row("mentionEmail", "Email me about mentions", "When somebody writes @ and your name in a comment.")}
    {row("reviewEmail", "Email me about reviews", "When a page you own is due for review.")}
  </SettingRows><p className="text-sm text-muted-foreground">Everything also appears under Notifications.</p></>;
}

function Appearance() {
  const saved = () => { try { return localStorage.getItem(themeKey) ?? "system"; } catch { return "system"; } };
  const [theme, setTheme] = useState(saved);
  // The menu beside the person's name changes the same choice.
  useEffect(() => { const watch = new MutationObserver(() => setTheme(saved())); watch.observe(document.documentElement, { attributeFilter: ["class"] }); return () => watch.disconnect(); }, []);
  function choose(value: string) {
    try { if (value === "system") localStorage.removeItem(themeKey); else localStorage.setItem(themeKey, value); } catch { /* Keep it for this visit. */ }
    setTheme(value);
    document.documentElement.classList.toggle("dark", value === "dark" || (value === "system" && matchMedia("(prefers-color-scheme: dark)").matches));
  }
  return <><SavedAtOnce/><SettingRows><SettingRow id="theme" label="Theme" help="For this device only." control="wide"><ChoiceCards legend="Theme" value={theme} onChange={choose} options={[
    { value: "system", label: "Same as device", note: "Follows your computer or phone", icon: Monitor }, { value: "light", label: "Light", icon: Sun }, { value: "dark", label: "Dark", icon: Moon },
  ]}/></SettingRow></SettingRows></>;
}

function General({ identity, companyId, base, refresh, reload }: Part) {
  const own = identity.companies.find(item => item.companyId === companyId)!;
  return <><SavedAtOnce/><SettingRows>
    <InlineText id="company-name" label="Company name" value={own.name} maxLength={80} autoComplete="organization" onSave={async name => { await api(base, "PATCH", { name }); await refresh(); await reload(); }}/>
    <PictureSetting id="logo" label="Logo" help="Shown wherever your company is named, also in emails." picture={own.logo} empty={<span>{(own.name.trim()[0] ?? "").toUpperCase()}</span>}
      onSave={async picture => { await api(`${base}/logo`, "PUT", { picture: await pictureText(picture) }); await refresh(); await reload(); }}/>
  </SettingRows></>;
}

const PersonCell = ({ id, name, email, you }: { id?: string; name: string; email?: string; you?: boolean }) => <div className="flex min-w-52 items-center gap-3"><InitialsAvatar id={id} name={name} size="small"/><div className="min-w-0 whitespace-normal [overflow-wrap:anywhere]"><div className="font-medium">{name}{you && <span className="font-normal text-muted-foreground"> (you)</span>}</div>{email && <div className="text-muted-foreground">{email}</div>}</div></div>;
/** A list tab, its search and its page in one place. The tab is in the address. */
function useList(address: string, names: readonly string[]) {
  const nav = useNav(), asked = new URLSearchParams(address.split("?")[1] ?? "").get("tab") ?? "", tab = names.includes(asked) ? asked : names[0], [query, setText] = useState(""), [offset, setOffset] = useState(0);
  return { tab, query, offset, setOffset, setQuery: (value: string) => { setText(value); setOffset(0); }, setTab: (value: string) => { setText(""); setOffset(0); nav.go(`${address.split("?")[0]}${value === names[0] ? "" : `?tab=${value}`}`, { replace: true }); } };
}
const Actions = () => <TableHead className="text-right"><span className="sr-only">Actions</span></TableHead>;
const nothing = (query: string, clear: () => void, icon: ReactNode, title: string, text: string, action?: ReactNode) => query
  ? <EmptyState filtered icon={icon} title="Nothing found" action={<Button variant="outline" onClick={clear}>Clear filters</Button>}>Try other words.</EmptyState>
  : <EmptyState icon={icon} title={title} action={action}>{text}</EmptyState>;

const delivery: Partial<Record<ManagedEmailStatus, [Tone, string]>> = { rejected: ["critical", "Address refused the email"], expired: ["warning", "Email not sent"], uncertain: ["warning", "Email not confirmed"] };
function Members({ address, identity, workspace, admin, base, change, quick }: Part) {
  const active = workspace.members.filter(member => member.status === "active"), former = workspace.members.filter(member => member.status !== "active"), pending = workspace.invitations.filter(invite => !invite.usedAt);
  const list = useList(address, admin ? ["members", "invited", "deactivated"] : ["members"]), { tab, query, offset } = list;
  const [chosen, setChosen] = useState<string[]>([]), nav = useNav(), asked = admin && new URLSearchParams(address.split("?")[1] ?? "").has("invite"), [invite, setInvite] = useState<{ email: string; role: WorkspaceRole } | null>(() => asked ? { email: "", role: "editor" } : null), [leaving, setLeaving] = useState<Member | null>(null), [stepDown, setStepDown] = useState<WorkspaceRole | null>(null);
  const admins = active.filter(member => member.role === "admin").length, late = (item: (typeof pending)[number]) => new Date(item.expiresAt) <= new Date(), inRole = (role: string) => !chosen.length || chosen.includes(role);
  const people = (tab === "deactivated" ? former : active).filter(member => matches(query, member.name, member.email) && inRole(member.role)), invited = pending.filter(item => matches(query, item.email) && inRole(item.role));
  const clear = () => { list.setQuery(""); setChosen([]); }, filtered = query || chosen.join();
  const setRole = (member: Member, role: WorkspaceRole) => member.userId === identity.user.id && role !== "admin" ? setStepDown(role) : quick(`/members/${member.userId}`, "PATCH", { role }, `${member.name} is now ${role === "viewer" ? "a viewer" : `an ${role}`}.`);
  async function copy(id: string, email: string) { try { await copyText((await api<{ url: string }>(`${base}/invitations/${id}/link`, "POST", {})).url); toast(`Invitation link for ${email} copied.`); } catch (failure) { toast(errorMessage(failure), { problem: true }); } }
  const roleSelect = (label: string, value: WorkspaceRole, onChange: (role: WorkspaceRole) => void, last = false) => <Select value={value} onValueChange={role => onChange(role as WorkspaceRole)}><SelectTrigger size="sm" aria-label={label} className="w-28"><SelectValue/></SelectTrigger><SelectContent>{roles.map(role => <SelectItem key={role.value} value={role.value} disabled={last && role.value !== "admin"}>{role.label}</SelectItem>)}</SelectContent></Select>;
  const tools = <div data-list-tools=""><MultiSelect className="md:w-40" label="Role" all="All roles" many="roles" options={roles} value={chosen} onChange={value => { setChosen(value); list.setOffset(0); }}/><ListSearch label="Search people" placeholder="Search by name or email" value={query} onChange={list.setQuery}/>{admin && <Button onClick={() => setInvite({ email: "", role: "editor" })}><UserPlus aria-hidden="true"/>Invite people</Button>}</div>;
  const table = tab === "invited" ? <><TableFrame label="Invited people"><Table>
      <TableHeader><TableRow><TableHead data-list-count="" className={countHead}>{count(invited.length, "invitation")}</TableHead><TableHead>Role</TableHead><TableHead>Status</TableHead><TableHead>Valid until</TableHead><Actions/></TableRow></TableHeader>
      <TableBody>{invited.slice(offset, offset + 25).map(item => { const [tone, text] = late(item) ? ["warning", "Expired"] as const : item.emailStatus && delivery[item.emailStatus] || ["info", "Invited"] as const; return <TableRow key={item.id}>
        <TableCell><PersonCell name={item.email}/></TableCell><TableCell>{roleSelect(`Role for ${item.email}`, item.role, role => quick(`/invitations/${item.id}`, "PATCH", { role }, `${item.email} will join as ${role === "viewer" ? "a viewer" : `an ${role}`}.`))}</TableCell>
        <TableCell><Status tone={tone}>{text}</Status></TableCell><TableCell className="whitespace-nowrap">{day(item.expiresAt)}</TableCell>
        <TableCell data-compact-actions="" className="text-right"><MoreMenu name={item.email} items={[!late(item) && { label: "Copy invitation link", run: () => void copy(item.id, item.email) }, { label: "Send again", run: () => quick(`/invitations/${item.id}/resend`, "POST", {}, `The invitation to ${item.email} was sent again.`) }, { label: "Cancel invitation", destructive: true, run: () => quick(`/invitations/${item.id}`, "DELETE", {}, `The invitation to ${item.email} is cancelled.`) }]}/></TableCell>
      </TableRow>; })}</TableBody></Table>
      {!invited.length && nothing(filtered, clear, <Mail/>, "No open invitations", "People you invite wait here until they join.")}
    </TableFrame><Pager offset={offset} size={25} total={invited.length} noun="invitations" onChange={list.setOffset}/></>
    : <><TableFrame label={tab === "deactivated" ? "Deactivated people" : "Members"}><Table>
      <TableHeader><TableRow><TableHead data-list-count="" className={countHead}>{count(people.length, "person", "people")}</TableHead><TableHead>Role</TableHead><TableHead>Joined</TableHead>{admin && <Actions/>}</TableRow></TableHeader>
      <TableBody>{people.slice(offset, offset + 25).map(member => { const last = member.role === "admin" && member.status === "active" && admins === 1; return <TableRow key={member.userId}>
        <TableCell><PersonCell id={member.userId} name={member.name} email={member.email} you={member.userId === identity.user.id}/></TableCell>
        <TableCell>{admin && member.status === "active" ? roleSelect(`Role for ${member.name}`, member.role, role => setRole(member, role), last) : roleLabel(member.role)}</TableCell><TableCell className="whitespace-nowrap">{day(member.joinedAt)}</TableCell>
        {admin && <TableCell data-compact-actions="" className="text-right">{member.status === "active" ? <MoreMenu name={member.name} items={[{ label: "Deactivate", destructive: true, disabled: last, run: () => setLeaving(member) }]}/>
          : pending.some(item => item.email === member.email) ? <Status tone="info">Invited again</Status> : <Button variant="outline" size="sm" aria-label={`Invite ${member.name} again`} onClick={() => setInvite({ email: member.email, role: member.role })}>Invite again</Button>}</TableCell>}
      </TableRow>; })}</TableBody></Table>
      {!people.length && nothing(filtered, clear, <Users/>, tab === "deactivated" ? "Nobody is deactivated" : "No members", "People who leave are listed here. What they wrote keeps their name.")}
    </TableFrame><Pager offset={offset} size={25} total={people.length} noun="people" onChange={list.setOffset}/></>;
  return <>
    {admin ? <Tabs value={tab} onValueChange={value => { setChosen([]); list.setTab(value); }} className="min-w-0 gap-3"><div className="overflow-x-auto py-1"><SegmentTabs label="People" items={[["members", "Members", active.length], ["invited", "Invited", pending.length], ["deactivated", "Deactivated", former.length]]}/></div>
      <TabsContent value={tab}><PanelEnter order={["members", "invited", "deactivated"].indexOf(tab)}><div className="flex flex-col gap-3">{tools}{table}</div></PanelEnter></TabsContent></Tabs> : <>{tools}{table}</>}
    {invite && <InviteDialog initial={invite} close={() => { setInvite(null); if (asked) nav.go("/settings/members", { replace: true }); }} run={async value => { await change("/invitations", "POST", value, `${value.email} is invited.`); list.setTab("invited"); }}/>}
    {leaving && <ConfirmDialog destructive title={`Deactivate ${leaving.name}?`} action="Deactivate" close={() => setLeaving(null)} run={() => change(`/members/${leaving.userId}`, "PATCH", { status: "deactivated" }, `${leaving.name} is deactivated.`)}>They can’t open this workspace any more. Other workspaces they are in stay as they are. What they wrote stays, with their name. You can invite them again later.</ConfirmDialog>}
    {stepDown && <ConfirmDialog title="Give up your admin role?" action={`Become ${stepDown === "viewer" ? "a viewer" : "an editor"}`} close={() => setStepDown(null)} run={() => change(`/members/${identity.user.id}`, "PATCH", { role: stepDown }, "Your role is changed.")}>You can’t undo this yourself. Another admin has to make you an admin again.</ConfirmDialog>}
  </>;
}
function InviteDialog({ initial, close, run }: { initial: { email: string; role: WorkspaceRole }; close: () => void; run: (value: { email: string; role: WorkspaceRole }) => Promise<unknown> }) {
  const [email, setEmail] = useState(initial.email), [role, setRole] = useState(initial.role), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError("Enter a full email address, such as nora@company.com.");
    setBusy(true); setError("");
    try { await run({ email: email.trim(), role }); close(); } catch (failure) { setError(errorMessage(failure)); setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}><DialogContent data-motion="dialog">
    <DialogHeader><DialogTitle>Invite people</DialogTitle><DialogDescription>They get an email with a link that works for two days, only for this address.</DialogDescription></DialogHeader>
    <form className="grid gap-4" noValidate onSubmit={submit}>
      <div className="grid gap-2"><Label htmlFor="invite-email">Work email</Label><Input id="invite-email" type="email" autoComplete="off" autoFocus maxLength={254} value={email} disabled={busy} aria-invalid={!!error || undefined} onChange={event => setEmail(event.target.value)}/></div>
      <div className="grid gap-2"><Label htmlFor="invite-role">Role</Label><Select value={role} onValueChange={value => setRole(value as WorkspaceRole)} disabled={busy}><SelectTrigger id="invite-role" className="w-full"><SelectValue/></SelectTrigger><SelectContent>{roles.map(item => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent></Select>
        <p className="text-sm text-muted-foreground">{role === "admin" ? "Manages people, spaces and settings, and can open every page." : role === "editor" ? "Writes pages and comments." : "Reads pages."}</p></div>
      {error && <Problem>{error}</Problem>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button type="submit" disabled={busy} aria-busy={busy}><PendingLabel busy={busy} label="Send invitation" pending="Sending…"/></Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}

function Groups({ address, workspace, admin, change }: Part) {
  const list = useList(address, ["all"]), { query, offset } = list, [openId, setOpenId] = useState<string | null>(null), [dialog, setDialog] = useState<{ kind: "new" } | { kind: "rename" | "remove"; id: string; name: string } | null>(null), [saving, setSaving] = useState<string | null>(null);
  const active = useMemo(() => workspace.members.filter(member => member.status === "active"), [workspace]), inGroup = (id: string | null, userId: string) => workspace.groupMembers.some(entry => entry.groupId === id && entry.userId === userId);
  const shown = workspace.groups.filter(group => matches(query, group.name)), opened = workspace.groups.find(group => group.id === openId), rows = (admin ? active : active.filter(member => inGroup(openId, member.userId))).map(member => ({ id: member.userId, ...member }));
  async function toggle(member: Member, on: boolean) {
    setSaving(member.userId);
    try { await change(`/groups/${openId}/members/${member.userId}`, on ? "POST" : "DELETE"); } catch (failure) { toast(errorMessage(failure), { problem: true }); } finally { setSaving(null); }
  }
  const create = admin && <Button onClick={() => setDialog({ kind: "new" })}><Plus aria-hidden="true"/>New group</Button>;
  return <>
    <div data-list-tools=""><ListSearch label="Search groups" placeholder="Search groups" value={query} onChange={list.setQuery}/>{create}</div>
    <TableFrame label="Groups"><Table>
      <TableHeader><TableRow><TableHead data-list-count="" className={countHead}>{count(shown.length, "group")}</TableHead><TableHead>Members</TableHead>{admin && <Actions/>}</TableRow></TableHeader>
      <TableBody>{shown.slice(offset, offset + 25).map(group => <TableRow key={group.id}>
        <TableCell><span className="flex items-center gap-3"><GroupAvatar id={group.id} name={group.name} icon={UsersRound} size="small"/><button type="button" className={nameButton} onClick={() => setOpenId(group.id)}>{group.name}</button></span></TableCell>
        <TableCell>{active.filter(member => inGroup(group.id, member.userId)).length}</TableCell>
        {admin && <TableCell data-compact-actions="" className="text-right"><MoreMenu name={group.name} items={[{ label: "Choose members", run: () => setOpenId(group.id) }, { label: "Rename", run: () => setDialog({ kind: "rename", ...group }) }, { label: "Remove group", destructive: true, run: () => setDialog({ kind: "remove", ...group }) }]}/></TableCell>}
      </TableRow>)}</TableBody></Table>
      {!shown.length && nothing(query, () => list.setQuery(""), <UsersRound/>, "No groups yet", "Put people who work together in a group, then share pages with all of them at once.")}
    </TableFrame>
    <Pager offset={offset} size={25} total={shown.length} noun="groups" onChange={list.setOffset}/>
    <ListWindow open={!!opened} onOpenChange={open => { if (!open) setOpenId(null); }} title={opened?.name ?? "Group"} noun="people" items={rows} text={member => `${member.name} ${member.email}`} row={member => admin
      ? <label className="flex min-h-11 items-center gap-3"><Checkbox checked={inGroup(openId, member.userId)} disabled={saving !== null} aria-label={`${member.name} in ${opened?.name}`} onCheckedChange={value => void toggle(member, value === true)}/><PersonCell {...member}/></label>
      : <PersonCell {...member}/>}/>
    {dialog?.kind === "new" && <NameDialog title="New group" placeholder="Operations" action="Create group" close={() => setDialog(null)} run={name => change("/groups", "POST", { name }, "The group is ready. Add people by choosing its name.")}/>}
    {dialog?.kind === "rename" && <NameDialog title="Rename group" initial={dialog.name} close={() => setDialog(null)} run={name => change(`/groups/${dialog.id}`, "PATCH", { name }, "The group has its new name.")}/>}
    {dialog?.kind === "remove" && <ConfirmDialog destructive title={`Remove “${dialog.name}”?`} action="Remove group" close={() => setDialog(null)} run={() => change(`/groups/${dialog.id}`, "DELETE", {}, `“${dialog.name}” is removed.`)}>Its people stay in the workspace. They can’t open pages and spaces that were shared only with this group any more.</ConfirmDialog>}
  </>;
}

function Spaces({ address, workspace, admin, pages, change, quick, onShare }: Part) {
  const list = useList(address, ["active", "archived"]), { tab, query, offset } = list, [dialog, setDialog] = useState<{ kind: "new" } | { kind: "rename"; id: string; name: string } | null>(null);
  const shown = workspace.spaces.filter(space => (tab === "archived") === !!space.archivedAt && matches(query, space.name));
  return <>
    <div data-list-tools=""><Select value={tab} onValueChange={list.setTab}><SelectTrigger aria-label="Show" className="md:w-40"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="active">In use</SelectItem><SelectItem value="archived">Archived</SelectItem></SelectContent></Select>
      <ListSearch label="Search spaces" placeholder="Search spaces" value={query} onChange={list.setQuery}/>{admin && <Button onClick={() => setDialog({ kind: "new" })}><Plus aria-hidden="true"/>New space</Button>}</div>
    <TableFrame label="Spaces"><Table>
      <TableHeader><TableRow><TableHead data-list-count="" className={countHead}>{count(shown.length, "space")}</TableHead><TableHead>Who can open it</TableHead><TableHead>Pages</TableHead><TableHead>Created by</TableHead><Actions/></TableRow></TableHeader>
      <TableBody>{shown.slice(offset, offset + 25).map(space => { const author = workspace.members.find(member => member.userId === space.createdBy); return <TableRow key={space.id}>
        <TableCell><span className="flex items-center gap-3"><GroupAvatar id={space.id} name={space.name} icon={PanelsTopLeft} size="small"/><span className="font-medium">{space.name}</span></span></TableCell>
        <TableCell>{space.restricted ? "Only some people" : "Everyone here"}</TableCell><TableCell>{pages.filter(page => page.spaceId === space.id).length}</TableCell><TableCell>{author ? <Person id={author.userId} name={author.name}/> : "—"}</TableCell>
        <TableCell data-compact-actions="" className="text-right"><MoreMenu name={space.name} items={space.archivedAt ? [admin && { label: "Restore", run: () => quick(`/spaces/${space.id}/restore`, "POST", {}, `“${space.name}” is back in the side panel.`) }] : [{ label: "Who can open it", run: () => onShare({ kind: "space", id: space.id, name: space.name }) }, admin && { label: "Rename", run: () => setDialog({ kind: "rename", id: space.id, name: space.name }) }, admin && { label: "Archive", run: () => quick(`/spaces/${space.id}/archive`, "POST", {}, `“${space.name}” is archived.`) }]}/></TableCell>
      </TableRow>; })}</TableBody></Table>
      {!shown.length && nothing(query, () => list.setQuery(""), <PanelsTopLeft/>, tab === "archived" ? "No archived spaces" : "No spaces yet", tab === "archived" ? "A space without pages can be archived. It waits here until you restore it." : "Give a team a place of its own for its pages.")}
    </TableFrame>
    <Pager offset={offset} size={25} total={shown.length} noun="spaces" onChange={list.setOffset}/>
    {dialog?.kind === "new" && <NameDialog title="New space" description="Everyone in the workspace can open it until you choose who can." placeholder="People & culture" action="Create space" close={() => setDialog(null)} run={name => change("/spaces", "POST", { name }, `“${name}” is ready.`)}/>}
    {dialog?.kind === "rename" && <NameDialog title="Rename space" initial={dialog.name} close={() => setDialog(null)} run={name => change(`/spaces/${dialog.id}`, "PATCH", { name }, "The space has its new name.")}/>}
  </>;
}

function TagList({ address, companyId }: Part) {
  const client = useMemo(() => collabApi(companyId), [companyId]), list = useList(address, ["all"]), { query, offset } = list, [rows, setRows] = useState<{ tag: string; count: number }[] | null>(null), [error, setError] = useState(""), [attempt, setAttempt] = useState(0), [dialog, setDialog] = useState<{ kind: "rename" | "remove"; tag: string } | null>(null);
  useEffect(() => { let active = true; setError(""); client.tags().then(value => { if (active) setRows(value.tags); }).catch(failure => { if (active) setError(errorMessage(failure)); }); return () => { active = false; }; }, [client, attempt]);
  const again = () => setAttempt(value => value + 1), shown = (rows ?? []).filter(row => matches(query, row.tag));
  return <>
    <div data-list-tools=""><ListSearch label="Search tags" placeholder="Search tags" value={query} onChange={list.setQuery}/></div>
    {error && <Problem retry={again}>{error}</Problem>}
    <TableFrame label="Tags"><Table>
      <TableHeader><TableRow><TableHead data-list-count="" className={countHead}>{rows ? count(shown.length, "tag") : "Tags"}</TableHead><TableHead>Pages</TableHead><Actions/></TableRow></TableHeader>
      <TableBody>{shown.slice(offset, offset + 25).map(row => <TableRow key={row.tag}>
        <TableCell><Link to={`/search?tag=${encodeURIComponent(row.tag)}`} className={nameButton}>{row.tag}</Link></TableCell><TableCell>{row.count}</TableCell>
        <TableCell data-compact-actions="" className="text-right"><MoreMenu name={row.tag} items={[{ label: "Rename", run: () => setDialog({ kind: "rename", tag: row.tag }) }, { label: "Remove from all pages", destructive: true, run: () => setDialog({ kind: "remove", tag: row.tag }) }]}/></TableCell>
      </TableRow>)}</TableBody></Table>
      {!rows && !error && <LoadingRows label="Loading tags"/>}
      {rows && !shown.length && nothing(query, () => list.setQuery(""), <Tags/>, "No tags yet", "Tags people add to pages are listed here.")}
    </TableFrame>
    <Pager offset={offset} size={25} total={shown.length} noun="tags" onChange={list.setOffset}/>
    {dialog?.kind === "rename" && <NameDialog title="Rename tag" description="It changes on every page. If the new name exists already, the two become one." initial={dialog.tag} min={1} max={40} close={() => setDialog(null)} run={async name => { await client.renameTag(dialog.tag, name); toast("The tag has its new name."); again(); }}/>}
    {dialog?.kind === "remove" && <ConfirmDialog destructive title={`Remove “${dialog.tag}”?`} action="Remove tag" close={() => setDialog(null)} run={async () => { await client.removeTag(dialog.tag); toast(`“${dialog.tag}” is removed.`); again(); }}>The tag comes off every page that has it. The pages themselves don’t change.</ConfirmDialog>}
  </>;
}
