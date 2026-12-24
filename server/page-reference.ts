export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Page references occupy one URL path segment.
export function decodePageReference(segment: string) {
  if (!segment || segment.length > 128 || /\s/.test(segment)) return;
  try {
    const value = decodeURIComponent(segment);
    if (value !== "." && value !== ".." && !/[/?#\\\u0000-\u001f\u007f]/.test(value)) return value;
  } catch { /* Malformed UTF-8 escapes are ignored. */ }
}
