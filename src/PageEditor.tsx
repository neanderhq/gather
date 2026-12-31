import { BlockNoteSchema, defaultBlockSpecs, type BlockNoteEditor, type PartialBlock } from "@blocknote/core";
import { CommentsExtension } from "@blocknote/core/comments";
import { FloatingComposerController, FloatingThreadController, useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView, ShadCNDefaultComponents } from "@blocknote/shadcn";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import "@blocknote/shadcn/style.css";
import type { Block } from "./pagesApi";
import { commentsChanged, isInsideMentionPickerOrComposer, mentionQueryAt, mentionSuggestionKeyDisposition, type CollabApi, type MentionMember } from "./collabApi";
import type { Member } from "./api";
import { CommentThread, type Talk } from "./CommentThread";
import { CommentAuth, commentSchema, ServerThreadStore } from "./commentStore";
import { captureCommentSelection, documentWithAnchors, hydrateAnchors } from "./editorAnchors";
import { Problem } from "./controls";
import { PageOutline } from "./PageOutline";
import { pageHeadings } from "./pageToolsModel";
import { EditorSideMenu } from "./EditorSideMenu";
import { PageEditorToolbars } from "./PageEditorToolbars";

// Only the block types the server keeps (server/content.ts), so nothing a person types silently disappears on save.
const schema = BlockNoteSchema.create({ blockSpecs: {
  paragraph: defaultBlockSpecs.paragraph, heading: defaultBlockSpecs.heading, quote: defaultBlockSpecs.quote,
  bulletListItem: defaultBlockSpecs.bulletListItem, numberedListItem: defaultBlockSpecs.numberedListItem, checkListItem: defaultBlockSpecs.checkListItem,
  table: defaultBlockSpecs.table, codeBlock: defaultBlockSpecs.codeBlock, image: defaultBlockSpecs.image, file: defaultBlockSpecs.file,
} });
type Partial = PartialBlock<typeof schema.blockSchema, typeof schema.inlineContentSchema, typeof schema.styleSchema>;
type PageBlockNote = BlockNoteEditor<typeof schema.blockSchema, typeof schema.inlineContentSchema, typeof schema.styleSchema>;

function readTableTsv(text: string) {
  const input = text.replace(/\n$/, "");
  if (!input.includes("\t")) return null;

  // Spreadsheet exports quote cells that contain tabs, newlines, or quotes.
  const field = /(?:"((?:[^"]|"")*)"|([^"\t\n][^\t\n]*|))(?=[\t\n]|$)/y;
  const rows: string[][] = [];
  let row: string[] = [];
  while (field.lastIndex <= input.length) {
    const match = field.exec(input);
    if (!match) return null;
    row.push(match[1] === undefined ? match[2] : match[1].replace(/""/g, '"'));
    const delimiter = input[field.lastIndex++];
    if (delimiter !== "\t") {
      rows.push(row);
      row = [];
    }
  }
  const width = rows[0].length;
  if (width < 2 || rows.some(row => row.length !== width)) return null;
  const populatedColumns = rows[0].filter((_, column) => rows.some(row => row[column].trim()));
  return populatedColumns.length > 1 ? rows : null;
}

