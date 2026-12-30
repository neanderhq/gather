import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { insertMentionToken, mentionPopoverPlacement, mentionQueryAt, type CollabApi, type MentionMember } from "./collabApi";

/** A field for a comment. "@" offers the people who can open the page. */
export function MentionTextarea({ id, api, pageId, value, onChange, label, placeholder, autoFocus = false, rows, onEnter }: { id?: string; api: CollabApi; pageId: string; value: string; onChange: (value: string) => void; label?: string; placeholder: string; autoFocus?: boolean; rows: number; /** Enter sends, and Shift and Enter begins a new line. */ onEnter?: () => void }) {
  useEffect(() => { if (autoFocus && input.current) { input.current.focus(); input.current.setSelectionRange(value.length, value.length); } }, []);
  const input = useRef<HTMLTextAreaElement>(null);
  const optionsId = useId();
  const [query, setQuery] = useState<string | null>(null), [members, setMembers] = useState<MentionMember[]>([]), [active, setActive] = useState(0);
  const [placement, setPlacement] = useState<ReturnType<typeof mentionPopoverPlacement> | null>(null);
  useEffect(() => {
    if (!query) { setMembers([]); return; }
    let current = true;
    const timer = window.setTimeout(() => {
      void api.mentionMembers(pageId, query).then(result => { if (current) { setMembers(result.members); setActive(0); } }).catch(() => { if (current) setMembers([]); });
    }, 100);
    return () => { current = false; window.clearTimeout(timer); };
  }, [api, pageId, query]);
  useLayoutEffect(() => {
    if (!members.length) { setPlacement(null); return; }
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const element = input.current;
        if (!element) return;
        const visual = window.visualViewport;
        const rect = element.getBoundingClientRect();
        const place = mentionPopoverPlacement(rect, {
          width: visual?.width ?? window.innerWidth,
          height: visual?.height ?? window.innerHeight,
          offsetLeft: visual?.offsetLeft ?? 0,
          offsetTop: visual?.offsetTop ?? 0,
          layoutWidth: window.innerWidth,
          layoutHeight: window.innerHeight,
        });
        // Inside a drawer the list is placed from the edge of the drawer, not of the window.
        const drawer = element.closest('[role="dialog"]')?.getBoundingClientRect();
        if (drawer) { place.left -= drawer.left; if (place.side === "below") place.top! -= drawer.top; else place.bottom! -= window.innerHeight - drawer.bottom; }
        setPlacement(place);
      });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    window.visualViewport?.addEventListener("resize", update);
    window.visualViewport?.addEventListener("scroll", update);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      window.visualViewport?.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("scroll", update);
    };
  }, [members.length]);
  function choose(member: MentionMember) {
    const element = input.current;
    if (!element) return;
    const inserted = insertMentionToken(value, element.selectionStart, member.email);
    onChange(inserted.value); setQuery(null);
    requestAnimationFrame(() => { element.focus(); element.setSelectionRange(inserted.caret, inserted.caret); });
  }
  return <div className="pw-mention-field">
    <textarea ref={input} id={id} data-slot="textarea" aria-label={label} aria-autocomplete="list" aria-controls={members.length ? optionsId : undefined} aria-activedescendant={members.length ? `${optionsId}-${active}` : undefined} value={value} onChange={event => {
      onChange(event.target.value);
      const match = mentionQueryAt(event.target.value, event.target.selectionStart);
      setQuery(match && match.query ? match.query : null);
    }} onKeyDown={event => {
      if (!members.length) { if (onEnter && event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); onEnter(); } return; }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setActive(index => (index + (event.key === "ArrowDown" ? 1 : members.length - 1)) % members.length); }
      else if ((event.key === "Enter" || event.key === "Tab") && members[active]) { event.preventDefault(); choose(members[active]); }
      else if (event.key === "Escape") { event.preventDefault(); setMembers([]); setQuery(null); }
    }} placeholder={placeholder} rows={rows}/>
    {members.length > 0 && placement && createPortal(<div className="pw-mention-options" id={optionsId} role="listbox" aria-label="Mention a workspace member" style={{ position: "fixed", zIndex: 10000, left: placement.left, width: placement.width, maxHeight: placement.maxHeight, overflowY: "auto", ...(placement.side === "below" ? { top: placement.top } : { bottom: placement.bottom }) }}>
      {members.map((member, index) => <button type="button" id={`${optionsId}-${index}`} role="option" aria-selected={index === active} key={member.userId} onMouseDown={event => event.preventDefault()} onClick={() => choose(member)}><strong>{member.name}</strong><span>{member.email}</span></button>)}
    </div>, input.current?.closest<HTMLElement>('[role="dialog"]') ?? document.body)}
  </div>;
}
