import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { CollabApi, Notification } from "./collabApi";
import { Problem } from "./controls";
import { InitialsAvatar } from "./house/initials-avatar";
import { Link, pagePath, useNav } from "./nav";
import type { NotificationFeed } from "./notificationFeed";
import { PageIcon } from "./page-icon";
import { dayTime, EmptyState, LoadingRows, pageTitle } from "./shell";
import { toast } from "./toast";

const said: Record<Notification["kind"], (page: ReactNode) => ReactNode> = {
  mention: page => <>mentioned you on {page}</>, comment: page => <>commented on {page}</>,
  access: page => <>changed who can open {page}</>, review_due: page => <>{page} is due for review</>,
};
const STEP = 40;

/** What happened lately, over the page the person is on. The page behind keeps its place and its text.
 *  `leave` closes it; with an address the app goes there, in the same step of the browser's history. */
export function NotificationsDrawer({ api, feed, open, leave }: { api: CollabApi; feed: NotificationFeed; open: boolean; leave: (path?: string) => void }) {
  const nav = useNav(), { notifications, unread, busy, error } = useSyncExternalStore(feed.subscribe, feed.getSnapshot);
  const [show, setShow] = useState("all"), [shown, setShown] = useState(STEP), going = useRef(false), body = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) { going.current = false; setShow("all"); setShown(STEP); void feed.refresh(); } }, [open, feed]);
  const rows = (notifications ?? []).filter(item => show === "all" || !item.readAt);
  const target = (item: Notification) => `${pagePath(item.pageId!)}${item.threadId ? `?thread=${encodeURIComponent(item.threadId)}` : ""}`;
  const read = (item: Notification) => { if (!item.readAt) void feed.mutate(() => api.markNotificationRead(item.id)); };
  const again = (item: Notification) => void feed.mutate(async () => { const result = await api.retryNotificationEmail(item.id); toast(result.ok ? "Email sent." : result.emailError ?? "The email could not be sent.", { problem: !result.ok }); });
  const follow = (path: string) => { going.current = true; leave(path); };
  return <Dialog open={open} onOpenChange={next => { if (!next) leave(); }}>
    <DialogContent data-drawer="form" data-news-drawer="" data-motion="drawer" aria-describedby={undefined}
      onOpenAutoFocus={event => { event.preventDefault(); body.current?.focus(); }}
      onCloseAutoFocus={event => {
        // A press with the mouse does not give a link the focus in every browser, and on a phone the side panel is closed by now.
        event.preventDefault();
        if (going.current) return;
        const from = [...document.querySelectorAll<HTMLElement>(`a[href="${CSS.escape(nav.href("/inbox"))}"], [data-ui="menu-button"]`)].find(item => item.offsetParent);
        from?.focus();
      }}>
      <div data-drawer-head=""><DialogTitle>Notifications</DialogTitle>{!!unread && <Button variant="ghost" size="sm" className="ml-auto" disabled={busy} onClick={() => void feed.mutate(() => api.markAllNotificationsRead())}>Mark all as read</Button>}</div>
      {!!notifications?.length && <Tabs value={show} onValueChange={value => { setShow(value); setShown(STEP); body.current?.scrollTo(0, 0); }} data-news-filter=""><TabsList aria-label="Show"><TabsTrigger value="all">All</TabsTrigger><TabsTrigger value="unread">Unread</TabsTrigger></TabsList></Tabs>}
      <div data-drawer-body="" ref={body} tabIndex={-1} onScroll={({ currentTarget: list }) => { if (shown < rows.length && list.scrollHeight - list.scrollTop - list.clientHeight < 400) setShown(shown + STEP); }}>
        {error && <div className="px-6 py-4"><Problem retry={() => void feed.refresh()}>{error}</Problem></div>}
        {!notifications && !error && <LoadingRows label="Loading notifications"/>}
        {notifications && !rows.length && !error && <EmptyState icon={<Bell/>} title="You’re all caught up">{show === "unread" && notifications.length ? "You have read everything." : "Mentions, comments, access changes and page reviews appear here."}</EmptyState>}
        {!!rows.length && <ul data-news-list="" aria-label="Notifications">{rows.slice(0, shown).map(item => {
          const words = <><span data-news-words="">{item.actorName && item.kind !== "review_due" && <strong>{item.actorName} </strong>}{said[item.kind](item.pageId ? <strong>{item.pageIcon && <PageIcon icon={item.pageIcon}/>}{pageTitle(item.pageTitle)}</strong> : <strong>a page</strong>)}</span><time dateTime={item.createdAt}>{dayTime(item.createdAt)}</time></>;
          return <li key={item.id} data-unread={!item.readAt || undefined}>
            <InitialsAvatar id={item.actorId} name={item.actorName}/>
            <div className="min-w-0 flex-1">
              {item.pageId ? <Link data-news="" to={target(item)} onClick={event => {
                read(item);
                if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault(); follow(target(item));
              }}>{words}</Link> : <div data-news="">{words}</div>}
              {["failed", "unavailable", "rejected", "expired"].includes(item.emailStatus) && <p data-news-mail="">The email about this was not sent.{(item.emailStatus === "failed" || item.emailStatus === "unavailable") && <> <button type="button" disabled={busy} onClick={() => again(item)}>Send again</button></>}</p>}
            </div>
            {!item.readAt && <button type="button" data-news-dot="" title="Mark as read" aria-label="Unread. Mark as read" disabled={busy} onClick={() => read(item)}><span data-unread-dot=""/></button>}
          </li>;
        })}</ul>}
      </div>
      <div data-drawer-foot=""><Button variant="ghost" size="sm" className="mr-auto -ml-3 text-muted-foreground" onClick={() => follow("/settings/profile")}>Notification settings</Button></div>
    </DialogContent>
  </Dialog>;
}
