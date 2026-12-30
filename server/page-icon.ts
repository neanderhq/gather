// The small sign of a page: one emoji, or a named icon with a color ("icon:rocket:blue"). Shared by the server, which checks
// every value, and the browser, which draws it.
export const iconColors = ["gray", "red", "orange", "yellow", "green", "blue", "purple", "pink"] as const;
export type IconColor = (typeof iconColors)[number];
export const iconNames = [
  "file", "notebook", "book", "library", "bookmark", "folder", "clipboard", "list", "checklist", "table", "calendar", "clock", "pencil", "quote", "newspaper", "archive",
  "home", "building", "store", "factory", "school", "users", "user", "handshake", "message", "megaphone", "mail", "phone", "video", "mic", "headphones", "life-buoy",
  "target", "flag", "trophy", "award", "star", "heart", "smile", "sparkles", "rocket", "zap", "flame", "lightbulb", "puzzle", "compass", "map", "pin",
  "chart", "trend", "pie", "wallet", "card", "cart", "tag", "gift", "briefcase", "scale", "shield", "lock", "key", "bell", "search", "settings",
  "wrench", "hammer", "code", "terminal", "database", "server", "cloud", "wifi", "laptop", "smartphone", "package", "truck", "plane", "car", "bike", "globe",
  "palette", "camera", "image", "film", "music", "gamepad", "coffee", "utensils", "leaf", "tree", "flower", "sun", "moon", "umbrella", "flask", "stethoscope",
] as const;
export type IconName = (typeof iconNames)[number];

const names = new Set<string>(iconNames), colors = new Set<string>(iconColors);
let oneEmoji: RegExp | undefined;

export function readIcon(value: string | null | undefined): { emoji: string } | { name: IconName; color: IconColor } | null {
  if (!value) return null;
  const [kind, name, color, more] = value.split(":");
  if (kind === "icon") return names.has(name) && colors.has(color) && more === undefined ? { name: name as IconName, color: color as IconColor } : null;
  return { emoji: value };
}

/** The value to keep, or undefined when it is not exactly one known emoji or icon. */
export function cleanIcon(value: unknown): string | null | undefined {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 64) return undefined;
  if (value.startsWith("icon:")) return readIcon(value) ? value : undefined;
  oneEmoji ??= new RegExp("^\\p{RGI_Emoji}$", "v");
  // Some lists add a sign that asks for the colored picture where it is not needed.
  return [value, value.replaceAll("\uFE0F", "")].find(entry => oneEmoji!.test(entry));
}
