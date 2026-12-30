import { useEffect, useRef, useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { AuthFrame, AuthMessage, EntryScreen, InvitationScreen, NoWorkspace, RecoveryScreen, SignInAgain } from "./Account";
import { accessRefused, api, ApiError, noWorkspaceLeft, sessionEnded, sessionRestored, type Identity } from "./api";
import { AppLoader } from "./house/motion";
import { Workspaces } from "./Workspaces";
import { forgetPages, hasUnsavedPages, saveAllPages } from "./pageSaver";
import { errorMessage, productName, RoundMark } from "./shell";
import { Toaster } from "./toast";

export default function App() {
  const [identity, setIdentity] = useState<Identity | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState(""), [address, setAddress] = useState(() => window.location.pathname + window.location.search);
  const path = address.split(/[?#]/, 1)[0];
  const [ended, setEnded] = useState(false), [closed, setClosed] = useState(false), [leaving, setLeaving] = useState<(() => Promise<void>) | null>(null);
  function navigate(destination: string, { replace = false } = {}) {
    if (destination === window.location.pathname + window.location.search) return;
    // The open notifications are a step of the history of their own. The next page takes its place.
    window.history[replace || window.history.state?.notices ? "replaceState" : "pushState"]({}, "", destination); setAddress(destination);
    if (!replace) window.scrollTo(0, 0);
  }
  async function refresh() {
    try { const value = await api<Identity>("/api/me"); setClosed(false); setIdentity(before => JSON.stringify(before) === JSON.stringify(value) ? before : value); return true; }
    catch (failure) { setClosed(noWorkspaceLeft(failure)); if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) { setIdentity(null); return false; } throw failure; }
  }
  // Asks again who this is and where they belong, at most every few seconds. Someone who was signed out keeps their page.
  const asked = useRef(0);
  function check() {
    if (Date.now() - asked.current < 3000) return;
    asked.current = Date.now();
    api<Identity>("/api/me").then(value => setIdentity(before => JSON.stringify(before) === JSON.stringify(value) ? before : value),
      failure => { if (noWorkspaceLeft(failure)) setClosed(true); else if (failure instanceof ApiError && failure.status === 401) setEnded(true); });
  }
  function signedOut() { forgetPages(); setEnded(false); setClosed(false); setLeaving(null); setIdentity(null); if (path !== "/invite") navigate("/login"); }
  async function signOut() { await api("/api/auth/sign-out", "POST", {}); signedOut(); }
  // Text the server does not have yet would be gone after signing out, so save it first and ask when that fails.
  async function logout() { if (await saveAllPages()) await signOut(); else setLeaving(() => signOut); }
  useEffect(() => {
    const end = () => setEnded(true);
    window.addEventListener(sessionEnded, end); window.addEventListener(accessRefused, check);
    return () => { window.removeEventListener(sessionEnded, end); window.removeEventListener(accessRefused, check); };
  }, []);
  useEffect(() => { void refresh().catch(failure => setError(errorMessage(failure))).finally(() => setLoading(false)); const pop = () => setAddress(window.location.pathname + window.location.search); window.addEventListener("popstate", pop); return () => window.removeEventListener("popstate", pop); }, []);
  if (loading) return <AppLoader mark={<RoundMark/>} label={`Opening ${productName}`}/>;
  if (error) return <AuthFrame title="We couldn’t open your workspace" description="This is usually over in a moment."><AuthMessage>{error}</AuthMessage><button type="button" data-action="primary" onClick={() => window.location.reload()}>Try again</button></AuthFrame>;
  if (path === "/invite") return <><InvitationScreen identity={identity} refresh={refresh} navigate={navigate} logout={logout}/><Toaster/></>;
  if (path === "/reset-password" || path === "/forgot-password") return <RecoveryScreen reset={path === "/reset-password"} navigate={navigate} key={path}/>;
  if (closed) return <NoWorkspace email={identity?.user.email} retry={refresh} leave={signOut}/>;
  if (!identity) return <EntryScreen key={path} signup={path === "/signup"} navigate={navigate} onClosed={() => setClosed(true)} onSuccess={async target => { await refresh(); window.history.replaceState({}, "", target); setAddress(target); }}/>;
  return <>
    <Workspaces key={identity.user.id} identity={identity} address={address} navigate={navigate} refresh={refresh} check={check} logout={logout}/>
    {ended && <SignInAgain identity={identity} onClosed={() => { setEnded(false); setClosed(true); }} onDone={() => { setEnded(false); window.dispatchEvent(new Event(sessionRestored)); }} onLeave={() => { if (hasUnsavedPages()) setLeaving(() => async () => signedOut()); else signedOut(); }}/>}
    <AlertDialog open={leaving !== null} onOpenChange={open => { if (!open) setLeaving(null); }}><AlertDialogContent data-motion="dialog">
      <AlertDialogHeader><AlertDialogTitle>Leave without saving?</AlertDialogTitle><AlertDialogDescription>The last words you typed could not be saved yet. They are lost when you sign out now.</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>Stay</AlertDialogCancel><Button variant="destructive" onClick={() => void leaving?.()}>Sign out anyway</Button></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
    <Toaster/>
  </>;
}
