/**
 * The texts of an entry and of a Single are asked for under the document's own
 * address, in one language.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
vi.mock("../../lib/api/protectedApi", () => ({ protectedApi: { get } }));

import { entryApi } from "../entryApi";
import { singleApi } from "../singleApi";

const UNIT = { address: [{ field: "title" }], path: "title" };

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue({ locale: "pt-BR", units: [UNIT] });
});

describe("translationUnits", () => {
  it("reads an entry's", async () => {
    expect(await entryApi.translationUnits("authors", "a1", "pt-BR")).toEqual([
      UNIT,
    ]);
    expect(get).toHaveBeenCalledExactlyOnceWith(
      "/collections/authors/entries/a1/translation-units?locale=pt-BR"
    );
  });

  it("reads a Single's", async () => {
    expect(await singleApi.translationUnits("banner", "pt-BR")).toEqual([UNIT]);
    expect(get).toHaveBeenCalledExactlyOnceWith(
      "/singles/banner/translation-units?locale=pt-BR"
    );
  });
});
