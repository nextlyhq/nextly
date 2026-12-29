/**
 * The site's fonts stylesheet, served at `/_site/fonts.<name>.css`: the
 * current one by its name, kept as immutable; an older name sent on to the
 * current one, so a page cached from before a change keeps its fonts; and
 * nothing where the site self-hosts no font.
 */
import { describe, expect, it } from "vitest";

import { pageBuilderFonts, siteFontsStylesheetRoute } from "./stylesheet";

const CURRENT = {
  css: '@font-face{font-family:"Inter";src:url("/uploads/inter.woff2")}',
  contentHash: "abc123",
};

/** The route asked for `file`, the stylesheet being `sheet`. */
async function asked(
  file: string,
  sheet: { css: string; contentHash: string } = CURRENT
): Promise<Response> {
  const route = siteFontsStylesheetRoute(async () => sheet);
  return await route.handler(
    new Request(`http://localhost/admin/api/_site/${file}`),
    { params: { file } } as never
  );
}

describe("the site's fonts stylesheet route", () => {
  it("is a public route at the root, under /_site/", () => {
    const route = siteFontsStylesheetRoute(async () => CURRENT);
    expect(route).toMatchObject({
      method: "GET",
      path: "/_site/:file",
      mount: "root",
      public: true,
    });
  });

  it("serves the current stylesheet by its name, kept for a year as immutable", async () => {
    const res = await asked("fonts.abc123.css");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable"
    );
    expect(await res.text()).toBe(CURRENT.css);
  });

  it("sends an older name on to the current one, keeping nothing", async () => {
    const res = await asked("fonts.old999.css");
    expect(res.status).toBe(307);
    // Relative, so an app's base path stays on it.
    expect(res.headers.get("location")).toBe("fonts.abc123.css");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("answers nothing where the site self-hosts no font", async () => {
    const res = await asked("fonts.abc123.css", { css: "", contentHash: "" });
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("answers nothing for another file under /_site/", async () => {
    for (const file of ["fonts.css", "other.abc123.css", "fonts.ABC.css"]) {
      expect((await asked(file)).status).toBe(404);
    }
  });
});

describe("a pages route's fonts option", () => {
  it("links the stylesheet the route serves, by its name", () => {
    expect(pageBuilderFonts().fontsStylesheet("abc123")).toBe(
      "/_site/fonts.abc123.css"
    );
  });
});
