import { useEffect, type ReactNode } from "react";
import { BookOpen, ChevronDown, Plus } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { SlideMark } from "./house/motion";
import type { WorkspaceRole } from "./api";

// Small pieces every screen uses. The frame itself is house/app-shell.tsx.
export const productName = "Neander Team Wiki";
export const ProductMark = () => <BookOpen aria-hidden="true"/>;
/** The round logo, as in the browser tab. */
export const RoundMark = () => <svg viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="22" fill="var(--product-mark)"/><BookOpen x={10} y={10} width={24} height={24} color="#fff"/></svg>;

export function AuthBrand() {
  return <div data-ui="auth-brand" className="inline-flex items-center gap-3">
    <span data-ui="brand-mark" className="grid size-11 place-items-center rounded-full bg-[var(--product-mark)] text-white"><BookOpen className="size-6" aria-hidden="true"/></span>
    <span data-ui="brand-name" className="text-[28px] leading-tight font-semibold">{productName}</span>
  </div>;
}

/** The browser tab names the open page first. */
export function useTitle(page: string) {
  useEffect(() => { document.title = page ? `${page} · ${productName}` : productName; }, [page]);
}

// A bigger area to tap on phones; the control itself keeps its size.
export const tapY = "relative max-md:before:absolute max-md:before:inset-x-0 max-md:before:-inset-y-2";
export const tapSmall = "relative max-md:before:absolute max-md:before:inset-x-0 max-md:before:-inset-y-3.5";
export const tapIcon = "relative max-md:before:absolute max-md:before:-inset-2";
const segmentItem = `h-8 min-w-11 flex-none rounded-md px-2 text-sm font-medium text-muted-foreground data-[state=active]:border-transparent data-[state=active]:bg-[var(--segment-active)] data-[state=active]:text-foreground data-[state=active]:shadow-sm ${tapY}`;

export function SegmentTabs({ label, items }: { label: string; items: [string, string, number?][] }) {
  return <TabsList aria-label={label} data-slide-track="" className="inline-flex w-fit items-center rounded-lg bg-muted p-0.5">
    <SlideMark className="rounded-md bg-[var(--segment-active)] shadow-sm"/>
    {items.map(([value, text, count]) => <TabsTrigger key={value} value={value} className={`inline-flex items-center gap-0 ${segmentItem}`} aria-label={count === undefined ? undefined : `${text}, ${count}`}>
      {text}{count !== undefined && <span data-count-badge="" aria-hidden="true">{count > 99 ? "99+" : count}</span>}
    </TabsTrigger>)}
  </TabsList>;
}

export function CreateMenu({ label, items }: { label: string; items: { label: string; run: () => void }[] }) {
  if (!items.length) return null;
  return <div data-create-menu=""><DropdownMenu modal={false}>
    <DropdownMenuTrigger asChild><Button type="button"><Plus aria-hidden="true"/>{label}<ChevronDown className="size-4" aria-hidden="true"/></Button></DropdownMenuTrigger>
    <DropdownMenuContent align="end">{items.map(item => <DropdownMenuItem key={item.label} onSelect={() => item.run()}>{item.label}</DropdownMenuItem>)}</DropdownMenuContent>
  </DropdownMenu></div>;
}

export function EmptyState({ icon, title, children, action, filtered = false }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode; filtered?: boolean }) {
  return <div data-empty-state={filtered ? "filtered" : "initial"} className="flex flex-col items-center gap-3 px-6 py-12 text-center">
    <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground [&_svg]:size-5" aria-hidden="true">{icon}</span>
    <div className="flex max-w-md flex-col gap-1"><p data-empty-title="" className="text-base font-semibold">{title}</p>{children && <p data-empty-description="" className="text-sm text-muted-foreground">{children}</p>}</div>
    {action}
  </div>;
}

/** Bars where the rows of a list are about to be. */
export function LoadingRows({ rows = 5, label }: { rows?: number; label: string }) {
  return <div role="status" aria-label={label} className="flex flex-col gap-4 p-4">{Array.from({ length: rows }, (_, index) => <span key={index} data-loader="shimmer" className="block h-5 rounded-md" style={{ width: `${88 - (index % 3) * 14}%` }}/>)}</div>;
}

// One way to write a day everywhere: "Dec 29, 2026".
export const day = (value: string | Date) => new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
export const dayTime = (value: string | Date) => `${day(value)}, ${new Date(value).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
/** For a picked day "2026-12-29", which has no time zone. */
export const pickedDay = (value: string) => new Date(`${value}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Something went wrong. Please try again.";
export const roleLabel = (role: WorkspaceRole) => role === "admin" ? "Admin" : role === "editor" ? "Editor" : role === "guest" ? "Guest" : "Viewer";
export const pageTitle = (title: string | null | undefined) => title?.trim() || "Untitled";

export async function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(value); return; } catch { /* Not allowed here: the older way below still works. */ }
  }
  const input = document.createElement("textarea");
  input.value = value;
  input.style.position = "fixed";
  input.style.opacity = "0";
  // Inside an open window, because nothing outside it can be selected.
  (document.querySelector("[role=dialog]") ?? document.body).append(input);
  input.select();
  const copied = document.execCommand("copy");
  input.remove();
  if (!copied) throw new Error("Your browser could not copy the link.");
}
