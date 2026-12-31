import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CircleCheck, MessageCircle, Smile } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Member } from "./api";
import { commentsChanged, type CollabApi, type CommentMessage, type Thread } from "./collabApi";
import { ConfirmDialog, MoreMenu, Problem, Status } from "./controls";
import { InitialsAvatar } from "./house/initials-avatar";
import { ReactionPicker } from "./IconPicker";
import { MentionTextarea } from "./MentionTextarea";
import { dayTime, errorMessage, tapIcon } from "./shell";
import { useUnsent } from "./unsent";

export type Talk = { api: CollabApi; pageId: string; userId: string; guest: boolean; members: Member[]; canComment: boolean };

/** "12m", "5h", then the date. */
function shortTime(value: string, now: number) {
  const date = new Date(value), minutes = Math.floor((now - date.getTime()) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }) });
}
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(timer); }, []);
  // What was written a moment ago is not in the future.
  return Math.max(now, Date.now());
}

const plain = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The words of a comment. Who is mentioned was written as an address and reads as a name. */
function words(item: CommentMessage, members: Member[]): ReactNode {
  const written = new Map<string, string>();
  for (const { userId, name } of item.mentions) {
    const email = members.find(member => member.userId === userId)?.email.toLowerCase();
    for (const token of [email, email?.split("@")[0], name, name.replace(/\s+/g, "")]) if (token) written.set(token.toLowerCase(), name);
  }
  if (!written.size) return item.body;
  const tokens = [...written.keys()].sort((left, right) => right.length - left.length).map(plain);
  return item.body.split(new RegExp(`(@(?:${tokens.join("|")})(?![\\w-]|[@.]\\w))`, "giu")).map((part, index) => index % 2 ? <span className="pw-mention" key={index}>@{written.get(part.slice(1).toLowerCase())}</span> : part);
}

function namesOf(people: { userId: string; name: string }[], userId: string) {
  const names = [...people.filter(person => person.userId === userId).map(() => "You"), ...people.filter(person => person.userId !== userId).map(person => person.name)];
  const shown = names.length > 10 ? [...names.slice(0, 9), `${names.length - 9} others`] : names;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown[0];
}

