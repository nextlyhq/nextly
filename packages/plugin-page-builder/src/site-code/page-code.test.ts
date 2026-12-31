/**
 * The site's origin page code is judged from on a write: the configured
 * address's origin, whatever path or slash it carries, so a write judges
 * `'self'` as the editor's check (from the request's origin) does.
 */
import { currentSiteOrigin } from "@nextlyhq/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { appOrigin, siteOwnOrigin } from "./page-code";
import { judgeCode } from "./route";

vi.mock("@nextlyhq/plugin-sdk", async original => ({
  ...(await original<typeof import("@nextlyhq/plugin-sdk")>()),
  currentSiteOrigin: vi.fn(() => null),
}));

afterEach(() => {
  vi.mocked(currentSiteOrigin).mockReset();
  vi.mocked(currentSiteOrigin).mockReturnValue(null);
});

/**
 * On a write, the site's own origin is core's answer for the request being
 * handled (`currentSiteOrigin`): the configured address, else the request's
 * known address. A forged Host is never it, so with none known only relative
 * URLs count as the site's own. The one rule both of the plugin's callers
 * (the field's check and the audit) judge by.
 */
describe("siteOwnOrigin", () => {
  it("is the request's known address where core has one", () => {
    vi.mocked(currentSiteOrigin).mockReturnValue("http://127.0.0.1:3001");
    expect(siteOwnOrigin()).toBe("http://127.0.0.1:3001");
  });

  it("is an address nothing is served from where core knows none, as for a forged Host", () => {
    vi.mocked(currentSiteOrigin).mockReturnValue(null);
    expect(siteOwnOrigin()).toBe("http://site.invalid");
  });

  it("counts a script from the request's known address as the site's own, and one from elsewhere not", async () => {
    vi.mocked(currentSiteOrigin).mockReturnValue("https://cms.example.test");
    const findingsFor = async (src: string) =>
      (
        await judgeCode(
          { head: `<script src="${src}"></script>`, body: "" },
          siteOwnOrigin(),
          { csp: "script-src 'self'" },
          "page"
        )
      ).findings;
    // A script from elsewhere draws a finding the site's own does not; both
    // draw the one about the loader that starts site code.
    expect(
      await findingsFor("https://evil.example/scripts/site.js")
    ).toBeGreaterThan(
      await findingsFor("https://cms.example.test/scripts/site.js")
    );
  });
});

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

  // Every script draws the finding about the loader that starts site code;
  // one not the site's own draws another.
  it("counts a relative script as the site's own, and one from localhost not", async () => {
    const own = await findingsFor("/scripts/site.js");
    expect(
      await findingsFor("https://localhost/scripts/site.js")
    ).toBeGreaterThan(own);
    expect(
      await findingsFor("https://localhost:3000/scripts/site.js")
    ).toBeGreaterThan(own);
  });
});
