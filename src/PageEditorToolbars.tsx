import { isTableCellSelection, type BlockNoteEditor } from "@blocknote/core";
import { ShowSelectionExtension } from "@blocknote/core/extensions";
import {
  AddCommentButton, DeleteLinkButton, FormattingToolbar, FormattingToolbarController, getFormattingToolbarItems,
  LinkToolbar, LinkToolbarController, OpenLinkButton, useBlockNoteEditor, useComponentsContext, useEditorDOMElement,
  useEditorState, useExtension, type LinkToolbarProps,
} from "@blocknote/react";
import { Link2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { safeLink } from "../server/link-url.ts";
import { Button } from "./components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./components/ui/dialog";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";

type Range = { from: number; to: number };
type EditorState = BlockNoteEditor["prosemirrorState"];
type LinkDraft = {
  range: Range;
  doc: EditorState["doc"];
  href: string;
  text?: string;
};

function editorLink(value: string) {
  const href = value.trim();
  if (href.startsWith("/")) return safeLink(href);
  if (/^mailto:/i.test(href)) return safeLink(href);
  if (/^https?:\/\/[^/\s\\][^\s\\]*$/i.test(href)) return safeLink(href);
  // Keep the editor's HTTPS shortcut for a bare hostname.
  if (/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?|[^\s/:?#\\]+\.[^\s/:?#\\]+)(?::\d+)?(?:[/?#][^\s\\]*)?$/i.test(href)) {
    return safeLink(`https://${href}`);
  }
}

function selectedRange(editor: BlockNoteEditor): Range | undefined {
  const { selection } = editor.prosemirrorState;
  if (editor.isEditable && !selection.empty && !isTableCellSelection(selection) && editor.getSelectedText().trim()) {
    return { from: selection.from, to: selection.to };
  }
}

function CreatePageLinkButton({ onOpen }: { onOpen: () => boolean }) {
  const editor = useBlockNoteEditor();
  const components = useComponentsContext()!;
  const available = useEditorState({ editor, selector: ({ editor }) => !!selectedRange(editor) });
  return available ? <components.FormattingToolbar.Button className="bn-button" label="Create link" mainTooltip="Create link"
    icon={<Link2 size={16}/>} onClick={onOpen}/> : null;
}

export function PageEditorToolbars({ editable, canComment }: { editable: boolean; canComment: boolean }) {
  const editor = useBlockNoteEditor();
  const editorElement = useEditorDOMElement();
  const { showSelection } = useExtension(ShowSelectionExtension);
  const [draft, setDraft] = useState<LinkDraft>();
  const [error, setError] = useState("");
  const returnSelection = useRef<{ doc: EditorState["doc"]; bookmark: ReturnType<EditorState["selection"]["getBookmark"]> }>(null);
  const linkOpen = editable && !!draft;

  const open = useCallback((range: Range, href: string, text?: string) => {
    const { doc, selection } = editor.prosemirrorState;
    returnSelection.current = { doc, bookmark: selection.getBookmark() };
    setError("");
    setDraft({ range, href, text, doc });
  }, [editor]);

  const openForSelection = useCallback(() => {
    const range = selectedRange(editor);
    if (!range) return false;
    const existing = editor.getLinkMarkAtPos(range.from);
    if (existing && existing.from <= range.from && existing.to >= range.to) {
      open(existing, existing.href, existing.text);
    } else {
      open(range, "");
    }
    return true;
  }, [editor, open]);

  useEffect(() => {
    if (!editable || !editorElement) return;
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && openForSelection()) {
        event.preventDefault();
      }
    };
    editorElement.addEventListener("keydown", shortcut);
    return () => editorElement.removeEventListener("keydown", shortcut);
  }, [editable, editorElement, openForSelection]);

  useEffect(() => {
    showSelection(linkOpen, "page-link");
    return () => showSelection(false, "page-link");
  }, [linkOpen, showSelection]);

  const formattingToolbar = useCallback(() => <FormattingToolbar>
    {editable ? getFormattingToolbarItems().map(item => {
      if (item.key === "createLinkButton") return <CreatePageLinkButton key={item.key} onOpen={openForSelection}/>;
      return canComment || item.key !== "addCommentButton" ? item : null;
    }) : <AddCommentButton/>}
  </FormattingToolbar>, [editable, canComment, openForSelection]);

  const linkToolbar = useCallback((props: LinkToolbarProps) => <LinkToolbar {...props}>
    <EditPageLinkButton onOpen={() => {
      open(props.range, props.url, props.text);
      props.setToolbarOpen?.(false);
    }}/>
    <OpenLinkButton url={props.url}/>
    <DeleteLinkButton range={props.range} setToolbarOpen={props.setToolbarOpen}/>
  </LinkToolbar>, [open]);

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !editor.isEditable) return;
    const href = editorLink(draft.href);
    if (!href) {
      setError("Enter a valid web address, mailto link, or path starting with /.");
      return;
    }
    if (draft.text !== undefined && !draft.text.trim()) {
      setError("Enter text for the link.");
      return;
    }
    // The modal owns focus. Apply to the captured range, never to the live selection.
    if (draft.doc !== editor.prosemirrorState.doc) {
      setError("The page changed. Close this dialog and select the text again.");
      return;
    }
    editor.transact(transaction => {
      const { from, to } = draft.range;
      let end = to;
      if (draft.text !== undefined && draft.text !== transaction.doc.textBetween(from, to)) {
        transaction.insertText(draft.text, from, to);
        end = from + draft.text.length;
      }
      transaction.addMark(from, end, transaction.doc.type.schema.mark("link", { href }));
      const previous = returnSelection.current;
      if (previous) returnSelection.current = { doc: transaction.doc, bookmark: previous.bookmark.map(transaction.mapping) };
    });
    setDraft(undefined);
  }

  function restoreEditorFocus(event: Event) {
    event.preventDefault();
    const previous = returnSelection.current;
    returnSelection.current = null;
    if (previous?.doc === editor.prosemirrorState.doc) {
      editor.transact(transaction => transaction.setSelection(previous.bookmark.resolve(transaction.doc)));
    }
    editor.focus();
  }

  return <>
    {(editable || canComment) && <FormattingToolbarController formattingToolbar={formattingToolbar}/>}
    {editable && <LinkToolbarController linkToolbar={linkToolbar}/>}
    <Dialog open={linkOpen} onOpenChange={open => { if (!open) setDraft(undefined); }}>
      {draft && <DialogContent onCloseAutoFocus={restoreEditorFocus}>
        <DialogTitle>{draft.text === undefined ? "Create link" : "Edit link"}</DialogTitle>
        <DialogDescription>Set the destination for this link.</DialogDescription>
        <form className="grid gap-3" onSubmit={apply}>
          <label className="grid gap-2">
            <span className="text-sm font-medium">Link URL</span>
            <Input value={draft.href} onChange={event => setDraft({ ...draft, href: event.target.value })}/>
          </label>
          {draft.text !== undefined && <Label className="grid gap-2">
            Link text
            <Input value={draft.text} onChange={event => setDraft({ ...draft, text: event.target.value })}/>
          </Label>}
          {error && <p role="alert" className="text-sm">{error}</p>}
          <Button type="submit" className="justify-self-end">Apply link</Button>
        </form>
      </DialogContent>}
    </Dialog>
  </>;
}

function EditPageLinkButton({ onOpen }: { onOpen: () => void }) {
  const components = useComponentsContext()!;
  return <components.LinkToolbar.Button className="bn-button" mainTooltip="Edit" onClick={onOpen}>Edit link</components.LinkToolbar.Button>;
}
