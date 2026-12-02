// Mounted only by the isolated image verifier. Never copied into the image.
const original = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(String(input));
  if (url.origin === "https://identitytoolkit.googleapis.com" && url.pathname === "/v1/accounts:signInWithPassword") {
    return original(new URL(url.pathname + url.search, process.env.WIKI_FIXTURE_IDENTITY_ENDPOINT), options);
  }
  return original(input, options);
};
