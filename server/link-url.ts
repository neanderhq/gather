export function safeLink(value: unknown) {
  if (typeof value !== "string" || value.length > 2_048) return undefined;
  const href = value.trim();
  if (href.startsWith("/") && !href.startsWith("//") && !href.includes("\\")) return href;
  try { return ["http:", "https:", "mailto:"].includes(new URL(href).protocol) ? href : undefined; }
  catch { return undefined; }
}
