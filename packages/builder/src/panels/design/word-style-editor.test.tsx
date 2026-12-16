// @vitest-environment jsdom
/**
 * A word style's sample in Design › Text, drawn by the site sheet's own
 * rules over the site's variables, so it shows the style as the page will:
 * a site color, and a color written as `var()`, alike.
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { WordStyleEditor } from "./word-style-editor";

afterEach(cleanup);

const SITE: SiteTokenSet = {
  tokens: [
    {
      name: "color.brand",
      label: "Brand",
      kind: "color",
      values: { light: "#0f8f86" },
    },
  ],
};

function sampleOf(color: unknown): { css: string; words: Element | null } {
  const { container } = render(
    <WordStyleEditor
      style={{ name: "Lead", size: 120, color: color as string }}
      tokens={SITE}
      mode="light"
      readOnly
      onChange={() => undefined}
    />
  );
  return {
    css: [...container.querySelectorAll("style")]
      .map(style => style.textContent ?? "")
      .join("\n"),
    words: container.querySelector(".nx-word-styles__sample .nx-w-sample"),
  };
}

describe("a word style's sample", () => {
  it("draws its words by the sheet's rules, a var() color kept", () => {
    const { css, words } = sampleOf("var(--site-color-brand)");
    expect(words?.textContent).toBe("Business Growth");
    expect(css).toContain("--site-color-brand:#0f8f86");
    expect(css).toMatch(
      /\.nx-w-sample\{color:var\(--site-color-brand\);font-size:1\.2em\}/
    );
  });

  it("draws a site color by its variable, as the page does", () => {
    const { css } = sampleOf({ $token: "color.brand" });
    expect(css).toMatch(
      /\.nx-w-sample\{color:var\(--site-color-brand\);font-size:1\.2em\}/
    );
  });
});
