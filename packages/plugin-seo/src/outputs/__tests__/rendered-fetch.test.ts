/**
 * The rendered page a copy is made from: asked for once and kept a while,
 * and never read past its size limit, whether or not the page says its
 * length.
 *
 * What each case pins:
 * - a page answered with HTML is copied, and a second ask within the time
 *   it is kept fetches nothing;
 * - a page whose body runs past 6 MB with no Content-Length is given up
 *   without reading the rest of it;
 * - a page answered with anything but HTML, or with a redirect, has no copy;
 * - a page whose body breaks off after its headers has no copy, rather
 *   than an error the caller would have to catch;
 * - each page with no copy says why, in the words the problem list shows:
 *   its status, a time-out, its size, or no main content;
 * - a firewall's bot check answered with 200 and HTML in the page's place
 *   has no copy and is not kept, whether a header names it (Cloudflare's,
 *   Vercel's) or only its opening words do; a page that quotes those words
 *   further down, or carries no such header, is still copied.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { BOT_CHECK, isBotCheck, renderedCopyAt } from "../rendered-fetch";

const PAGE = "https://acme.example/pricing";

afterEach(() => {
  vi.restoreAllMocks();
});

const html =
  "<html><head><title>Pricing</title></head><body><main><p>Words.</p></main></body></html>";

describe("the rendered page a copy is made from", () => {
  it("is asked for once and kept", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async () =>
          new Response(html, { headers: { "content-type": "text/html" } })
      );
    const owner = {};
    const bodyOf = async () => {
      const rendered = await renderedCopyAt(owner, PAGE, PAGE);
      return "copy" in rendered ? rendered.copy.body : rendered.failed;
    };
    expect(await bodyOf()).toBe("Words.");
    expect(await bodyOf()).toBe("Words.");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("is given up past its size limit, though it names no length", async () => {
    const chunk = new TextEncoder().encode("<p>".padEnd(1024 * 1024, "x"));
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        // Endless: a page that never stops is read no further than the limit.
        controller.enqueue(chunk);
      },
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(body, { headers: { "content-type": "text/html" } })
    );
    expect(await renderedCopyAt({}, PAGE, PAGE)).toEqual({
      failed: "over 6 MB",
    });
    expect(pulled).toBeLessThan(12);
  });

  it("has no copy where the page answers with no HTML", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(null, { status: 307, headers: { location: "/x" } })
    );
    expect(await renderedCopyAt({}, PAGE, PAGE)).toEqual({
      failed: "status 307",
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response("{}", { headers: { "content-type": "application/json" } })
    );
    expect(await renderedCopyAt({}, PAGE, PAGE)).toEqual({
      failed: "not an HTML page",
    });
  });

  it("has no copy where the page's body breaks off after its headers", async () => {
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) {
          controller.error(new Error("connection reset"));
          return;
        }
        sent = true;
        controller.enqueue(new TextEncoder().encode("<html><body><main>"));
      },
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(body, { headers: { "content-type": "text/html" } })
    );
    await expect(renderedCopyAt({}, PAGE, PAGE)).resolves.toEqual({
      failed: "the page could not be reached",
    });
  });

  it("says why a page gave no copy: an error status, a time-out, or no main content", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response("<html><body>Oops</body></html>", {
          status: 500,
          headers: { "content-type": "text/html" },
        })
    );
    expect(await renderedCopyAt({}, PAGE, PAGE)).toEqual({
      failed: "status 500",
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    expect(await renderedCopyAt({}, PAGE, PAGE)).toEqual({
      failed: "timed out after 10 s",
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response("<html><body><nav>Menu</nav></body></html>", {
          headers: { "content-type": "text/html" },
        })
    );
    expect(await renderedCopyAt({}, PAGE, PAGE)).toEqual({
      failed: "no main content (<main>)",
    });
  });
});

describe("a firewall's bot check in the page's place", () => {
  // Each check answers 200 with HTML and words a copy would be made from,
  // so only telling it apart from the page keeps it out of the copy.
  const checkPage =
    "<html><head><title>Security Checkpoint</title></head><body><main><p>We are verifying your browser.</p></main></body></html>";
  const splash =
    "<html><head><title>Verifying</title></head><body><h1>Please wait while your request is being verified...</h1><form id='wsidchk-form'></form></body></html>";

  it.each([
    ["Cloudflare's cf-mitigated", { "cf-mitigated": "challenge" }, checkPage],
    [
      "Vercel's x-vercel-mitigated",
      { "x-vercel-mitigated": "challenge" },
      checkPage,
    ],
    ["no header, only its opening words", {}, splash],
  ])(
    "has no copy where %s names it, and is not kept",
    async (_named, headers, page) => {
      let answer: Response = new Response(page, {
        headers: { "content-type": "text/html", ...headers },
      });
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => answer);
      const owner = {};
      expect(await renderedCopyAt(owner, PAGE, PAGE)).toEqual({
        failed: BOT_CHECK,
      });
      // Once the firewall lets the request through, the page itself is
      // copied: nothing of the check was kept in its place.
      answer = new Response(html, {
        headers: { "content-type": "text/html" },
      });
      const rendered = await renderedCopyAt(owner, PAGE, PAGE);
      expect("copy" in rendered ? rendered.copy.body : rendered).toBe("Words.");
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  );

  it("still copies a page that quotes the check's words further down", async () => {
    const quoting =
      "<html><body><main><h1>Help</h1><p>If you see Please wait while your request is being verified, reload.</p></main></body></html>";
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(quoting, { headers: { "content-type": "text/html" } })
    );
    const rendered = await renderedCopyAt({}, PAGE, PAGE);
    expect("copy" in rendered ? rendered.copy.body : rendered).toContain(
      "If you see Please wait while your request is being verified, reload."
    );
  });

  it("is told by the header's value, in any case, and by the copy's first words only", () => {
    const none = new Headers();
    expect(isBotCheck(new Headers({ "cf-mitigated": "Challenge" }), "x")).toBe(
      true
    );
    expect(
      isBotCheck(new Headers({ "x-vercel-mitigated": "challenge" }), "x")
    ).toBe(true);
    expect(
      isBotCheck(none, "# Please wait while your request is being verified…")
    ).toBe(true);
    expect(isBotCheck(none, "# Pricing\n\nWords.")).toBe(false);
    expect(
      isBotCheck(none, "Help: Please wait while your request is being verified")
    ).toBe(false);
  });
});
