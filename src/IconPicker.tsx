import { memo, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Car, Clock3, Flag, Hand, Leaf, Lightbulb, Shapes, Shuffle, Smile, Trophy, Utensils, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs } from "@/components/ui/tabs";
import { iconColors, iconNames, readIcon, type IconColor } from "../server/page-icon.ts";
import { PageIcon } from "./page-icon";
import { LoadingRows, SegmentTabs, tapIcon } from "./shell";
import { Problem } from "./controls";

// The list of emojis is part of the app and loads the first time somebody opens the window.
type Data = Awaited<ReturnType<typeof loadEmojis>>;
type Emoji = Data["emojis"][number];
type Tone = "none" | keyof NonNullable<Emoji["skins"]>;
let loaded: Promise<Data> | undefined;
async function loadEmojis() {
  const source = await import("@blocknote/core/emoji-data"), data = await source.loadFrimousseData("en");
  // Newer ones are empty boxes on computers that are a few years old.
  return { categories: data.categories, emojis: data.emojis.filter(item => item.version <= 15.1), search: source.searchEmojis };
}
const emojis = () => loaded ??= loadEmojis().catch(failure => { loaded = undefined; throw failure; });

const tones: [Tone, string][] = [["none", "Yellow"], ["light", "Light"], ["medium-light", "Medium light"], ["medium", "Medium"], ["medium-dark", "Medium dark"], ["dark", "Dark"]];
const signs: LucideIcon[] = [Smile, Hand, Leaf, Utensils, Car, Trophy, Lightbulb, Shapes, Flag];
/** Other words people look for. */
const alike: Record<string, string> = { file: "page document", notebook: "notes", library: "books shelf", checklist: "todo tasks done", clock: "time", pencil: "write edit", quote: "text", newspaper: "news", home: "house", building: "office company", store: "shop", factory: "production", school: "learning education", users: "people team group", user: "person", handshake: "deal partner", message: "chat", megaphone: "announcement marketing", mail: "email letter", "life-buoy": "help support", target: "goal", trophy: "win", award: "prize", smile: "happy face", sparkles: "new magic", rocket: "launch start", zap: "fast energy", flame: "fire hot", lightbulb: "idea", puzzle: "part plugin", pin: "place location", chart: "numbers report", trend: "growth sales", pie: "share report", wallet: "money", card: "payment money", cart: "shop buy", tag: "price label", gift: "present", briefcase: "work job", scale: "law legal", shield: "security", lock: "private", bell: "alert", settings: "gear", wrench: "tool repair", hammer: "tool build", code: "developer", terminal: "developer", database: "data", laptop: "computer", smartphone: "phone", package: "box product", truck: "delivery", plane: "travel flight", globe: "world web", palette: "design color", image: "picture photo", film: "video movie", gamepad: "game play", coffee: "drink break", utensils: "food lunch", leaf: "nature green", flask: "science test", stethoscope: "health doctor" };
const words = (name: string) => name.replaceAll("-", " ");

type Memory = { recent: string[]; tone: Tone };
const memoryKey = (userId: string) => `wiki-icons:${userId}`;
function remember(userId: string): Memory {
  try { const value = JSON.parse(localStorage.getItem(memoryKey(userId)) ?? "") as Partial<Memory>; return { recent: Array.isArray(value.recent) ? value.recent.filter(item => typeof item === "string") : [], tone: tones.some(([tone]) => tone === value.tone) ? value.tone! : "none" }; }
  catch { return { recent: [], tone: "none" }; }
}

type Choice = { value: string; label: string };
type Group = { key: string; label: string; sign: LucideIcon; items: Choice[] };
const Cell = memo(({ id, item, chosen, pick }: { id: string; item: Choice; chosen: boolean; pick: (value: string) => void }) =>
  <button type="button" role="option" tabIndex={-1} id={id} data-icon-choice={item.value} data-hint={item.label} aria-label={item.label} aria-selected={chosen} onClick={() => pick(item.value)}><PageIcon icon={item.value}/></button>);