function pasteTableTsv(editor: PageBlockNote, clipboard: DataTransfer, hint: (message: string) => void) {
  if (clipboard.types.some(type => ["blocknote/html", "text/html", "text/markdown", "Files", "vscode-editor-data"].includes(type))) return false;
  const { $from, $to } = editor.prosemirrorState.selection;
  if ($from.parent.type.name !== "tableParagraph" || !$from.sameParent($to)) return false;

  const text = clipboard.getData("text/plain").replace(/\r\n?/g, "\n");
  const values = readTableTsv(text);
  if (!values) {
    if (!text.trimEnd().includes("\n")) return false;
    editor.insertInlineContent(text, { updateSelection: true });
    hint("To paste into multiple cells, copy a formatted table or tab-separated cells.");
    return true;
  }

  const depth = $from.depth - 3;
  const table = $from.node(depth);
  const row = $from.index(depth);
  const column = $from.index(depth + 1);
  // Match the saved document's table limits. The native paste can grow the table.
  if (row + values.length > 200 || column + values[0].length > 50 ||
      values.some(row => row.some(value => value.length > 100_000))) {
    hint("This paste exceeds the table limits. Copy a smaller range and try again.");
    return true;
  }

  let hasMergedCells = false;
  let hasContentInRange = false;
  table.forEach((tableRow, _, r) => tableRow.forEach((cell, _, c) => {
    hasMergedCells ||= cell.attrs.rowspan > 1 || cell.attrs.colspan > 1;
    if (r >= row && r < row + values.length && c >= column && c < column + values[0].length) {
      cell.forEach(paragraph => { hasContentInRange ||= paragraph.content.size > 0; });
    }
  }));
  if (hasMergedCells) {
    hint("Paste into a table without merged cells.");
    return true;
  }
  if (hasContentInRange) {
    hint("Choose an empty range to keep the existing table content.");
    return true;
  }

  // Feed safe text through the same native table-paste path as formatted HTML.
  // It expands the grid and applies a single undoable edit.
  const html = document.createElement("table");
  const body = html.createTBody();
  values.forEach((valuesRow, r) => {
    const htmlRow = body.insertRow();
    const existingRow = table.maybeChild(row + r);
    valuesRow.forEach((value, c) => {
      const existing = existingRow?.maybeChild(column + c);
      const headerSource = existingRow ? existing ?? existingRow.lastChild : table.lastChild?.maybeChild(column + c);
      const cell = document.createElement(headerSource?.type.name === "tableHeader" ? "th" : "td");
      const width = (existing ?? table.firstChild?.maybeChild(column + c))?.attrs.colwidth;
      if (Array.isArray(width)) cell.setAttribute("colwidth", width.join(","));
      const literal = document.createElement("span");
      literal.style.whiteSpace = "pre-wrap";
      value.split("\n").forEach((line, index) => {
        if (index) literal.append(document.createElement("br"));
        literal.append(line);
      });
      cell.append(literal);
      htmlRow.append(cell);
    });
  });
  editor.pasteHTML(html.outerHTML, true);
  return true;
}

const onTheme = (listener: () => void) => { const watch = new MutationObserver(listener); watch.observe(document.documentElement, { attributeFilter: ["class"] }); return () => watch.disconnect(); };
const useDark = () => useSyncExternalStore(onTheme, () => document.documentElement.classList.contains("dark"));

