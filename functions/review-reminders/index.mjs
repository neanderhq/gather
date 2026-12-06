export async function handler(event, context) {
  const token = event?.token;
  if (!/^[a-f0-9]{64}$/.test(token ?? "")) throw new Error("Missing review schedule authority.");
  const endpoint = new URL("/api/internal/review-reminders", process.env.REVIEW_APP_ORIGIN);
  if (endpoint.protocol !== "https:") throw new Error("Review scheduling requires a reachable HTTPS app origin.");
  while (context.getRemainingTimeInMillis() >= 12_000) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Review callback returned HTTP ${response.status}.`);
    const { more } = await response.json();
    if (!more) return { more: false };
  }
  return { more: true }; // The recurring schedule revisits the persisted work.
}
