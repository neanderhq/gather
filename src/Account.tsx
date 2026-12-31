import { useEffect, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { SecretInput } from "./house/secret-input";
import { api, ApiError, noWorkspaceLeft, type Identity, type WorkspaceRole } from "./api";
import { returnFrom, withReturn } from "./returnTo";
import { AppLoader } from "./house/motion";
import { pagePath } from "./nav";
import { AuthBrand, errorMessage, pageTitle, roleLabel, RoundMark, useTitle } from "./shell";
import "./house/auth.css";

type Go = (path: string) => void;
const footer = "Your team’s knowledge in one place.";

export function AuthFrame({ title, tab, description, options, children }: { title: string; tab?: string; description: ReactNode; options?: ReactNode; children?: ReactNode }) {
  useTitle(tab ?? title);
  return <main data-auth-page=""><div data-auth-column="">
    <AuthBrand/>
    <section data-auth-card="">
      <header data-auth-heading=""><h1 tabIndex={-1}>{title}</h1><p>{description}</p></header>
      {children}
      {options && <div data-auth-options="">{options}</div>}
    </section>
    <p data-auth-footer="">{footer}</p>
  </div></main>;
}
function PasswordField({ label = "Password", id = "password", children, ...input }: Omit<ComponentProps<"input">, "type"> & { label?: string }) {
  const [shown, setShown] = useState(false), Icon = shown ? EyeOff : Eye;
  return <div data-auth-field=""><label htmlFor={id}>{label}</label>
    <input id={id} name={id} required maxLength={128} {...input} type={shown ? "text" : "password"} autoCapitalize="none" spellCheck={false}/>
    <button type="button" data-auth-reveal="" aria-controls={id} aria-label={shown ? "Hide password" : "Show password"} onClick={() => setShown(!shown)}><Icon aria-hidden/></button>
    {children}
  </div>;
}
function Field({ label, id, ...input }: ComponentProps<"input"> & { label: string; id: string }) {
  return <div data-auth-field=""><label htmlFor={id}>{label}</label><input id={id} name={id} required {...input}/></div>;
}
export function AuthMessage({ kind = "error", children }: { kind?: "error" | "notice"; children: ReactNode }) {
  const line = useRef<HTMLParagraphElement>(null);
  // The button that was pressed is off while it works, so the keyboard goes on from the message.
  useEffect(() => { if (kind === "error") line.current?.focus(); }, [kind, children]);
  return <p ref={line} data-auth-message={kind} role={kind === "error" ? "alert" : "status"} tabIndex={kind === "error" ? -1 : undefined} className="outline-none">{children}</p>;
}
const Submit = ({ busy, label, busyLabel, ...rest }: ComponentProps<"button"> & { busy: boolean; label: string; busyLabel: string }) => <button type="submit" data-action="primary" {...rest} disabled={busy || rest.disabled} aria-busy={busy}>{busy ? busyLabel : label}</button>;

type Invite = { kind: "workspace" | "page"; email: string; companyName: string; companyId: string; role: WorkspaceRole | "commenter"; /** Not told for a page: whoever shares it can copy the link, too. */ hasAccount?: boolean; logo: string | null; page: { id: string; title: string; inviter: string } | null };
type Invitation = Invite & { token: string };

function EntryForm({ signup, invitation, onSuccess, onClosed, navigate }: { signup: boolean; invitation?: Invitation; onClosed?: () => void; onSuccess: () => Promise<void>; navigate: Go }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(""); setBusy(true);
    const values = Object.fromEntries(new FormData(event.currentTarget)), email = invitation?.email ?? values.email, token = invitation ? { inviteToken: invitation.token } : {};
    try {
      if (signup) await api("/api/register", "POST", { ...values, email, ...token });
      else await api("/api/auth/sign-in/email", "POST", { email, password: values.password, ...token });
      await onSuccess();
    } catch (failure) { if (signup && invitation && failure instanceof ApiError && failure.status === 409) return setError("There is an account with this address already. Sign in instead."); if (onClosed && noWorkspaceLeft(failure)) return onClosed(); setError(errorMessage(failure)); }
    finally { setBusy(false); }
  }
  return <form data-auth-form="" method="post" onSubmit={submit} key={`${signup}-${invitation?.email ?? ""}`}>
    {signup && <Field id="name" label="Your name" autoComplete="name" minLength={2} maxLength={80}/>}
    {signup && !invitation && <Field id="companyName" label="Company name" autoComplete="organization" minLength={2} maxLength={80}/>}
    <Field id="email" label="Email address" type="email" autoComplete="username" maxLength={254} readOnly={!!invitation} defaultValue={invitation?.email}/>
    <PasswordField label={signup ? "Password (at least 12 characters)" : "Password"} autoComplete={signup ? "new-password" : "current-password"} minLength={signup ? 12 : 1}>
      {!signup && <button type="button" data-auth-link="" disabled={busy} onClick={() => navigate(withReturn("/forgot-password", returnFrom(window.location)))}>Forgot password?</button>}
    </PasswordField>
    {error && <AuthMessage>{error}</AuthMessage>}
    <Submit busy={busy} busyLabel={signup ? "Creating your account…" : "Signing in…"} label={signup ? invitation ? invitation.page ? "Create account and open" : "Create account and join" : "Create workspace" : invitation ? invitation.page ? "Sign in and open" : "Sign in and join" : "Sign in"}/>
  </form>;
}

