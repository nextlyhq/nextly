/**
 * Who the Builders and Translations are for, as the rail, the menu and the
 * builder's guard ask it.
 */
import { describe, expect, it } from "vitest";

import type { AdminCapabilities } from "@admin/types/permissions";

import { mayUseBuilders, mayUseTranslations } from "./authorization";

type Locales = Parameters<typeof mayUseTranslations>[0];
const TWO = { locales: [{ code: "en" }, { code: "fr" }] } as Locales;
const ONE = { locales: [{ code: "en" }] } as Locales;

/** A reader's capabilities with the given collections and Singles. */
function reader(
  entities: Record<string, { canUpdate?: boolean }>
): AdminCapabilities {
  return {
    collections: Object.fromEntries(
      Object.entries(entities).map(([slug, caps]) => [
        slug,
        { canRead: true, canUpdate: false, ...caps },
      ])
    ),
  } as unknown as AdminCapabilities;
}

describe("mayUseBuilders", () => {
  it("opens the Builders where the builder is on and the reader may change the schema", () => {
    expect(mayUseBuilders({ showBuilder: true, mayChangeSchema: true })).toBe(
      true
    );
  });

  it("keeps them closed for a reader the server does not let change the schema", () => {
    expect(mayUseBuilders({ showBuilder: true, mayChangeSchema: false })).toBe(
      false
    );
  });

  it("keeps them closed until the server says the reader may", () => {
    expect(mayUseBuilders({ showBuilder: true })).toBe(false);
  });

  it("keeps them closed where the builder is off, whoever asks", () => {
    expect(mayUseBuilders({ showBuilder: false, mayChangeSchema: true })).toBe(
      false
    );
  });
});

describe("mayUseTranslations", () => {
  it("is for a translator who may update a translated collection", () => {
    expect(
      mayUseTranslations(TWO, ["posts"], reader({ posts: { canUpdate: true } }))
    ).toBe(true);
  });

  it("is for a translator who may update only a translated Single", () => {
    expect(
      mayUseTranslations(
        TWO,
        ["notice"],
        reader({ posts: {}, notice: { canUpdate: true } })
      )
    ).toBe(true);
  });

  it("is not for a reader who may update only something with nothing to translate", () => {
    expect(
      mayUseTranslations(
        TWO,
        ["posts"],
        reader({ posts: {}, tags: { canUpdate: true } })
      )
    ).toBe(false);
  });

  it("is not for a reader with no grants", () => {
    expect(mayUseTranslations(TWO, [], reader({}))).toBe(false);
  });

  it("is for nobody on a one-language site", () => {
    expect(
      mayUseTranslations(ONE, ["posts"], reader({ posts: { canUpdate: true } }))
    ).toBe(false);
  });

  it("is for nobody until the server names what has translated fields", () => {
    expect(
      mayUseTranslations(TWO, undefined, reader({ posts: { canUpdate: true } }))
    ).toBe(false);
  });
});
