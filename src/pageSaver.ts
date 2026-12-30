import { ApiError, sessionRestored } from "./api.ts";
import { ConflictError, type Block, type Conflict, type PageDetail, type PagesApi } from "./pagesApi.ts";

// Title and text of one open page are saved together, about a second after typing stops. "Saved" means both are.
// The saver lives outside the page view: leaving the page, losing the connection or an ended session never drops
// what was typed. It is kept until the server has it, and opening the page again shows it.
export type SaveState = "saved" | "pending" | "saving" | "error" | "conflict";
export type SaverSnapshot = { state: SaveState; error: string; retrying: boolean; title: string; savedTitle: string; conflict: Conflict | null };
type SaveApi = Pick<PagesApi, "save" | "rename">;
type Options = { delay?: number; minimum?: number; retryAfter?: number[]; onTitle?: (title: string) => void; onSaved?: () => void };

const text = (error: unknown) => error instanceof Error ? error.message : "Your changes could not be saved.";
const temporary = (error: unknown) => !(error instanceof ApiError) || error.status === 0 || error.status === 429 || error.status >= 500;

export class PageSaver {
  readonly pageId: string;
  revision: number;
  content: Block[];
  onTitle?: (title: string) => void;
  onSaved?: () => void;
  private api: SaveApi;
  private delay: number; private minimum: number; private retryAfter: number[];
  private snapshot: SaverSnapshot;
  private textChanged = false;
  private running: Promise<void> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private listeners = new Set<() => void>();

  constructor(api: SaveApi, page: Pick<PageDetail, "id" | "title" | "revision" | "content">, options: Options = {}) {
    this.api = api; this.pageId = page.id; this.revision = page.revision; this.content = page.content;
    this.delay = options.delay ?? 1000; this.minimum = options.minimum ?? 300; this.retryAfter = options.retryAfter ?? [3000, 10_000, 30_000];
    this.onTitle = options.onTitle; this.onSaved = options.onSaved;
    this.snapshot = { state: "saved", error: "", retrying: false, title: page.title, savedTitle: page.title, conflict: null };
  }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = () => this.snapshot;
  private set(patch: Partial<SaverSnapshot>) { this.snapshot = { ...this.snapshot, ...patch }; for (const listener of [...this.listeners]) listener(); }
  private get titleChanged() { return this.snapshot.title.trim() !== this.snapshot.savedTitle; }
  get unsaved() { return this.textChanged || this.titleChanged || !!this.running || !!this.snapshot.conflict; }
  get watched() { return this.listeners.size > 0; }

