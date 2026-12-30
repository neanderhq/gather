// Where to go after signing in: the address the person opened, when it is a page inside this app.
const accountPages = new Set(["/login", "/signup", "/forgot-password", "/reset-password", "/invite"]);
export function safeReturn(value: string | null | undefined, origin: string): string {
  if (!value || !value.startsWith("/") || /[\u0000-\u001f\\]/.test(value)) return "/";
  let target: URL;
  try { target = new URL(value, origin); } catch { return "/"; }
  if (target.origin !== origin || target.pathname.startsWith("//") || accountPages.has(target.pathname) || target.pathname.startsWith("/api/") || target.pathname.startsWith("/public/")) return "/";
  return target.pathname + target.search + target.hash;
}
/** The page to open after signing in, seen from the current address. */
export function returnFrom(location: Pick<Location, "pathname" | "search" | "hash" | "origin">) {
  return accountPages.has(location.pathname) ? safeReturn(new URLSearchParams(location.search).get("next"), location.origin) : safeReturn(location.pathname + location.search + location.hash, location.origin);
}
/** An account page that remembers where the person was going. */
export const withReturn = (path: string, target: string) => target === "/" ? path : `${path}?next=${encodeURIComponent(target)}`;
