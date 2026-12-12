import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/cimd-fetch";

// Our fetcher for Client ID Metadata Documents (src/cimd-fetch.ts). The
// network is replaced with a fake, so each test decides what the app's
// server answers and checks what our fetcher does with it.

const DOC_URL = "https://app.example.com/oauth/client.json";
const DOC = { client_id: DOC_URL, client_name: "Example app", redirect_uris: ["https://app.example.com/callback"] };

// Makes the fake network answer every request with this response.
function answerWith(response: Response) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("CIMD fetcher: redirects", () => {
  // A redirect could bounce us to an address the app didn't name, so every
  // kind is refused instead of followed.
  for (const status of [301, 302, 303, 307, 308]) {
    it(`refuses a ${status} redirect`, async () => {
      answerWith(new Response(null, { status, headers: { Location: "https://elsewhere.example.net/client.json" } }));
      await expect(fetchClientMetadataResource(DOC_URL)).rejects.toThrow(`HTTP ${status}`);
    });
  }

  it("asks the runtime not to follow redirects by itself", async () => {
    const network = answerWith(Response.json(DOC));
    await fetchClientMetadataResource(DOC_URL);
    expect(network).toHaveBeenCalledTimes(1);
    const [, init] = network.mock.calls[0]!;
    expect(init?.redirect).toBe("manual");
  });
});

describe("CIMD fetcher: responses it lets through", () => {
  it("passes 304 Not Modified through, so a cached document can be revalidated", async () => {
    const network = answerWith(new Response(null, { status: 304, headers: { ETag: '"v1"' } }));
    const response = await fetchClientMetadataResource(DOC_URL, { headers: { "If-None-Match": '"v1"' } });
    expect(response.status).toBe(304);
    // Better Auth's If-None-Match header reaches the app's server unchanged.
    const [request] = network.mock.calls[0]!;
    expect((request as Request).headers.get("If-None-Match")).toBe('"v1"');
  });

  it("passes a 200 with the document through", async () => {
    answerWith(Response.json(DOC));
    const response = await fetchClientMetadataResource(DOC_URL);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(DOC);
  });
});

describe("CIMD fetcher: addresses it refuses before fetching", () => {
  const refused = [
    "http://app.example.com/client.json", // not https
    "https://user:pass@app.example.com/client.json", // credentials in the URL
    "https://127.0.0.1/client.json", // an IP address
    "https://[::1]/client.json", // an IPv6 address
    "https://localhost/client.json", // this machine
    "https://localhost./client.json", // the same, with a trailing dot
    "https://printer.local/client.json", // a local network name
    "https://printer.local./client.json", // the same, with a trailing dot
    "https://intranet/client.json", // a bare name with no dot
  ];
  for (const url of refused) {
    it(`refuses ${url}`, async () => {
      const network = answerWith(Response.json(DOC));
      await expect(fetchClientMetadataResource(url)).rejects.toThrow();
      expect(network).not.toHaveBeenCalled();
    });
  }
});
