/**
 * The Visitor words route, with the Direct API stood in for: one language's
 * words read with what visitors see while none is saved, and a save checked
 * word by word, kept beside the other languages, and refused when someone
 * else saved first.
 *
 * Against a real database: `__tests__/visitor-words.integration.test.ts`.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { formBuilder } from "../plugin";
import {
  VISITOR_WORDS_SLUG,
  VISITOR_WORDS_WRITE_CONTEXT,
} from "../utils/saved-visitor-words";
import {
  EDIT_FORM_WORDS_PERMISSION,
  VISITOR_WORDS_ROUTE_PATH,
  VISITOR_WORDS_STALE_MESSAGE,
  type VisitorWordsRead,
} from "../visitor-words-contract";

import {
  visitorWordsRoutes,
  type VisitorWordsDirectApi,
} from "./visitor-words";

/** The route over a stored `words` value, recording each write. */
function setup(
  stored: unknown,
  options: Parameters<typeof formBuilder>[0] = {},
  update?: VisitorWordsDirectApi["updateSingle"],
  languages: string[] = ["en", "fr"]
) {
  const { config } = formBuilder(options);
  const nextly: VisitorWordsDirectApi = {
    findSingle: vi.fn(async () =>
      stored === undefined ? null : { words: stored, _rev: "r1" }
    ),
    updateSingle:
      update ??
      // The Direct API's mutation envelope, the version on its item.
      vi.fn(
        async args =>
          ({ message: "Updated.", item: { ...args.data, _rev: "r2" } }) as never
      ),
  };
  const routes = visitorWordsRoutes({ config, nextly: async () => nextly });
  const ctx = {
    params: {},
    user: { id: "u1" },
    self: { singles: {} },
    publicAddresses: { languages: async () => languages },
    logger: { warn: vi.fn() },
  };
  const route = (method: string) => {
    const found = routes.find(each => each.method === method);
    if (found === undefined) throw new Error(`no ${method} route`);
    return found;
  };
  const get = async (query = "") => {
    const response = await route("GET").handler(
      new Request(`https://site.example/x${VISITOR_WORDS_ROUTE_PATH}${query}`),
      ctx as never
    );
    return (await response.json()) as VisitorWordsRead;
  };
  const put = async (body: unknown) => {
    const response = await route("PUT").handler(
      new Request(`https://site.example/x${VISITOR_WORDS_ROUTE_PATH}`, {
        method: "PUT",
        body: JSON.stringify(body),
      }),
      ctx as never
    );
    return (await response.json()) as {
      message: string;
      item: VisitorWordsRead;
    };
  };
  return { routes, nextly, get, put };
}

/** The NextlyError a call threw, or a failure. */
async function refusal(call: Promise<unknown>): Promise<NextlyError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof NextlyError) return error;
    throw error;
  }
  throw new Error("not refused");
}

describe("the Visitor words route", () => {
  it("asks the permission to change visitor words, reading and saving alike", () => {
    const { routes } = setup(undefined);
    expect(routes.map(route => route.method).sort()).toEqual(["GET", "PUT"]);
    for (const route of routes) {
      expect(route.path).toBe(VISITOR_WORDS_ROUTE_PATH);
      expect(route.requiredPermission).toBe(EDIT_FORM_WORDS_PERMISSION);
    }
  });
});

