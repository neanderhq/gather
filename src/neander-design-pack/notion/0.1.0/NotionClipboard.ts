const blockTypes = ['text','heading1','heading2','heading3','todo','bullet','numbered','quote','callout','code','divider','simple-table','columns','toggle','group','image','video','audio','file','bookmark','equation','embed','page','database','linked-database','synced','toc'] as const;
type ClipboardBlockType = typeof blockTypes[number];
type ClipboardBlock = {
  id: string;
  type: ClipboardBlockType;
  text: string;
  url?: string;
  embed?: never;
  children?: ClipboardBlock[];
  columnBlocks?: ClipboardBlock[][];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readBlocks(value: unknown): ClipboardBlock[] {
  if (!Array.isArray(value)) throw new Error('Invalid clipboard blocks');
  return value.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.text !== 'string' ||
        !blockTypes.some(type => type === entry.type)) throw new Error('Invalid clipboard block');

    const {embed, children, columnBlocks, ...block} = entry;
    const next = block as ClipboardBlock;
    if (next.type === 'embed') {
      if (block.url !== undefined && typeof block.url !== 'string') throw new Error('Invalid embed URL');
      if (embed !== undefined && (!isRecord(embed) || typeof embed.src !== 'string')) throw new Error('Invalid embed payload');
      // A copied frame source is only a candidate URL for the host resolver.
      next.url ||= isRecord(embed) && typeof embed.src === 'string' ? embed.src : undefined;
    }
    if (children !== undefined) next.children = readBlocks(children);
    if (columnBlocks !== undefined) {
      if (!Array.isArray(columnBlocks)) throw new Error('Invalid clipboard columns');
      next.columnBlocks = columnBlocks.map(readBlocks);
    }
    return next;
  });
}

export function readNotionClipboard(raw: string): ClipboardBlock[] {
  return readBlocks(JSON.parse(raw));
}