export function EntryScreen({ signup, navigate, onClosed, onSuccess }: { signup: boolean; navigate: Go; onClosed: () => void; onSuccess: (target: string) => Promise<void> }) {
  const target = returnFrom(window.location);
  return <AuthFrame title={signup ? "Create your workspace" : "Welcome back"} tab={signup ? "Create your workspace" : "Sign in"}
    description={signup ? "You will be its first admin." : target === "/" ? "Sign in to your workspace." : "Sign in to open the page you followed a link to."}
    options={<button type="button" data-action="secondary" onClick={() => navigate(withReturn(signup ? "/login" : "/signup", target))}>{signup ? "Sign in instead" : "Create a workspace"}</button>}>
    <EntryForm signup={signup} navigate={navigate} onClosed={onClosed} onSuccess={() => onSuccess(signup ? "/" : target)}/>
  </AuthFrame>;
}

export function RecoveryScreen({ reset, navigate }: { reset: boolean; navigate: Go }) {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [done, setDone] = useState(false), [sentTo, setSentTo] = useState(""), [wait, setWait] = useState(0);
  const back = returnFrom(window.location);
  // The server treats a second press within a minute as the same request.
  useEffect(() => { if (!wait) return; const timer = window.setTimeout(() => setWait(value => value - 1), 1000); return () => window.clearTimeout(timer); }, [wait]);
  async function run(work: () => Promise<unknown>, after: () => void) {
    setBusy(true); setError("");
    try { await work(); after(); } catch (failure) { setError(errorMessage(failure)); } finally { setBusy(false); }
  }
  const send = (email: string) => run(() => api("/api/auth/request-password-reset", "POST", { email }), () => { setSentTo(email); setDone(true); setWait(60); });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const values = new FormData(event.currentTarget);
    if (!reset) return void send(String(values.get("email")));
    if (values.get("password") !== values.get("confirmation")) return setError("The two passwords are not the same.");
    void run(() => api("/api/auth/reset-password", "POST", { token, newPassword: values.get("password") }), () => { setDone(true); window.history.replaceState({}, "", "/reset-password"); });
  }
  const options = <button type="button" data-action="secondary" onClick={() => navigate(withReturn(reset && !done ? "/forgot-password" : "/login", back))}>{reset && !done ? "Ask for a new link" : "Back to sign in"}</button>;
  if (done && reset) return <AuthFrame title="Password changed" description="Sign in with your new password. You were signed out everywhere else."><div data-auth-form=""><button type="button" data-action="primary" onClick={() => navigate(withReturn("/login", back))}>Go to sign in</button></div></AuthFrame>;
  if (done) return <AuthFrame title="Check your email" description={`If ${sentTo} has an account, a link to set a new password is on its way. It works for 30 minutes.`} options={options}>
    <div data-auth-form=""><AuthMessage kind="notice">Nothing after a few minutes? Look in your spam folder or send it again.</AuthMessage>{error && <AuthMessage>{error}</AuthMessage>}
      <button type="button" data-action="primary" disabled={busy || wait > 0} aria-busy={busy} onClick={() => void send(sentTo)}>{wait > 0 ? `Send again in ${wait} s` : "Send again"}</button></div>
  </AuthFrame>;
  return <AuthFrame title={reset ? "Choose a new password" : "Forgot your password?"} description={reset ? "Use at least 12 characters." : "We’ll email you a link to set a new one."} options={options}>
    <form data-auth-form="" method="post" onSubmit={submit}>
      {reset ? <><PasswordField label="New password" autoComplete="new-password" minLength={12}/><PasswordField id="confirmation" label="New password again" autoComplete="new-password" minLength={12}/></>
        : <Field id="email" label="Email address" type="email" autoComplete="username"/>}
      {reset && !token && <AuthMessage>This link is not complete. Ask for a new one.</AuthMessage>}{error && <AuthMessage>{error}</AuthMessage>}
      <Submit busy={busy} busyLabel={reset ? "Saving…" : "Sending…"} label={reset ? "Save new password" : "Send link"} disabled={reset && !token}/>
    </form>
  </AuthFrame>;
}

