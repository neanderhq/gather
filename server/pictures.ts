import { randomBytes } from "node:crypto";
import { fail } from "./http.ts";

// Profile pictures and workspace logos: small PNG or JPEG files, checked by their content and never by their name.
export const maxPictureBytes = 200 * 1024;
export const pictureRequestLimit = Math.ceil(maxPictureBytes * 4 / 3) + 1024;

function mimeOf(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  return null;
}

/** The picture to store, or nothing when it was removed. A new key makes a new address, so no old copy is shown. */
export function readPicture(value: unknown): { key: string | null; base64: string | null } {
  if (value === null) return { key: null, base64: null };
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return fail(400, "Choose a PNG or JPEG picture.");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length > maxPictureBytes) return fail(413, "This picture is too large. Choose a smaller one.");
  if (!mimeOf(bytes)) return fail(400, "Choose a PNG or JPEG picture.");
  return { key: randomBytes(32).toString("hex"), base64: bytes.toString("base64") };
}

export function pictureResponse(base64: string | null | undefined, cache: "public" | "private") {
  const bytes = base64 ? Buffer.from(base64, "base64") : null;
  const mime = bytes && mimeOf(bytes);
  if (!bytes || !mime) return fail(404, "Not found.");
  return new Response(new Uint8Array(bytes), { headers: {
    "Content-Type": mime, "Content-Length": String(bytes.length), "Cache-Control": `${cache}, max-age=31536000, immutable`,
    "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
  } });
}
export const logoPath = (key: string | null | undefined) => key ? `/public/logo/${key}` : null;