function Choices({ icon, userId, onlyEmojis = false, onChoose }: { icon: string | null; userId: string; onlyEmojis?: boolean; onChoose: (icon: string | null) => void }) {
  const own = readIcon(icon), id = useId();
  const [tab, setTab] = useState(own && "name" in own ? "icons" : "emoji"), [query, setQuery] = useState(""), [color, setColor] = useState<IconColor>(own && "name" in own ? own.color : "gray");
  const [memory, setMemory] = useState(() => remember(userId)), [data, setData] = useState<Data | null>(null), [failed, setFailed] = useState(0), [attempt, setAttempt] = useState(0);
  const list = useRef<HTMLDivElement>(null), field = useRef<HTMLInputElement>(null), [active, setActive] = useState<string | null>(null), latest = useRef(onChoose);
  latest.current = onChoose;
  useEffect(() => { let here = true; emojis().then(value => { if (here) setData(value); }, () => { if (here) setFailed(value => value + 1); }); return () => { here = false; }; }, [attempt]);
  const keep = (next: Memory) => { setMemory(next); try { localStorage.setItem(memoryKey(userId), JSON.stringify(next)); } catch { /* It is only not remembered. */ } };
  const pick = useMemo(() => (value: string) => { const now = remember(userId); keep({ ...now, recent: [value, ...now.recent.filter(item => item !== value)].slice(0, 24) }); latest.current(value); }, [userId]);

  const groups = useMemo<Group[]>(() => {
    const asked = query.trim(), recent = memory.recent.filter(value => value.startsWith("icon:") === (tab === "icons")).slice(0, 16);
    if (tab === "icons") {
      const parts = asked.toLocaleLowerCase().split(/\s+/).filter(Boolean);
      const items = iconNames.filter(name => { const text = `${words(name)} ${alike[name] ?? ""}`; return parts.every(part => text.includes(part)); }).map(name => ({ value: `icon:${name}:${color}`, label: words(name) }));
      return [...(!asked && recent.length ? [{ key: "recent", label: "Recently used", sign: Clock3, items: recent.map(value => ({ value, label: words(value.split(":")[1]) })) }] : []), ...(items.length ? [{ key: "all", label: asked ? "Found" : "Icons", sign: Shapes, items }] : [])];
    }
    if (!data) return [];
    const choice = (item: Emoji) => ({ value: memory.tone !== "none" && item.skins?.[memory.tone] || item.emoji, label: item.label });
    if (asked) { const found = data.search(data.emojis, asked, "en").map(choice); return found.length ? [{ key: "found", label: "Found", sign: Smile, items: found }] : []; }
    const names = new Map(data.emojis.flatMap(item => [item.emoji, ...Object.values(item.skins ?? {})].map(value => [value.replaceAll("\uFE0F", ""), item.label])));
    return [...(recent.length ? [{ key: "recent", label: "Recently used", sign: Clock3, items: recent.map(value => ({ value, label: names.get(value.replaceAll("\uFE0F", "")) ?? "emoji" })) }] : []),
      ...data.categories.map((category, index) => ({ key: String(category.index), label: category.label, sign: signs[index] ?? Shapes, items: data.emojis.filter(item => item.category === category.index).map(choice) }))];
  }, [tab, query, color, data, memory]);

  const cells = () => [...list.current?.querySelectorAll<HTMLElement>("[role=option]") ?? []];
  const show = (cell?: HTMLElement) => { if (!cell) return; setActive(cell.id); cell.scrollIntoView({ block: "nearest" }); };
  useEffect(() => { list.current?.scrollTo({ top: 0 }); setActive(query.trim() ? cells()[0]?.id ?? null : null); }, [tab, query, data]);
  function onKeyDown(event: KeyboardEvent) {
    const all = cells(), at = all.findIndex(cell => cell.id === active);
    if (event.key === "Enter") { event.preventDefault(); if (at >= 0) all[at].click(); return; }
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key) || event.shiftKey || event.metaKey || event.altKey || event.ctrlKey || !all.length) return;
    const side = event.key === "ArrowLeft" || event.key === "ArrowRight";
    if (at < 0) { if (side) return; event.preventDefault(); show(all[0]); return; }
    event.preventDefault();
    if (side) return show(all[at + (event.key === "ArrowRight" ? 1 : -1)]);
    // The nearest one in the next row, also when a new category starts there.
    const from = all[at].getBoundingClientRect(), down = event.key === "ArrowDown", rest = down ? all.slice(at + 1) : all.slice(0, at).reverse();
    const first = rest.find(cell => { const top = cell.getBoundingClientRect().top; return down ? top > from.top + 4 : top < from.top - 4; });
    if (!first) return;
    const line = first.getBoundingClientRect().top, row = rest.filter(cell => Math.abs(cell.getBoundingClientRect().top - line) < 4);
    show(row.reduce((best, cell) => Math.abs(cell.getBoundingClientRect().left - from.left) < Math.abs(best.getBoundingClientRect().left - from.left) ? cell : best));
  }
  function random() {
    const all = tab === "icons" ? iconNames.map(name => `icon:${name}:${color}`) : (data?.emojis ?? []).filter(item => !item.countryFlag).map(item => item.emoji);
    if (all.length) pick(all[Math.floor(Math.random() * all.length)]);
  }
  const jump = (key: string) => { const box = list.current, part = box?.querySelector<HTMLElement>(`[data-icon-group="${key}"]`); if (box && part) box.scrollTop += part.getBoundingClientRect().top - box.getBoundingClientRect().top; };

  return <div data-icon-picker="" onKeyDown={onKeyDown}>
    {!onlyEmojis && <div data-icon-head=""><Tabs value={tab} onValueChange={value => { setTab(value); setQuery(""); field.current?.focus(); }}><SegmentTabs label="Kind of icon" items={[["emoji", "Emoji"], ["icons", "Icons"]]}/></Tabs>
      {icon && <Button type="button" variant="ghost" size="sm" onClick={() => onChoose(null)}>Remove</Button>}</div>}
    <div data-icon-tools="" data-alone={onlyEmojis || undefined}><Input ref={field} type="search" role="combobox" aria-expanded="true" aria-controls={id} aria-activedescendant={active ?? undefined} aria-label={tab === "icons" ? "Search icons" : "Search emojis"} placeholder={tab === "icons" ? "Search icons" : "Search emojis"} autoFocus autoComplete="off" value={query} onChange={event => setQuery(event.target.value)}/>
      {tab === "emoji" && <DropdownMenu modal={false}><DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon" className={tapIcon} aria-label="Skin tone"><span aria-hidden="true">{hand(memory.tone)}</span></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end"><DropdownMenuRadioGroup value={memory.tone} onValueChange={tone => keep({ ...memory, tone: tone as Tone })}>{tones.map(([tone, label]) => <DropdownMenuRadioItem key={tone} value={tone}><span aria-hidden="true">{hand(tone)}</span>{label}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup></DropdownMenuContent></DropdownMenu>}
      {!onlyEmojis && <Button type="button" variant="ghost" size="icon" className={tapIcon} aria-label="Random" onClick={random}><Shuffle aria-hidden="true"/></Button>}</div>
    {tab === "icons" && <div data-icon-colors="" role="radiogroup" aria-label="Color">{iconColors.map(name => <button key={name} type="button" role="radio" aria-checked={name === color} aria-label={name} data-icon-color={name} onClick={() => setColor(name)}/>)}</div>}
    <div ref={list} data-icon-list="" id={id} role="listbox" aria-label={tab === "icons" ? "Icons" : "Emojis"} tabIndex={-1}>
      {groups.map(group => <div key={group.key} role="group" aria-label={group.label} data-icon-group={group.key}><p aria-hidden="true">{group.label}</p><div data-icon-grid="">
        {group.items.map((item, index) => <Cell key={item.value} id={`${id}-${group.key}-${index}`} item={item} chosen={item.value === icon} pick={pick}/>)}</div></div>)}
      {tab === "emoji" && !data && (failed ? <Problem retry={() => { setFailed(0); setAttempt(value => value + 1); }}>The emojis could not be loaded.</Problem> : <LoadingRows rows={4} label="Loading emojis"/>)}
      {(tab === "icons" || data) && !groups.length && <p role="status" data-icon-none="">Nothing found for “{query.trim()}”.</p>}
    </div>
    {tab === "emoji" && !query.trim() && groups.length > 0 && <div data-icon-places="" role="group" aria-label="Categories">{groups.map(({ key, label, sign: Sign }) => <button key={key} type="button" aria-label={label} onClick={() => jump(key)}><Sign aria-hidden="true"/></button>)}</div>}
    {active && <style>{`[id="${active}"] { outline: 2px solid var(--focus-soft); outline-offset: -2px; background: var(--accent); }`}</style>}
  </div>;
}
const hand = (tone: Tone) => `✋${({ none: "", light: "🏻", "medium-light": "🏼", medium: "🏽", "medium-dark": "🏾", dark: "🏿" } as const)[tone]}`;

/** The window to choose a page's icon: beside its button, and from the bottom edge on a phone. */
export function IconPicker({ icon, userId, onChoose, children }: { icon: string | null; userId: string; onChoose: (icon: string | null) => void; /** The button that opens it. */ children: ReactNode }) {
  const [open, setOpen] = useState(false), [phone, setPhone] = useState(false);
  const change = (next: boolean) => { if (next) setPhone(matchMedia("(max-width: 767px)").matches); setOpen(next); };
  const choices = <Choices icon={icon} userId={userId} onChoose={value => { setOpen(false); if (value !== icon) onChoose(value); }}/>;
  return <><Popover open={open} onOpenChange={change}><PopoverTrigger asChild>{children}</PopoverTrigger>
      {!phone && <PopoverContent align="start" collisionPadding={12} aria-label="Page icon" data-icon-window="">{choices}</PopoverContent>}</Popover>
    {phone && <Dialog open={open} onOpenChange={change}><DialogContent data-motion="dialog" data-icon-window="" showCloseButton={false} aria-describedby={undefined}><DialogTitle className="sr-only">Page icon</DialogTitle>{choices}</DialogContent></Dialog>}</>;
}

const common: [string, string][] = [["👍", "Thumbs up"], ["❤️", "Heart"], ["😄", "Smile"], ["🎉", "Celebrate"], ["👀", "Looking"], ["✅", "Done"]];
/** A few emojis people react with, and all others behind "More". */
export function ReactionPicker({ userId, mine, onChoose, children }: { userId: string; /** What this person has chosen already. Choosing it again takes it back. */ mine: string[]; onChoose: (emoji: string, on: boolean) => void; children: ReactNode }) {
  const [shown, setShown] = useState<"few" | "all" | null>(null), more = useRef(false), phone = shown === "all" && matchMedia("(max-width: 767px)").matches;
  const close = (next: boolean) => setShown(next ? "few" : null);
  const pick = (emoji: string | null) => { setShown(null); if (emoji) onChoose(emoji, !mine.includes(emoji)); };
  const choices = <Choices icon={null} onlyEmojis userId={userId} onChoose={pick}/>;
  return <><Popover open={shown !== null && !phone} onOpenChange={close}><PopoverTrigger asChild>{children}</PopoverTrigger>
      {shown === "few" && <PopoverContent align="start" collisionPadding={12} aria-label="Add reaction" data-reactions="" onCloseAutoFocus={event => { if (more.current) event.preventDefault(); more.current = false; }}>
        {common.map(([emoji, label]) => <button type="button" key={emoji} aria-label={label} aria-pressed={mine.includes(emoji)} onClick={() => pick(emoji)}>{emoji}</button>)}
        <Button type="button" variant="ghost" size="sm" onClick={() => { more.current = true; setShown("all"); }}>More</Button></PopoverContent>}
      {shown === "all" && !phone && <PopoverContent align="start" collisionPadding={12} aria-label="Add reaction" data-icon-window="">{choices}</PopoverContent>}</Popover>
    {phone && <Dialog open onOpenChange={close}><DialogContent data-motion="dialog" data-icon-window="" showCloseButton={false} aria-describedby={undefined}><DialogTitle className="sr-only">Add reaction</DialogTitle>{choices}</DialogContent></Dialog>}</>;
}