export function InvitationScreen({ identity, refresh, navigate, logout }: { identity: Identity | null; refresh: () => Promise<boolean>; navigate: Go; logout: () => Promise<void> }) {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
  const [invite, setInvite] = useState<Invite | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false), [knows, setKnows] = useState<boolean | null>(null);
  useEffect(() => {
    if (token.length !== 64) { setError("This invitation link is not complete."); return; }
    let active = true;
    api<Invite>("/api/invitations/preview", "POST", { token }).then(value => { if (active) setInvite(value); }).catch(failure => { if (active) setError(errorMessage(failure)); });
    return () => { active = false; };
  }, [token]);
  const open = () => navigate(`${invite!.page ? pagePath(invite!.page.id) : "/"}?company=${encodeURIComponent(invite!.companyId)}`);
  async function accept() {
    setBusy(true); setError("");
    try { await api("/api/invitations/accept", "POST", { token }); await refresh(); open(); } catch (failure) { setError(errorMessage(failure)); } finally { setBusy(false); }
  }
  if (!invite) return error
    ? <AuthFrame title="This invitation can’t be opened" tab="Invitation" description="Ask the person who invited you to send a new one."><div data-auth-form=""><AuthMessage>{error}</AuthMessage><button type="button" data-action="secondary" onClick={() => navigate(identity ? "/" : "/login")}>{identity ? "Back to your workspace" : "Back to sign in"}</button></div></AuthFrame>
    : <AppLoader mark={<RoundMark/>} label="Opening your invitation"/>;
  const logo = <Company invite={invite}/>, { page } = invite, guest = invite.kind === "page", here = identity?.companies.find(company => company.companyId === invite.companyId);
  const heading = page ? `“${pageTitle(page.title)}”` : `Join ${invite.companyName}`, right = invite.role === "editor" ? "edit" : invite.role === "commenter" ? "read and comment on" : "read";
  const story = !page ? "" : guest ? `${page.inviter} invites you to ${right} this page in ${invite.companyName}.` : `${page.inviter} invites you to join ${invite.companyName} as ${roleLabel(invite.role as WorkspaceRole)}, starting with this page.`;
  // A guest who is invited to the whole workspace, and a member who gets another page, still have something to accept.
  if (here && here.role !== "guest" && !guest && identity?.user.email === invite.email) return <AuthFrame title={`You’re already in ${invite.companyName}`} tab="Invitation" description="There is nothing left to accept."><div data-auth-form="">{logo}<button type="button" data-action="primary" onClick={open}>{page ? "Open the page" : "Open workspace"}</button></div></AuthFrame>;
  if (identity && identity.user.email !== invite.email) return <AuthFrame title={heading} tab="Invitation" description={<>This invitation is for <strong>{invite.email}</strong>.</>}><div data-auth-form="">{logo}<AuthMessage kind="notice">You’re signed in as {identity.user.email}. Sign out, then sign in with the invited email address.</AuthMessage><button type="button" data-action="primary" onClick={() => void logout()}>Sign out</button></div></AuthFrame>;
  if (identity) return <AuthFrame title={heading} tab="Invitation" description={page ? story : `You’ll join as ${roleLabel(invite.role as WorkspaceRole)}. Your other workspaces stay as they are.`}><div data-auth-form="">{logo}{error && <AuthMessage>{error}</AuthMessage>}<button type="button" data-action="primary" disabled={busy} aria-busy={busy} onClick={() => void accept()}>{busy ? "Joining…" : page ? "Open the page" : "Accept invitation"}</button></div></AuthFrame>;
  const signup = invite.hasAccount === undefined ? !knows : !invite.hasAccount;
  return <AuthFrame title={heading} tab="Invitation" description={page ? <>{story} {signup ? "Create your account to open it." : "Sign in to open it."}</> : signup ? `Create your account to join as ${roleLabel(invite.role as WorkspaceRole)}.` : `Sign in to join as ${roleLabel(invite.role as WorkspaceRole)}. Your earlier work keeps your name.`}
    options={invite.hasAccount === undefined && <button type="button" data-action="secondary" onClick={() => setKnows(signup)}>{signup ? "I have an account" : "Create an account instead"}</button>}>
    {logo}
    <EntryForm signup={signup} invitation={{ ...invite, token }} navigate={navigate} onSuccess={async () => { await refresh(); open(); }}/>
    {!signup && <div data-auth-options=""><AuthMessage kind="notice">Forgot your password? Set a new one, then open this invitation again.</AuthMessage></div>}
  </AuthFrame>;
}
const Company = ({ invite }: { invite: Invite }) => invite.logo ? <img data-invite-logo="" src={invite.logo} alt={`Logo of ${invite.companyName}`}/> : null;

