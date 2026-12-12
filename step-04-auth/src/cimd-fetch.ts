import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// Fetches an app's Client ID Metadata Document (and any keys it points to)
// for the cimd() plugin. Better Auth ships a fetcher for Node only, so this is
// the Workers version.
//
// The rules, because the URL comes from whoever is connecting:
// - Only https, and only real host names: no IP addresses, no localhost, no
//   internal names. (A Worker can't pin a DNS answer the way the Node
//   fetcher does, but it runs on Cloudflare's network, which doesn't reach
//   your private network anyway.)
// - Never follow a redirect: a document that moved is refused, so an app
//   can't bounce us to a different address. 304 Not Modified is not a
//   redirect: Better Auth sends If-None-Match to revalidate a cached
//   document, and 304 means "still the same", so it passes through.
// - Give up after 5 seconds.

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const TIMEOUT_MS = 5_000;

function checkUrl(url: URL) {
  if (url.protocol !== "https:") throw new Error("Client metadata must be fetched over https.");
  if (url.username || url.password) throw new Error("Client metadata URLs can't carry credentials.");
  // A trailing dot ("localhost.", "printer.local.") names the same host, so
  // drop it before the checks below.
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  const isIpV4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const isIpV6 = host.startsWith("[");
  if (isIpV4 || isIpV6) throw new Error("Client metadata URLs must use a host name, not an IP address.");
  if (!host.includes(".") || host === "localhost" || /\.(localhost|local|internal|home\.arpa)$/.test(host)) {
    throw new Error("Client metadata URLs must be on a public host.");
  }
}

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const request = new Request(input, init);
  checkUrl(new URL(request.url));
  const response = await fetch(request, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (REDIRECTS.has(response.status)) {
    throw new Error(`Client metadata at ${request.url} redirected (HTTP ${response.status}); redirects are refused.`);
  }
  return response;
};
