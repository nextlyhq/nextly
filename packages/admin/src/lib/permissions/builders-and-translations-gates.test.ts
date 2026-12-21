/**
 * Who the Builders and Translations are for, as the rail, the menu and the
 * builder's guard ask it.
 */
import { describe, expect, it } from "vitest";

import {
  buildersLanding,
  mayUseBuilders,
  mayUseTranslations,
} from "./authorization";

type Locales = Parameters<typeof mayUseTranslations>[0];
const TWO = { locales: [{ code: "en" }, { code: "fr" }] } as Locales;
const ONE = { locales: [{ code: "en" }] } as Locales;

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

describe("buildersLanding", () => {
  it("leads a reader who may change the schema to the collections", () => {
    expect(buildersLanding({ showBuilder: true, mayChangeSchema: true })).toBe(
      "/admin/builder/collections"
    );
  });

  it("leads anyone else, a user-fields reader, to the user fields", () => {
    expect(buildersLanding({ showBuilder: true, mayChangeSchema: false })).toBe(
      "/admin/builder/user-fields"
    );
  });
});

describe("mayUseTranslations", () => {
  // The server names what the reader may translate, asked as each save is
  // judged in each target language; the admin reads that answer.
  it("is for a reader the server names something to translate for", () => {
    expect(mayUseTranslations(TWO, ["posts"])).toBe(true);
    expect(mayUseTranslations(TWO, ["notice"])).toBe(true);
  });

  it("is not for a reader the server names nothing for", () => {
    expect(mayUseTranslations(TWO, [])).toBe(false);
  });

  it("is for nobody on a one-language site", () => {
    expect(mayUseTranslations(ONE, ["posts"])).toBe(false);
  });

  it("is for nobody until the server says", () => {
    expect(mayUseTranslations(TWO, undefined)).toBe(false);
  });
});
