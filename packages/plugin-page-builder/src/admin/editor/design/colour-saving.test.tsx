// @vitest-environment jsdom
/**
 * "Save as color" from a block's colour picker, the host's half: offered to
 * an author who may change the site's design once the site style is read,
 * stored at once as a new site colour through the tokens section's save,
 * and answered with the identity the field connects to, or nothing when the
 * save was refused.
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  SaveColourVariableContext,
  type SaveColourVariable,
} from "@nextlyhq/builder/shell";
import { cleanup, render } from "@testing-library/react";
import { useContext } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  may: true,
  saved: true,
  saves: [] as { section: string; value: unknown; options: unknown }[],
}));

vi.mock("@nextlyhq/plugin-sdk/client", () => ({ useCan: () => calls.may }));

vi.mock("../../site-style-client", () => ({
  useSaveSiteStyle: () => ({
    save: async (section: string, value: unknown, options: unknown) => {
      calls.saves.push({ section, value, options });
      return { saved: calls.saved, issues: {} };
    },
  }),
}));

import { EditorColourSaving } from "./colour-saving";

afterEach(cleanup);
beforeEach(() => {
  calls.may = true;
  calls.saved = true;
  calls.saves = [];
});

const STORED: SiteTokenSet = {
  tokens: [
    { name: "color.brand", kind: "color", values: { light: "#2563eb" } },
  ],
};

/** The provider over a view, answering what the pickers inside it read. */
function provided(
  view: Partial<Parameters<typeof EditorColourSaving>[0]["view"]> = {}
): SaveColourVariable | undefined {
  const seen: { save?: SaveColourVariable | undefined } = {};
  function Reader(): null {
    seen.save = useContext(SaveColourVariableContext);
    return null;
  }
  render(
    <EditorColourSaving
      view={{
        canvasSiteStyle: { tokens: STORED } as never,
        siteStylePending: false,
        siteStyleError: null,
        configSiteStyle: undefined,
        ...view,
      }}
    >
      <Reader />
    </EditorColourSaving>
  );
  return seen.save;
}

describe("Save as color, stored by the editor", () => {
  it("stores the new colour in the tokens section at once, and answers its identity", async () => {
    const save = provided();
    expect(save).toBeDefined();
    const identity = await save?.({ name: "White", value: "#FFFFFF" });
    expect(identity).toBe("color.white");
    expect(calls.saves).toHaveLength(1);
    const [only] = calls.saves;
    expect(only?.section).toBe("tokens");
    const sent = (only?.value as SiteTokenSet).tokens;
    expect(sent).toContainEqual(
      expect.objectContaining({
        name: "color.white",
        kind: "color",
        label: "White",
        values: { light: "#FFFFFF" },
      })
    );
    // The site's own colour is kept, and the save is merged from the set it
    // was made from, without the new one.
    expect(sent).toContainEqual(
      expect.objectContaining({ name: "color.brand" })
    );
    const base = (only?.options as { base: SiteTokenSet }).base.tokens;
    expect(base.some(token => token.name === "color.white")).toBe(false);
    // Not held for a pause: the field connects only once it is stored.
    expect(only?.options).not.toHaveProperty("hold", true);
  });

  it("answers nothing when the save is refused", async () => {
    calls.saved = false;
    const save = provided();
    expect(await save?.({ name: "White", value: "#FFFFFF" })).toBeUndefined();
  });

  it("is not offered to an author who may not change the site's design", () => {
    calls.may = false;
    expect(provided()).toBeUndefined();
  });

  it("is not offered while the site style is still being read", () => {
    expect(provided({ siteStylePending: true })).toBeUndefined();
  });
});