export default function PageEditor({ content, editable, label, onChange, comments, uploadFile, outline = false, takeEarly }: {
  content: Block[]; editable: boolean; label: string;
  onChange?: (document: Block[]) => void;
  comments?: { api: CollabApi; pageId: string; userId: string; guest: boolean; members: Member[]; canComment: boolean; prepare: () => Promise<void>; onCreated: () => void; onOpenCount?: (count: number) => void };
  uploadFile?: (file: File) => Promise<string>;
  outline?: boolean;
  /** What was typed before the editor was there, and whether the keyboard is still in it. */
  takeEarly?: () => { text: string; focused: boolean } | null;
}) {
  const current = useRef({ onChange, comments, takeEarly }); current.current = { onChange, comments, takeEarly };
  const [ready, setReady] = useState(!comments), [error, setError] = useState(""), [saving, setSaving] = useState(false), [attempt, setAttempt] = useState(0);
  const hydrating = useRef(false);
  const [headings, setHeadings] = useState(() => pageHeadings(content));
  const [pasteHint, setPasteHint] = useState("");
  const dark = useDark();
  const pendingSelection = useRef<ReturnType<typeof captureCommentSelection> | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const commentFloatingOptions = useMemo(() => ({ useDismissProps: {
    // The autocomplete is portalled beside the native composer. Choosing one
    // of its options belongs to that draft, rather than an outside click.
    // The same holds for the menus and windows of a comment.
    outsidePress: (event: MouseEvent) => !event.composedPath().some(element => element instanceof HTMLElement && ((element.classList.contains("pw-inline-mention-options") && element.dataset.pageId === comments?.pageId) || element.matches(aboveComment))),
  } }), [comments?.pageId]);
  // Escape is for the menu or list in front first. The window itself listens below.
  const threadFloatingOptions = useMemo(() => ({ useDismissProps: { ...commentFloatingOptions.useDismissProps, escapeKey: false } }), [commentFloatingOptions]);
  const store = useMemo(() => comments ? new ServerThreadStore(comments.api, comments.pageId, new CommentAuth(comments.userId, comments.canComment)) : undefined, [comments?.api, comments?.pageId, comments?.userId]);
  if (store) (store.auth as CommentAuth).writable = !!comments?.canComment;
  const editor = useCreateBlockNote({ schema, domAttributes: { editor: { "aria-label": label } }, initialContent: content.length ? content as unknown as Partial[] : undefined, uploadFile: editable ? uploadFile : undefined,
    pasteHandler: ({ editor, event, defaultPasteHandler }) => {
      setPasteHint("");
      if (event.clipboardData && pasteTableTsv(editor, event.clipboardData, setPasteHint)) return true;
      return defaultPasteHandler();
    },
    extensions: store ? [CommentsExtension({ threadStore: store, schema: commentSchema, resolveUsers: async ids => ids.map(id => ({ id, username: store.rows.flatMap(thread => thread.messages).find(message => message.authorId === id)?.authorName ?? "Teammate", avatarUrl: "" })) })] : [],
  }, [store]);
  if (store) {
    store.getAnchor = async () => {
      pendingSelection.current = captureCommentSelection(editor);
      await current.current.comments?.prepare();
      return pendingSelection.current.anchor();
    };
    store.onError = failure => setError(failure instanceof Error ? failure.message : "Could not save the comment. Your draft is still open.");
    store.onSaving = setSaving;
    store.addThreadToDocument = async ({ threadId }) => {
      const range = pendingSelection.current?.range(); pendingSelection.current = null;
      if (range && range.from < range.to) editor.transact(transaction => {
        transaction.addMark(range.from, range.to, transaction.doc.type.schema.marks.comment.create({ threadId, orphan: false }));
      });
      setError(""); current.current.comments?.onCreated();
    };
  }
  useEffect(() => {
    if (!store) return;
    let active = true;
    const stop = store.subscribe(() => current.current.comments?.onOpenCount?.(store.rows.filter(thread => !thread.resolved).length));
    void store.reload().then(() => {
      if (!active) return;
      hydrating.current = true;
      hydrateAnchors(editor, store.rows, content);
      hydrating.current = false; setReady(true); setError("");
    }).catch(failure => { if (active) setError(failure instanceof Error ? failure.message : "Could not load comments."); });
    const refresh = () => { void store.reload().catch(failure => store.onError(failure)); };
    window.addEventListener(commentsChanged, refresh);
    return () => { active = false; stop(); window.removeEventListener(commentsChanged, refresh); };
  }, [store, editor, attempt]);
  useEffect(() => {
    if (!ready || !editable) return;
    const early = current.current.takeEarly?.();
    if (!early) return;
    const first = editor.document[0], blank = first.type === "paragraph" && !(first.content as unknown[]).length && !first.children.length;
    const blocks = early.text ? early.text.split("\n").map(text => ({ type: "paragraph" as const, content: text })) : [];
    const placed = !blocks.length ? [] : blank ? editor.replaceBlocks([first], blocks).insertedBlocks : editor.insertBlocks(blocks, first, "before");
    if (early.focused) { editor.focus(); if (placed.length) editor.setTextCursorPosition(placed.at(-1)!, "end"); else editor.setTextCursorPosition(first, "start"); }
  }, [ready, editable, editor]);
  useEffect(() => {
    if (!comments || !root.current) return;
    return attachInlineMentionAutocomplete(root.current, comments.api, comments.pageId);
  }, [comments?.api, comments?.pageId]);
  useEffect(() => {
    // Wide tables scroll inside BlockNote's wrapper, so keyboard users need to reach that region.
    const element = root.current;
    if (!element) return;
    const labelTables = () => element.querySelectorAll<HTMLElement>(".tableWrapper:not([tabindex])").forEach(wrapper => {
      wrapper.tabIndex = 0; wrapper.setAttribute("role", "region"); wrapper.setAttribute("aria-label", "Table");
    });
    labelTables();
    const observer = new MutationObserver(labelTables);
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    // While reading, an attached file opens with a click or Enter. While writing, its own toolbar does that.
    const element = root.current;
    if (!element || (editable && ready)) return;
    const files = () => element.querySelectorAll<HTMLElement>('[data-content-type="file"] .bn-file-name-with-icon');
    const mark = () => files().forEach(file => { if (file.getAttribute("role") !== "link") { file.setAttribute("role", "link"); file.tabIndex = 0; } });
    const open = (event: Event) => {
      const file = (event.target as HTMLElement).closest<HTMLElement>('.bn-file-name-with-icon[role="link"]');
      if (!file || (event instanceof KeyboardEvent && event.key !== "Enter")) return;
      const id = file.closest<HTMLElement>("[data-id]")?.dataset.id, block = id ? editor.getBlock(id) : undefined, url = block?.type === "file" ? block.props.url : "";
      if (url) { event.preventDefault(); window.open(url, "_blank", "noopener"); }
    };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(element, { childList: true, subtree: true });
    element.addEventListener("click", open); element.addEventListener("keydown", open);
    return () => { observer.disconnect(); element.removeEventListener("click", open); element.removeEventListener("keydown", open); files().forEach(file => { file.removeAttribute("role"); file.removeAttribute("tabindex"); }); };
  }, [editor, editable, ready]);
  return <div ref={root} className="pw-editor" data-saving-comment={saving || undefined} aria-label={label}
    onKeyDown={() => { if (pasteHint) setPasteHint(""); }}
    onBlur={event => { if (pasteHint && !event.currentTarget.contains(event.relatedTarget)) setPasteHint(""); }}>
    {outline && <PageOutline headings={headings} onJump={id => {
      const target = Array.from(editor.domElement?.querySelectorAll<HTMLElement>("[data-id]") ?? []).find(element => element.dataset.id === id);
      if (!target) return;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center", behavior: "smooth" });
    }}/>}
    {error && <Problem retry={ready ? undefined : () => setAttempt(value => value + 1)}>{error}</Problem>}
    <div role="status" className={pasteHint ? "pw-table-paste-hint" : undefined}>{pasteHint}</div>
    <BlockNoteView editor={editor} shadCNComponents={editorParts} editable={editable && ready} theme={dark ? "dark" : "light"} formattingToolbar={false} linkToolbar={false} sideMenu={false} comments={false} onChange={() => { if (ready && !hydrating.current) { const document = documentWithAnchors(editor); if (outline) setHeadings(pageHeadings(document)); current.current.onChange?.(document); } }}>
      {editable && ready && <EditorSideMenu/>}
      <PageEditorToolbars editable={editable && ready} canComment={!!comments?.canComment}/>
      {comments?.canComment && <><FloatingComposerController floatingUIOptions={commentFloatingOptions}/><CommentWindowContext value={{ store: store!, talk: comments, close: () => { editor.getExtension(CommentsExtension)?.selectThread(undefined); editor.focus(); } }}><FloatingThreadController floatingUIOptions={threadFloatingOptions} floatingThread={CommentWindow}/></CommentWindowContext></>}
    </BlockNoteView>
  </div>;
}

