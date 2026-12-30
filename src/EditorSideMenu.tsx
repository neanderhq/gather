import { SideMenuExtension } from "@blocknote/core/extensions";
import { SideMenuController, useBlockNoteEditor, useExtensionState } from "@blocknote/react";
import { useMemo } from "react";

/** How far the buttons beside a block sit from its top: their middle on the middle of its first line of text.
 *  Blocks without a line of text (picture, file, table, code) have them just below their top edge. Read from the page, so it holds for every size. */
export function sideMenuOffset(block: Element, menuHeight: number) {
  const content = block.querySelector<HTMLElement>(".bn-block-content");
  if (!content) return 0;
  const top = block.getBoundingClientRect().top, line = content.dataset.contentType === "codeBlock" ? null : content.querySelector<HTMLElement>(".bn-inline-content:not(table *)");
  if (line) {
    const style = getComputedStyle(line), height = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5;
    return line.getBoundingClientRect().top - top + parseFloat(style.paddingTop) + (height - menuHeight) / 2;
  }
  const seen = content.querySelector("table, pre, [class*='file-block-content']") ?? content;
  // The buttons are 24 px high in the middle of the menu, 4 px below the edge.
  return seen.getBoundingClientRect().top - top + 4 - (menuHeight - 24) / 2;
}

/** The add and drag buttons beside the block under the pointer. The editor's own places are fixed numbers for its own text sizes. */
export function EditorSideMenu() {
  const editor = useBlockNoteEditor();
  const kind = useExtensionState(SideMenuExtension, { editor, selector: state => state?.block && `${state.block.id} ${state.block.type} ${"level" in state.block.props ? state.block.props.level : ""}` });
  const options = useMemo(() => ({ useFloatingOptions: { middleware: [{
    name: "firstLine", options: kind,
    fn({ y, rects, elements }: { y: number; rects: { floating: { height: number } }; elements: { reference: unknown } }) {
      const block = elements.reference instanceof Element ? elements.reference : (elements.reference as { contextElement?: Element }).contextElement;
      return block ? { y: y + sideMenuOffset(block, rects.floating.height) } : {};
    },
  }] } }), [kind]);
  return <SideMenuController floatingUIOptions={options}/>;
}
