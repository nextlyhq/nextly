// @vitest-environment jsdom
/**
 * The companion the editor draws once for a document with a blocks field:
 * it asks the publish question in "Choose what to publish…" whether or not a
 * blocks field is drawn.
 *
 * The plausible broken companions: one that asks only while enabled by a
 * drawn field, and one that calls a component's own content a page, so the
 * section says "page" of a component.
 */
import { cleanup, render } from "@testing-library/react";
import type { Control, FieldValues } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";

let blocksFields: { path: string; value: unknown; perLanguage: boolean }[] = [];
let asked: { enabled: boolean; layout: string | null; subject: string }[] = [];

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  useDocumentFieldsOfType: (type: string) =>
    type === "blocks" ? () => blocksFields : null,
}));
vi.mock("./page-layout", () => ({
  // The live choice, which a publish of stored parts must not ask about.
  usePageLayoutAsk: () => ({ layout: "unsaved", siteDefault: false }),
  useSavedPageLayoutAsk: () => ({ layout: "layout-1", siteDefault: false }),
}));
vi.mock("./publish-offer-section", () => ({
  usePublishOfferSection: (input: {
    enabled: boolean;
    layout: string | null;
    subject: string;
  }) => {
    asked.push(input);
  },
}));

const { PublishOfferCompanion } = await import("./publish-offer-companion");

afterEach(() => {
  cleanup();
  blocksFields = [];
  asked = [];
});

/** The form a companion is handed: never read here, the layout is mocked. */
const control = {} as Control<FieldValues>;

describe("the publish question's companion", () => {
  it("asks for a page's document, with no blocks field drawn", () => {
    blocksFields = [
      {
        path: "group.body",
        value: { formatVersion: 1, kind: "page", nodes: [] },
        perLanguage: false,
      },
    ];

    render(<PublishOfferCompanion control={control} />);

    expect(asked.at(-1)).toEqual({
      enabled: true,
      layout: "layout-1",
      siteDefault: false,
      subject: "page",
    });
  });

  it("asks of a component for a component's own content", () => {
    blocksFields = [
      {
        path: "content",
        value: { formatVersion: 1, kind: "component", nodes: [] },
        perLanguage: false,
      },
    ];

    render(<PublishOfferCompanion control={control} />);

    expect(asked.at(-1)).toMatchObject({ enabled: true, subject: "component" });
  });
});