// The menu for the text style starts at the left edge of its button, like every other menu here. The editor's own is centered below it.
const TextStyleMenu = (props: ComponentProps<typeof ShadCNDefaultComponents.Select.SelectContent>) => <ShadCNDefaultComponents.Select.SelectContent {...props} align="start"/>;
// What opens from a comment lies above it, and pressing there does not close it.
const aboveComment = '[data-radix-popper-content-wrapper], .pw-mention-options, [data-icon-window], [role="alertdialog"], [data-slot$="-overlay"]';
const CommentWindowContext = createContext<{ store: ServerThreadStore; talk: Talk; close: () => void } | null>(null);
/** The conversation beside the marked words. A reply that is not sent yet stays when it closes. */
function CommentWindow({ thread }: { thread: { id: string } }) {
  const { store, talk, close } = useContext(CommentWindowContext)!, row = store.rows.find(item => item.id === thread.id), latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    // Whatever lies above has marked the key as used by now. The page's own text always does, without using it.
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.isComposing && (!event.defaultPrevented || (event.target instanceof Element && event.target.closest(".bn-editor")))) { event.preventDefault(); latest.current(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return row ? <div className="bn-thread pw-comment-window"><CommentThread thread={row} talk={talk} answering/></div> : null;
}
const editorParts = { Select: { ...ShadCNDefaultComponents.Select, SelectContent: TextStyleMenu } };

function attachInlineMentionAutocomplete(root: HTMLElement, api: CollabApi, pageId: string) {
  const popup = document.createElement("div");
  popup.className = "pw-inline-mention-options";
  popup.dataset.pageId = pageId;
  popup.setAttribute("role", "listbox");
  popup.setAttribute("aria-label", "Mention a workspace member");
  let target: HTMLElement | null = null;
  let members: MentionMember[] = [];
  let active = 0;
  let requestId = 0;
  let visible = false;
  const popupId = `pw-inline-mentions-${Math.random().toString(36).slice(2)}`;
  popup.id = popupId;

  function caretRect(element: HTMLElement) {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !element.contains(selection.anchorNode)) return element.getBoundingClientRect();
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return rect.width || rect.height ? rect : element.getBoundingClientRect();
  }
  function position() {
    if (!target || !visible) return;
    const rect = caretRect(target);
    const width = Math.min(320, window.innerWidth - 24);
    popup.style.width = `${width}px`;
    popup.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))}px`;
    const below = rect.bottom + 6;
    popup.style.top = `${below + 240 > window.innerHeight ? Math.max(12, rect.top - 246) : below}px`;
  }
  function dismiss() {
    visible = false; members = []; requestId++;
    popup.remove();
    if (target) { target.setAttribute("aria-expanded", "false"); target.removeAttribute("aria-controls"); target.removeAttribute("aria-activedescendant"); }
    target = null;
  }
  function choose(member: MentionMember) {
    if (!target) return;
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const caret = selection.getRangeAt(0).cloneRange();
    caret.collapse(true);
    const prefix = caret.cloneRange();
    prefix.selectNodeContents(target);
    prefix.setEnd(caret.startContainer, caret.startOffset);
    const before = prefix.toString();
    const mention = mentionQueryAt(before, before.length);
    if (!mention) { dismiss(); return; }
    const startOffset = mention.start;
    const endOffset = mention.end;
    const locate = (offset: number) => {
      const walker = document.createTreeWalker(target!, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode() as Text | null;
      let remaining = offset;
      while (node) {
        if (remaining <= node.data.length) return { node, offset: remaining };
        remaining -= node.data.length;
        node = walker.nextNode() as Text | null;
      }
      const last = target!.lastChild;
      return last?.nodeType === Node.TEXT_NODE ? { node: last as Text, offset: (last.textContent ?? "").length } : null;
    };
    const start = locate(startOffset), end = locate(endOffset);
    if (!start || !end) { dismiss(); return; }
    const range = document.createRange();
    range.setStart(start.node, start.offset); range.setEnd(end.node, end.offset);
    range.deleteContents();
    const token = document.createTextNode(`@${member.email}`);
    range.insertNode(token);
    range.setStartAfter(token); range.collapse(true);
    selection.removeAllRanges(); selection.addRange(range);
    target.focus();
    target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: `@${member.email}` }));
    dismiss();
  }
  function render() {
    popup.replaceChildren(...members.map((member, index) => {
      const option = document.createElement("button");
      option.id = `${popupId}-${index}`;
      option.type = "button"; option.setAttribute("role", "option"); option.setAttribute("aria-selected", String(index === active));
      const name = document.createElement("strong"), email = document.createElement("span");
      name.textContent = member.name; email.textContent = member.email;
      option.append(name, email);
      option.addEventListener("pointerdown", event => { event.preventDefault(); event.stopPropagation(); });
      option.addEventListener("click", () => choose(member));
      return option;
    }));
    if (members.length) {
      visible = true;
      if (!popup.isConnected) document.body.append(popup);
      target?.setAttribute("aria-expanded", "true"); target?.setAttribute("aria-controls", popupId); target?.setAttribute("aria-activedescendant", `${popupId}-${active}`);
      position();
    } else dismiss();
  }
  async function update(element: HTMLElement) {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !element.contains(selection.anchorNode)) { dismiss(); return; }
    const caret = selection.getRangeAt(0).cloneRange(); caret.collapse(true);
    const prefix = caret.cloneRange(); prefix.selectNodeContents(element); prefix.setEnd(caret.startContainer, caret.startOffset);
    const before = prefix.toString();
    const match = mentionQueryAt(before, before.length);
    if (!match?.query) { dismiss(); return; }
    target = element;
    const currentRequest = ++requestId;
    try {
      const result = await api.mentionMembers(pageId, match.query);
      if (currentRequest !== requestId || target !== element) return;
      members = result.members; active = 0; render();
    } catch { if (currentRequest === requestId) dismiss(); }
  }
  function onInput(event: Event) { const element = event.currentTarget as HTMLElement; void update(element); }
  function onKeyDown(event: KeyboardEvent) {
    const disposition = mentionSuggestionKeyDisposition(event.key, target === event.currentTarget && visible && members.length > 0);
    if (disposition === "submit") return;
    if (disposition === "select") {
      if (target !== event.currentTarget || !members.length) return;
      event.preventDefault(); event.stopImmediatePropagation(); choose(members[active]);
      return;
    }
    if (target !== event.currentTarget || !members.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault(); event.stopImmediatePropagation(); active = (active + (event.key === "ArrowDown" ? 1 : members.length - 1)) % members.length; render();
    } else if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); dismiss(); }
  }
  function onDocumentPointerDown(event: PointerEvent) {
    const inside = isInsideMentionPickerOrComposer(event.composedPath(), event.target, popup, target, (surface, pointerTarget) => surface instanceof Node && pointerTarget instanceof Node && surface.contains(pointerTarget));
    if (visible && !inside) dismiss();
  }
  function attach() {
    root.querySelectorAll<HTMLElement>('.bn-comment-editor[contenteditable="true"], .bn-comment-editor [contenteditable="true"]').forEach(element => {
      if (element.dataset.mentionAutocomplete) return;
      element.dataset.mentionAutocomplete = "true";
      element.setAttribute("aria-autocomplete", "list"); element.setAttribute("aria-expanded", "false");
      element.addEventListener("input", onInput); element.addEventListener("keydown", onKeyDown, true);
    });
  }
  const observer = new MutationObserver(attach);
  observer.observe(root, { childList: true, subtree: true });
  attach();
  const reposition = () => position();
  window.addEventListener("resize", reposition); window.addEventListener("scroll", reposition, true);
  document.addEventListener("pointerdown", onDocumentPointerDown);
  return () => {
    observer.disconnect(); dismiss(); window.removeEventListener("resize", reposition); window.removeEventListener("scroll", reposition, true);
    document.removeEventListener("pointerdown", onDocumentPointerDown);
    root.querySelectorAll<HTMLElement>("[data-mention-autocomplete]").forEach(element => {
      element.removeEventListener("input", onInput); element.removeEventListener("keydown", onKeyDown, true); delete element.dataset.mentionAutocomplete;
      element.removeAttribute("aria-autocomplete"); element.removeAttribute("aria-expanded");
    });
  };
}
