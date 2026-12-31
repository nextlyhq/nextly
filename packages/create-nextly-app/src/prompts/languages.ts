/**
 * The languages the guided setup offers. A site can take any language tag
 * in Settings › Languages; here the list is every ISO 639-1 language, the
 * two-letter codes, which is what a person scrolling or typing a name is
 * looking for. Regional forms (pt-BR) are added in Settings › Languages.
 * English is first and is the main language; a different main language is
 * set in Settings › Languages too.
 */
import { MAIN_LANGUAGE } from "../plan/values";

import type { FlowOption } from "./flow/types";

/** ISO 639-1: every two-letter language code. */
const ISO_639_1 = (
  "aa ab ae af ak am an ar as av ay az ba be bg bi bm bn bo br bs ca ce ch " +
  "co cr cs cu cv cy da de dv dz ee el en eo es et eu fa ff fi fj fo fr fy " +
  "ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ia id ie ig ii ik io is it " +
  "iu ja jv ka kg ki kj kk kl km kn ko kr ks ku kv kw ky la lb lg li ln lo " +
  "lt lu lv mg mh mi mk ml mn mr ms mt my na nb nd ne ng nl nn no nr nv ny " +
  "oc oj om or os pa pi pl ps pt qu rm rn ro ru rw sa sc sd se sg si sk sl " +
  "sm sn so sq sr ss st su sv sw ta te tg th ti tk tl tn to tr ts tt tw ty " +
  "ug uk ur uz ve vi vo wa wo xh yi yo za zh zu"
).split(" ");

/** A language's name in `locale`, or undefined where the runtime has none. */
function nameIn(locale: string, code: string): string | undefined {
  try {
    const name = new Intl.DisplayNames([locale], { type: "language" }).of(code);
    return name && name !== code ? name : undefined;
  } catch {
    return undefined;
  }
}

/** Upper-cases a name's first letter in its own language ("français"). */
function capitalised(name: string, code: string): string {
  return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
}

/**
 * One option per language: its English name as the label, its own name and
 * its code as the hint, so typing any of the three finds it. English comes
 * first, then any language given that the list lacks (a regional form such
 * as pt-BR, from `--languages`), so it can be unticked, then the rest from
 * A to Z.
 */
export function languageOptions(given: readonly string[] = []): FlowOption[] {
  const others: FlowOption[] = [];
  for (const code of ISO_639_1) {
    if (code === MAIN_LANGUAGE) continue;
    const label = nameIn("en", code);
    // A code the runtime can't name would show as two bare letters.
    if (!label) continue;
    const own = nameIn(code, code);
    const hint =
      own && own.toLocaleLowerCase(code) !== label.toLocaleLowerCase("en")
        ? `${capitalised(own, code)} · ${code}`
        : code;
    others.push({ value: code, label, hint });
  }
  others.sort((a, b) => a.label.localeCompare(b.label, "en"));
  const listed = new Set([
    MAIN_LANGUAGE,
    ...others.map(option => option.value),
  ]);
  const extra = [...new Set(given)]
    .filter(code => !listed.has(code))
    .map(code => ({
      value: code,
      label: nameIn("en", code) ?? code,
      hint: code,
    }));
  return [
    { value: MAIN_LANGUAGE, label: "English", hint: "the main language" },
    ...extra,
    ...others,
  ];
}
