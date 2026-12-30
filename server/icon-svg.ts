import { iconShapes } from "./icon-shapes.ts";
import { readIcon, type IconColor, type IconName } from "./page-icon.ts";

// Readable on white and on dark, so a browser tab or a printed page needs only one color.
const ink: Record<IconColor, string> = { gray: "#71717a", red: "#dc4c4c", orange: "#dd6b20", yellow: "#b7820b", green: "#2f9358", blue: "#3b7ddd", purple: "#8b5cf6", pink: "#d6499a" };

export const iconSvg = (name: IconName, color: IconColor) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${ink[color]}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${iconShapes[name]}</svg>`;

/** The icon of a page as one picture, for a browser tab. */
export function iconPicture(value: string | null | undefined) {
  const icon = readIcon(value);
  if (!icon) return null;
  const svg = "emoji" in icon ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90">${icon.emoji.replace(/[&<>]/g, "")}</text></svg>` : iconSvg(icon.name, icon.color);
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
