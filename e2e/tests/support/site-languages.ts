/**
 * The site's languages, on a playground that keeps them in Settings
 * (`E2E_LANGUAGES_UNLOCKED_ONLY=1`): read and changed through the API. Its
 * specs share one server and so one list; each takes `LOCK.languages`.
 *
 * @module tests/support/site-languages
 */
import { expect, type APIRequestContext } from "@playwright/test";

const LANGUAGES = "/admin/api/languages";

export interface StoredLanguage {
  code: string;
  label: string;
  direction: "ltr" | "rtl";
  fallback: string[];
  position: number;
  isDefault: boolean;
  active: boolean;
}

/** The languages as the API answers them now, in order, the removed ones included. */
export async function languagesOf(
  api: APIRequestContext
): Promise<{ lockedByConfig: boolean; languages: StoredLanguage[] }> {
  const read = await api.get(LANGUAGES);
  expect(read.ok(), await read.text()).toBe(true);
  const body = (await read.json()) as {
    items: StoredLanguage[];
    meta: { lockedByConfig: boolean };
  };
  return { lockedByConfig: body.meta.lockedByConfig, languages: body.items };
}

/** The active languages' codes, in the site's order. */
export async function activeCodes(api: APIRequestContext): Promise<string[]> {
  return (await languagesOf(api)).languages
    .filter(language => language.active)
    .sort((a, b) => a.position - b.position)
    .map(language => language.code);
}

/** Makes one change through the API, which must be saved. */
async function change(
  api: APIRequestContext,
  data: Record<string, unknown>
): Promise<void> {
  const saved = await api.post(LANGUAGES, { data });
  expect(saved.ok(), await saved.text()).toBe(true);
}

/**
 * Puts the site back to English alone, its default, from wherever an earlier
 * spec or attempt stopped: English added back if it was removed, made the
 * default again, every other language removed. Changes nothing on a site that
 * already has English alone, as a first attempt's has.
 */
export async function startWithEnglishAlone(
  api: APIRequestContext
): Promise<void> {
  let { languages } = await languagesOf(api);
  const english = languages.find(each => each.code === "en");
  if (english && !english.active) {
    await change(api, { kind: "add", code: "en", label: "English" });
    ({ languages } = await languagesOf(api));
  }
  const current = languages.find(each => each.isDefault && each.active);
  if (current && current.code !== "en") {
    await change(api, { kind: "setDefault", code: "en", confirmed: true });
  }
  for (const other of languages.filter(
    each => each.active && each.code !== "en"
  )) {
    await change(api, { kind: "remove", code: other.code });
  }
  expect(await activeCodes(api)).toEqual(["en"]);
}