describe("reading one language's words", () => {
  it("reads the default language with nothing saved: every word, as visitors see it", async () => {
    const { get, nextly } = setup(undefined);
    const read = await get();
    expect(read.languages).toEqual(["en", "fr"]);
    expect(read.language).toBe("en");
    expect(read.version).toBe(null);
    expect(read.words.find(word => word.key === "choose")).toEqual({
      key: "choose",
      fallback: "Choose…",
      fromCode: false,
      saved: "",
    });
    // Every built-in word, the spam check's two and the file size refusal among them.
    expect(read.words).toHaveLength(24);
    expect(read.words.map(word => word.key)).toEqual(
      expect.arrayContaining([
        "botCheckFailed",
        "botCheckRetry",
        "fileTooLarge",
      ])
    );
    // Read as the system, without storing an empty document.
    expect(nextly.findSingle).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: VISITOR_WORDS_SLUG,
        overrideAccess: true,
        createIfMissing: false,
      })
    );
  });

  it("reads the language asked for, its saved words and the developer's beside them", async () => {
    const { get } = setup(
      {
        fr: { choose: "Faites votre choix…", retired: "x" },
        de: { other: "Sonstiges" },
      },
      { words: { fr: { submit: "Soumettre" } } }
    );
    const read = await get("?language=FR");
    expect(read.language).toBe("fr");
    expect(read.version).toBe("r1");
    const byKey = new Map(read.words.map(word => [word.key, word]));
    expect(byKey.get("choose")).toMatchObject({
      fallback: "Sélectionnez…",
      saved: "Faites votre choix…",
    });
    expect(byKey.get("submit")).toMatchObject({
      fallback: "Soumettre",
      fromCode: true,
      saved: "",
    });
    expect(byKey.has("retired" as never)).toBe(false);
  });

  it("shows a regional language's default as visitors read it, a saved base-language word included", async () => {
    const { get } = setup(
      { fr: { choose: "Votre choix…" }, "fr-ca": { other: "Autre chose" } },
      { words: { "fr-CA": { submit: "Soumettre" } } },
      undefined,
      ["fr", "fr-ca"]
    );
    const read = await get("?language=fr-CA");
    const byKey = new Map(read.words.map(word => [word.key, word]));
    // Left empty, the Canadian word is the saved French one.
    expect(byKey.get("choose")).toMatchObject({
      fallback: "Votre choix…",
      fromCode: false,
      saved: "",
    });
    // Its own saved word is not its default.
    expect(byKey.get("other")).toMatchObject({
      fallback: "Autre",
      saved: "Autre chose",
    });
    expect(byKey.get("submit")).toMatchObject({
      fallback: "Soumettre",
      fromCode: true,
    });
  });

  it("refuses a language the site does not serve", async () => {
    const { get } = setup(undefined);
    const error = await refusal(get("?language=de"));
    expect(error.code).toBe("VALIDATION_ERROR");
  });
});

describe("saving one language's words", () => {
  it("keeps the other languages, leaves blank words out, and saves from the version read", async () => {
    const { put, nextly } = setup(
      {
        fr: { other: "Autre chose" },
        en: { submit: "Ask us" },
        de: { other: "x" },
      },
      {}
    );
    const saved = await put({
      language: "fr",
      version: "r1",
      words: { choose: " Faites votre choix… ", other: "  " },
    });
    expect(nextly.updateSingle).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: VISITOR_WORDS_SLUG,
        overrideAccess: true,
        context: { ...VISITOR_WORDS_WRITE_CONTEXT },
        user: { id: "u1" },
        data: {
          // A language the site no longer serves is dropped as it is saved.
          words: {
            en: { submit: "Ask us" },
            fr: { choose: "Faites votre choix…" },
          },
          _rev: "r1",
        },
      })
    );
    expect(saved.message).toBe("Visitor words saved.");
    expect(saved.item.language).toBe("fr");
    expect(saved.item.version).toBe("r2");
  });

  it("removes a language's entry once every word is back to its default", async () => {
    const { put, nextly } = setup({ fr: { other: "Autre chose" } });
    await put({ language: "fr", version: "r1", words: { other: "" } });
    expect(nextly.updateSingle).toHaveBeenCalledWith(
      expect.objectContaining({ data: { words: {}, _rev: "r1" } })
    );
  });

  it("refuses a word that drops a placeholder, naming the word, and saves nothing", async () => {
    const { put, nextly } = setup({});
    const error = await refusal(
      put({
        language: "en",
        version: "r1",
        words: { hintRange: "Choose {min} to some." },
      })
    );
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.publicData).toMatchObject({
      errors: [
        {
          path: "words.hintRange",
          message: "Keep {max}: it shows the most picks.",
        },
      ],
    });
    expect(nextly.updateSingle).not.toHaveBeenCalled();
  });

  it("refuses a language the site does not serve, or a word forms do not show", async () => {
    const { put, nextly } = setup({});
    expect(
      (await refusal(put({ language: "de", version: "r1", words: {} }))).code
    ).toBe("VALIDATION_ERROR");
    expect(
      (
        await refusal(
          put({ language: "en", version: "r1", words: { retired: "x" } })
        )
      ).code
    ).toBe("VALIDATION_ERROR");
    expect(nextly.updateSingle).not.toHaveBeenCalled();
  });

  it("is refused, saying why, when someone else saved since it was read", async () => {
    const stale = vi.fn(async () => {
      throw new NextlyError({
        code: "STALE_VERSION",
        publicMessage: "Changed since you read it.",
      });
    });
    const { put } = setup({}, {}, stale);
    const error = await refusal(
      put({ language: "en", version: "r0", words: { other: "Else" } })
    );
    expect(error.code).toBe("CONFLICT");
    expect(error.publicMessage).toBe(VISITOR_WORDS_STALE_MESSAGE);
  });

  it("is refused when it read nothing saved and something now is", async () => {
    const { put, nextly } = setup({ en: { other: "Else" } });
    const error = await refusal(
      put({ language: "en", version: null, words: { other: "Another" } })
    );
    expect(error.code).toBe("CONFLICT");
    expect(nextly.updateSingle).not.toHaveBeenCalled();
  });
});
