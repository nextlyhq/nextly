import { describe, expect, it } from "vitest";

import { REWRITE_HEADER, rewrittenRequest } from "../rewritten-request";

/** The visitor's request as Next.js hands it to the route a rewrite named. */
function visitor(headers: Record<string, string>, init: RequestInit = {}) {
  return new Request("https://example.com/blog/hello.md?ref=home", {
    ...init,
    headers: { cookie: "a=1", ...headers },
  });
}

describe("a request the Proxy rewrote", () => {
  it("is served at the address the rewrite named, its query included", () => {
    const served = rewrittenRequest(
      visitor({
        [REWRITE_HEADER]: "/admin/api/copies?path=%2Fblog%2Fhello.md",
      }),
      ["copies"]
    );

    expect(served.url).toBe(
      "https://example.com/admin/api/copies?path=%2Fblog%2Fhello.md"
    );
    expect(new URL(served.url).searchParams.get("path")).toBe("/blog/hello.md");
    // The visitor's own headers go on; the header that named the address does not.
    expect(served.headers.get("cookie")).toBe("a=1");
    expect(served.headers.has(REWRITE_HEADER)).toBe(false);
  });

  it("keeps the method and the body", async () => {
    const served = rewrittenRequest(
      visitor(
        { [REWRITE_HEADER]: "/admin/api/forms/submit?form=contact" },
        { method: "POST", body: "name=Ada" }
      ),
      ["forms", "submit"]
    );

    expect(served.method).toBe("POST");
    expect(await served.text()).toBe("name=Ada");
    expect(new URL(served.url).searchParams.get("form")).toBe("contact");
  });

  it("matches the route's path segments as Next.js decodes them", () => {
    const served = rewrittenRequest(
      visitor({ [REWRITE_HEADER]: "/admin/api/files/a%20b.txt?v=2" }),
      ["files", "a b.txt"]
    );

    expect(new URL(served.url).searchParams.get("v")).toBe("2");
  });
});

describe("a request the rewrite header does not apply to", () => {
  it("is served as it came without the header", () => {
    const request = visitor({});
    expect(rewrittenRequest(request, ["copies"])).toBe(request);
  });

  it("is served as it came where the header names another route's path", () => {
    // Only the query may differ from what the route was reached at.
    const request = visitor({ [REWRITE_HEADER]: "/admin/api/users?all=1" });
    expect(rewrittenRequest(request, ["copies"])).toBe(request);
  });

  it("is served as it came where the header names another origin", () => {
    const request = visitor({
      [REWRITE_HEADER]: "//other.example/admin/api/copies?path=x",
    });
    expect(rewrittenRequest(request, ["copies"])).toBe(request);
  });

  it("is served as it came where the header is not a path or cannot be read", () => {
    for (const named of [
      "https://example.com/admin/api/copies?x=1",
      "/admin/api/%E0%A4%A",
    ]) {
      const request = visitor({ [REWRITE_HEADER]: named });
      expect(rewrittenRequest(request, ["copies"])).toBe(request);
    }
  });

  it("is served as it came at the API's own root, which names no route", () => {
    const request = visitor({ [REWRITE_HEADER]: "/admin/api?x=1" });
    expect(rewrittenRequest(request, [])).toBe(request);
  });
});
