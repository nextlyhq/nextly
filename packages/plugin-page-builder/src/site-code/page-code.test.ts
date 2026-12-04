/**
 * The site's origin page code is judged from on a write: the configured
 * address's origin, whatever path or slash it carries, so a write judges
 * `'self'` as the editor's check (from the request's origin) does.
 */
import { describe, expect, it } from "vitest";

import { appOrigin } from "./page-code";
import { judgeCode } from "./route";

describe("the site's origin for page code", () => {
  it("is the configured address's origin", () => {
    expect(appOrigin("https://example.com/")).toBe("https://example.com");
    expect(appOrigin("https://example.com/site/")).toBe("https://example.com");
    expect(appOrigin("http://localhost:3000")).toBe("http://localhost:3000");
  });

  it("is an address nothing is served from where none, or none readable, is configured", () => {
    // RFC 2606 reserves .invalid: no site can be served from it, so it stands
    // for the site's own origin without naming any real one.
    expect(appOrigin(undefined)).toBe("http://site.invalid");
    expect(appOrigin("not an address")).toBe("http://site.invalid");
  });
});

/**
 * With no app address set, page code judged on a write may name the site's
 * own files by relative URL only. A site can be served on any address, so
 * `http://localhost` is not its own, and a script from it counts as from
 * elsewhere.
 */
describe("page code judged with no app address set", () => {
  const policy = { csp: "script-src 'self'" };
  const findingsFor = async (src: string) =>
    (
      await judgeCode(
        { head: `<script src="${src}"></script>`, body: "" },
        appOrigin(undefined),
        policy,
        "page"
      )
    ).findings;

  it("counts a relative script as the site's own", async () => {
    expect(await findingsFor("/scripts/site.js")).toBe(0);
  });

  it("does not count a script from localhost as the site's own", async () => {
    expect(
      await findingsFor("http://localhost/scripts/site.js")
    ).toBeGreaterThan(0);
    expect(
      await findingsFor("http://localhost:3000/scripts/site.js")
    ).toBeGreaterThan(0);
  });
});