/** A comment with its replies, one level below it. The same beside the text, in the small window, and in the side panel. */
export function CommentThread({ thread, talk, focus, answering = false }: { thread: Thread; talk: Talk; /** The comment a link leads to. */ focus?: string | null; /** The field for a reply is always there. */ answering?: boolean }) {
  const { api, pageId, userId, guest, members, canComment } = talk, now = useNow(), key = `${userId}:${pageId}`;
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [removing, setRemoving] = useState<string | null>(null), [all, setAll] = useState(false);
  const [reply, setReply] = useUnsent<{ text: string; to?: string } | null>(`${key}:reply:${thread.id}`, null), [editing, setEditing] = useUnsent<{ id: string; text: string } | null>(`${key}:edit:${thread.id}`, null);
  const root = useRef<HTMLElement>(null), underway = useRef(false), stays = useRef(new Set<string>());
  const [first, ...replies] = thread.messages;
  const nameOf = (id?: string) => thread.messages.find(message => message.authorId === id)?.authorName;
  async function act(work: () => Promise<unknown>, done?: () => void) {
    if (underway.current) return;
    underway.current = true; setBusy(true); setError("");
    try { await work(); done?.(); window.dispatchEvent(new Event(commentsChanged)); }
    catch (failure) { setError(errorMessage(failure)); }
    finally { underway.current = false; setBusy(false); }
  }
  function answer(item: CommentMessage) {
    const start = nameOf(reply?.to), empty = !reply || !reply.text.trim() || reply.text.trim() === `@${start}`;
    // A reply to a reply says who it is for. It can be taken out like any other word.
    const to = item !== first && item.authorId !== userId && !item.deleted ? item.authorId : undefined;
    if (empty) setReply({ text: to ? `@${item.authorName} ` : "", to });
    window.setTimeout(() => { const field = root.current?.querySelector<HTMLTextAreaElement>(".pw-reply-form textarea"); field?.focus(); field?.setSelectionRange(field.value.length, field.value.length); });
  }
  function send(event?: FormEvent) {
    event?.preventDefault();
    let text = reply?.text.trim() ?? "";
    if (!text) return;
    // The name at the start becomes a mention. A guest cannot mention anybody, so there it stays a name.
    const name = nameOf(reply?.to), member = guest ? undefined : members.find(person => person.userId === reply?.to && person.status !== "deactivated");
    if (name && member && text.startsWith(`@${name}`)) text = `@${member.email}${text.slice(name.length + 1)}`;
    void act(() => api.reply(pageId, thread.id, text), () => setReply(null));
  }
  // The first and the last two. What is new, what a link leads to and what is being changed is never folded away, also not after it has been read.
  for (const item of replies) if (item.unread || item.id === focus || item.id === editing?.id) stays.current.add(item.id);
  const folded = all || replies.length <= 3 ? [] : replies.filter((item, index) => index > 0 && index < replies.length - 2 && !stays.current.has(item.id));

  const resolve = canComment && <Button type="button" variant="ghost" size="icon-sm" className={`pw-talk-button ${tapIcon}`} aria-label={thread.resolved ? "Reopen" : "Resolve"} data-resolved={thread.resolved || undefined} aria-disabled={busy} onClick={() => void act(() => api.resolve(pageId, thread.id, !thread.resolved))}><CircleCheck aria-hidden="true"/></Button>;
  const comment = (item: CommentMessage) => {
    const own = item.authorId === userId, react = (emoji: string, on: boolean) => void act(() => api.react(pageId, thread.id, item.id, emoji, on));
    const time = dayTime(item.createdAt);
    return <div className="pw-talk" data-message-id={item.id}>
      <InitialsAvatar id={item.authorId} name={item.authorName} size="small"/>
      <div className="pw-comment-message">
        <div className="pw-thread-heading"><strong>{item.authorName}</strong><time dateTime={item.createdAt} data-hint={time} aria-label={time}>{shortTime(item.createdAt, now)}</time>{item.editedAt && !item.deleted && <small>edited</small>}
          <span className="pw-talk-corner">{item === first && thread.kind !== "inline" && resolve}{canComment && own && !item.deleted && editing?.id !== item.id && <MoreMenu name={`the comment by ${item.authorName}`} items={[{ label: "Edit", run: () => setEditing({ id: item.id, text: item.body }) }, { label: "Delete", destructive: true, run: () => setRemoving(item.id) }]}/>}</span></div>
        {editing?.id === item.id ? <form className="pw-panel-form" onSubmit={event => { event.preventDefault(); if (editing.text.trim()) void act(() => api.editMessage(pageId, thread.id, item.id, editing.text.trim()), () => setEditing(null)); }}>
          <MentionTextarea api={api} pageId={pageId} value={editing.text} onChange={text => setEditing({ ...editing, text })} label="Edit comment" placeholder="" rows={3} autoFocus/>
          <div className="flex gap-2"><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button><Button size="sm" data-send="" aria-busy={busy} disabled={busy || !editing.text.trim()}>Save</Button></div></form>
          : <p className={item.deleted ? "text-muted-foreground" : undefined}>{item.deleted ? "Comment deleted" : words(item, members)}</p>}
        {(canComment || item.reactions.length > 0) && <div className="pw-talk-actions">
          {item.reactions.map(({ emoji, people }) => {
            const mine = people.some(person => person.userId === userId), still = !canComment || (thread.resolved && !mine), names = namesOf(people, userId);
            return <button type="button" className="pw-reaction" key={emoji} data-hint={names} aria-label={`${emoji} ${people.length}: ${names}`} aria-pressed={mine} aria-disabled={still || busy || undefined} data-still={still || undefined} onClick={() => { if (!still) react(emoji, !mine); }}><span aria-hidden="true">{emoji}</span>{people.length}</button>;
          })}
          {canComment && !item.deleted && !thread.resolved && <ReactionPicker userId={userId} mine={item.reactions.filter(({ people }) => people.some(person => person.userId === userId)).map(({ emoji }) => emoji)} onChoose={react}>
            <Button type="button" variant="ghost" size="icon-sm" className={`pw-talk-button ${tapIcon}`} aria-label="Add reaction"><Smile aria-hidden="true"/></Button></ReactionPicker>}
          {canComment && <Button type="button" variant="ghost" size="icon-sm" className={`pw-talk-button ${tapIcon}`} aria-label="Reply" onClick={() => answer(item)}><MessageCircle aria-hidden="true"/></Button>}
        </div>}
      </div>
    </div>;
  };
  let told = false;
  return <article className="pw-thread" data-thread-id={thread.id} ref={root} aria-label={`Comment by ${first.authorName}`}>
    {thread.kind === "inline" && <div className="pw-thread-top"><div className={`pw-anchor-status ${thread.anchorStatus === "detached" ? "pw-anchor-detached" : ""}`}>{thread.anchorStatus === "detached" ? "Detached — text no longer appears on this page" : <>“{thread.anchor?.quote ?? ""}”</>}</div>{resolve}</div>}
    {thread.resolved && <Status tone="success">Resolved</Status>}
    {error && <Problem>{error}</Problem>}
    <div className="pw-talk-first" data-answered={replies.length > 0 || undefined}>{comment(first)}</div>
    {replies.length > 0 && <ol className="pw-replies" aria-label="Replies">{replies.map(item => {
      if (!folded.includes(item)) return <li key={item.id}>{comment(item)}</li>;
      if (told) return null;
      told = true;
      return <li key="more" className="pw-replies-more"><Button type="button" variant="ghost" size="sm" onClick={() => setAll(true)}>{`Show ${folded.length} more ${folded.length === 1 ? "reply" : "replies"}`}</Button></li>;
    })}</ol>}
    {canComment && (answering || reply) && <form className="pw-panel-form pw-reply-form" onSubmit={send}>
      <MentionTextarea api={api} pageId={pageId} value={reply?.text ?? ""} onChange={text => setReply({ text, to: reply?.to })} label="Reply" placeholder={guest || answering ? "Reply" : "Write @ to mention a colleague"} rows={answering && !reply ? 1 : 2} onEnter={answering ? send : undefined}/>
      {(!answering || reply) && <div className="flex gap-2"><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setReply(null)}>Cancel</Button><Button size="sm" data-send="" aria-busy={busy} disabled={busy || !reply?.text.trim()}>Reply</Button></div>}</form>}
    {removing && <ConfirmDialog destructive title="Delete this comment?" action="Delete" close={() => setRemoving(null)} run={async () => { await api.deleteMessage(pageId, thread.id, removing); window.dispatchEvent(new Event(commentsChanged)); }}>Its text is gone for everyone. The answers to it stay.</ConfirmDialog>}
  </article>;
}
