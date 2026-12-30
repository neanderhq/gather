import { createContext, useContext, type ComponentProps, type MouseEvent } from "react";

/** Addresses inside the app. `href` adds the workspace for people who are in more than one. */
export type Nav = { href: (path: string) => string; go: (path: string, options?: { replace?: boolean }) => void; /** The person only sees pages shared with them. */ guest?: boolean };
export const NavContext = createContext<Nav>({ href: path => path, go: () => undefined });
export const useNav = () => useContext(NavContext);
export const pagePath = (id: string) => `/p/${encodeURIComponent(id)}`;

/** A real link, so it opens in a new tab as well. A plain click changes the page without loading it again. */
export function Link({ to, onClick, ...props }: Omit<ComponentProps<"a">, "href"> & { to: string }) {
  const nav = useNav();
  return <a {...props} href={nav.href(to)} onClick={(event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault(); nav.go(to);
  }}/>;
}