  editText(content: Block[]) {
    if (this.snapshot.conflict) return;
    this.content = content; this.textChanged = true; this.later();
  }
  editTitle(title: string) {
    const changed = title.trim() !== this.snapshot.savedTitle;
    this.set({ title, ...(changed && this.snapshot.state === "saved" ? { state: "pending" as const } : {}) });
    if (changed) this.later();
    else if (!this.textChanged && !this.running && !this.snapshot.conflict) { clearTimeout(this.timer); this.set({ state: "saved", error: "", retrying: false }); }
  }
  private later(wait = this.delay) {
    if (!this.running && !this.snapshot.conflict && this.snapshot.state !== "error") this.set({ state: "pending" });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.save(), wait);
  }

  /** Saves what is waiting now. Resolves when nothing is on its way any more; ask `unsaved` for the result. */
  async save(): Promise<void> {
    clearTimeout(this.timer);
    if (this.running) { await this.running; return this.textChanged || this.titleChanged ? this.attempt() : undefined; }
    return this.attempt();
  }
  private attempt() {
    clearTimeout(this.timer);
    if (this.running) return this.running;
    if (!this.titleChanged && (!this.textChanged || this.snapshot.conflict)) return Promise.resolve();
    this.running = this.send().finally(() => { this.running = undefined; this.settle(); });
    return this.running;
  }
  private async send() {
    const started = Date.now();
    if (!this.snapshot.conflict) this.set({ state: "saving" });
    try {
      if (this.titleChanged) {
        const title = this.snapshot.title.trim();
        await this.api.rename(this.pageId, title);
        this.set({ savedTitle: title }); this.onTitle?.(title);
      }
      if (this.textChanged && !this.snapshot.conflict) {
        this.textChanged = false;
        try { this.revision = (await this.api.save(this.pageId, this.content, this.revision)).revision; }
        catch (failure) {
          if (!(failure instanceof ConflictError)) { this.textChanged = true; throw failure; }
          this.set({ conflict: { ...failure.conflict, yours: { baseRevision: failure.conflict.yours.baseRevision, content: this.content } } });
        }
      }
      // Keep "Saving…" on screen long enough to notice, even when the server answers instantly.
      const wait = this.minimum - (Date.now() - started);
      if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
      this.failures = 0;
      this.set({ error: "", retrying: false });
    } catch (failure) {
      const again = temporary(failure);
      this.set({ state: "error", error: text(failure), retrying: again });
      if (again) this.timer = setTimeout(() => void this.save(), this.retryAfter[Math.min(this.failures++, this.retryAfter.length - 1)]);
    }
  }
  private settle() {
    if (this.snapshot.error) { this.set({ state: this.snapshot.conflict ? "conflict" : "error" }); return; }
    if (this.snapshot.conflict) { this.textChanged = false; this.set({ state: "conflict" }); if (this.titleChanged) this.later(); return; }
    if (this.textChanged || this.titleChanged) { this.set({ state: "pending" }); this.later(); return; }
    this.set({ state: "saved" }); this.onSaved?.();
  }

  /** No more attempts to save. */
  stop() { clearTimeout(this.timer); this.textChanged = false; this.set({ title: this.snapshot.savedTitle, conflict: null, error: "", retrying: false, state: "saved" }); }
  /** The page was given another title elsewhere, for example in the page list. */
  renamed(title: string) { this.set(this.titleChanged ? { savedTitle: title } : { title, savedTitle: title }); }
  /** Continue from a version the server already has. */
  replace(revision: number, content: Block[]) {
    clearTimeout(this.timer);
    this.revision = revision; this.content = content; this.textChanged = false; this.failures = 0;
    this.set({ conflict: null, error: "", retrying: false, state: this.titleChanged ? "pending" : "saved" });
    if (this.titleChanged) this.later();
  }
  /** Explicit choice in the conflict panel: save my version on top of the newest one shown there. */
  async overwrite() {
    const conflict = this.snapshot.conflict;
    if (!conflict) return;
    try { this.replace((await this.api.save(this.pageId, conflict.yours.content, conflict.current.revision)).revision, conflict.yours.content); }
    catch (failure) {
      if (failure instanceof ConflictError) this.set({ conflict: { ...failure.conflict, yours: { baseRevision: failure.conflict.current.revision, content: conflict.yours.content } } });
      throw failure;
    }
  }
}

const savers = new Map<string, PageSaver>();
const waiting = () => [...savers.values()].filter(saver => saver.unsaved);
/** What someone typed on this page and the server does not have yet, or a fresh start. */
export const waitingSaver = (key: string) => { const saver = savers.get(key); return saver?.unsaved ? saver : undefined; };
export const openSaver = (key: string) => savers.get(key);
export function keepSaver(key: string, saver: PageSaver) {
  savers.set(key, saver);
  return () => {
    void saver.save();
    const forget = () => { if (!saver.unsaved && !saver.watched && savers.get(key) === saver) savers.delete(key); };
    saver.onSaved = forget; queueMicrotask(forget);
  };
}
export const hasUnsavedPages = () => waiting().length > 0;
/** True when the server has everything. */
export async function saveAllPages() { await Promise.all(waiting().map(saver => saver.save())); return !hasUnsavedPages(); }
/** Words for a workspace this person can no longer reach. They can never be saved, so they are handed back as text and let go. */
export function takeUnsaved(companyId: string) {
  const words: string[] = [];
  for (const [key, saver] of savers) {
    if (!key.startsWith(`${companyId}:`)) continue;
    if (saver.unsaved) words.push([saver.getSnapshot().title, ...blockWords(saver.content)].filter(Boolean).join("\n"));
    saver.stop(); savers.delete(key);
  }
  return words.join("\n\n");
}
function blockWords(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(blockWords);
  if (!value || typeof value !== "object") return [];
  const { content, children } = value as { content?: unknown; children?: unknown };
  const inline = Array.isArray(content) ? content.map(part => (part as { text?: unknown }).text ?? ((part as { content?: { text?: string }[] }).content ?? []).map(item => item.text ?? "").join("")).join("") : "";
  return [...(inline ? [inline] : []), ...blockWords(children)];
}
export function forgetPages() { savers.clear(); }

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", event => { if (hasUnsavedPages()) event.preventDefault(); });
  window.addEventListener("online", () => void saveAllPages());
  window.addEventListener(sessionRestored, () => void saveAllPages());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void saveAllPages(); });
}
