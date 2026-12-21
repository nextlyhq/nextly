/**
 * Who the Builders and Translations are for, as the rail, the menu and the
 * builder's guard ask it.
 */
import { describe, expect, it } from "vitest";

import {
  builderLinkFor,
  buildersLanding,
  mayUseBuilders,
  mayUseTranslations,
  wayBackFor,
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

describe("builderLinkFor", () => {
  it("links a reader who may change the schema to the builder's screen", () => {
    expect(
      builderLinkFor(
        { showBuilder: true, mayChangeSchema: true },
        "/admin/builder/singles"
      )
    ).toBe("/admin/builder/singles");
  });

  it.each([
    [
      "who may not change the schema",
      { showBuilder: true, mayChangeSchema: false },
    ],
    ["whose answer has not arrived", {}],
    ["with no answer at all", undefined],
    ["where the builder is off", { showBuilder: false, mayChangeSchema: true }],
  ] as const)("gives no link to a reader %s", (_who, workspace) => {
    expect(builderLinkFor(workspace, "/admin/builder/singles")).toBeUndefined();
  });
});

describe("wayBackFor", () => {
  it.each([
    ["collections", "/admin/builder/collections", "Collections"],
    ["singles", "/admin/builder/singles", "Singles"],
  ] as const)(
    "leads a reader who may change the schema back to the builder's %s",
    (list, href, label) => {
      expect(
        wayBackFor({ showBuilder: true, mayChangeSchema: true }, list)
      ).toEqual({ href, label });
    }
  );

  it.each([
    ["collections", "/admin"],
    ["singles", "/admin"],
  ] as const)(
    "leads anyone else, and a reader whose answer has not arrived, to the Dashboard from %s",
    (list, href) => {
      for (const workspace of [
        { showBuilder: true, mayChangeSchema: false },
        {},
        undefined,
      ]) {
        expect(wayBackFor(workspace, list)).toEqual({
          href,
          label: "Dashboard",
        });
      }
    }
  );
});
