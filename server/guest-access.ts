// What a guest may ask for, in one list. Everything that is not named here is refused, so a new address is closed for guests until somebody decides otherwise.
// The page itself is checked afterwards as for everyone: what a guest cannot open does not exist for them.
export function guestMay(method: string, parts: string[]): boolean {
  const [head, id, action, extra, last] = parts, size = parts.length;
  if (head === "favorites") return size === 1 ? method === "GET" : size === 2;
  if (head === "notifications") return true;
  if (head === "attachments") return size === 2 && method === "GET";
  if (["recent", "home", "search", "tags", "templates"].includes(head)) return size === 1 && method === "GET";
  if (head !== "pages") return false;
  // New pages only have a place inside a page they can edit; at the top there is none for them.
  if (size === 1) return method === "GET" || method === "POST";
  if (id === "by-slug") return size === 3 && method === "GET";
  if (id === "archived" || id === "import-markdown") return false;
  if (size === 2) return ["GET", "PATCH", "DELETE"].includes(method);
  if (action === "comments") return true;
  if (action === "revisions") return method === "GET" ? size <= 4 : size === 5 && !!extra && last === "restore";
  if (size !== 3) return false;
  if (["export-markdown", "activity", "backlinks", "review"].includes(action)) return method === "GET";
  if (action === "tags") return method === "GET" || method === "PUT";
  return action === "content" && method === "PUT" || action === "attachments" && method === "POST";
}