/** Someone whose last workspace was closed for them. Their account is still there and an invitation opens the door again. */
export function NoWorkspace({ email, retry, leave }: { email?: string; retry: () => Promise<boolean>; leave: () => Promise<void> }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function run(work: () => Promise<unknown>) { setBusy(true); setError(""); try { await work(); } catch (failure) { setError(errorMessage(failure)); } finally { setBusy(false); } }
  return <AuthFrame title="You’re not in a workspace" description={<>Your account{email && <> <strong>{email}</strong></>} still exists, but it is not part of any workspace right now.</>}><div data-auth-form="">
    <AuthMessage kind="notice">Ask an admin to invite you. The link in that email opens the workspace again.</AuthMessage>{error && <AuthMessage>{error}</AuthMessage>}
    <button type="button" data-action="primary" disabled={busy} aria-busy={busy} onClick={() => void run(retry)}>Check again</button>
    <button type="button" data-action="secondary" disabled={busy} onClick={() => void run(leave)}>Use another account</button>
  </div></AuthFrame>;
}

/** Over the page the person is on, so nothing they typed is lost when a session ends. */
export function SignInAgain({ identity, onDone, onClosed, onLeave }: { identity: Identity; onClosed: () => void; onDone: () => void; onLeave: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); event.stopPropagation(); setBusy(true); setError("");
    try { await api("/api/auth/sign-in/email", "POST", { email: identity.user.email, password: new FormData(event.currentTarget).get("password") }); onDone(); }
    catch (failure) { if (noWorkspaceLeft(failure)) return onClosed(); setError(errorMessage(failure)); setBusy(false); }
  }
  return <Dialog open><DialogContent showCloseButton={false} onEscapeKeyDown={event => event.preventDefault()} onInteractOutside={event => event.preventDefault()}>
    <DialogHeader><DialogTitle>Sign in again</DialogTitle><DialogDescription>You were signed out. Sign in as {identity.user.email} to go on. What you typed is still here.</DialogDescription></DialogHeader>
    <form className="grid gap-4" onSubmit={submit}>
      <div className="grid gap-2"><Label htmlFor="again-password">Password</Label><SecretInput what="password" id="again-password" name="password" autoComplete="current-password" maxLength={128} required autoFocus/></div>
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onLeave}>Use another account</Button><Button type="submit" disabled={busy} aria-busy={busy}>{busy ? "Signing in…" : "Sign in"}</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
