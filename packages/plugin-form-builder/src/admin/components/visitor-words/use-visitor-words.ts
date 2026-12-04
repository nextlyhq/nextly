/**
 * The Visitor words screen's state: which language is shown, the author's
 * draft of its words, what stops them being saved, and the save itself.
 *
 * A draft is made from the first read of the language asked for, and never
 * from a read of the same language in the background, which would drop the
 * author's typing and the version the draft was read from. A save and a
 * reload set the draft themselves, from what is stored after them.
 *
 * @module admin/components/visitor-words/use-visitor-words
 */
import {
  apiErrorMessage,
  isApiError,
  readPluginRoute,
  toastMutationResult,
  usePluginRoute,
  validationIssues,
  writePluginRoute,
  type PluginRouteRead,
} from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useMemo, useState } from "react";

import type { VisitorWords } from "../../../utils/visitor-words";
import { wordProblem } from "../../../utils/word-check";
import {
  VISITOR_WORDS_ROUTE_PATH,
  type VisitorWordsRead,
  type VisitorWordsSave,
} from "../../../visitor-words-contract";

/** The plugin whose route the screen reads and saves through. */
const PLUGIN = "@nextlyhq/plugin-form-builder";

/** Each word's text, by its name. */
export type Words = Partial<Record<keyof VisitorWords, string>>;

/** What the screen is editing: one language's words, from one read. */
export interface Draft {
  readonly language: string;
  /** The version of the stored words the draft was read from. */
  readonly version: string | null;
  /** The words saved when it was read. */
  readonly saved: Words;
  /** The words as the author has them now. */
  readonly words: Words;
}

/** A language's name in the admin's language: "French (fr)". */
export function languageName(code: string): string {
  try {
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(code);
    return name !== undefined && name !== code ? `${name} (${code})` : code;
  } catch {
    return code;
  }
}

/** A language's name alone, for a sentence: "French". */
export function languageWord(code: string): string {
  return languageName(code).replace(/ \([^)]*\)$/, "");
}

/** The route's address for `language`, or for the site's default. */
function pathFor(language: string | null): string {
  return language === null
    ? VISITOR_WORDS_ROUTE_PATH
    : `${VISITOR_WORDS_ROUTE_PATH}?language=${encodeURIComponent(language)}`;
}

/** A draft of `read`'s language, as stored. */
function draftOf(read: VisitorWordsRead): Draft {
  const saved: Words = Object.fromEntries(
    read.words.map(word => [word.key, word.saved])
  );
  return {
    language: read.language,
    version: read.version,
    saved,
    words: saved,
  };
}

/** The words the author changed from what was saved, by name. */
function changedOf(draft: Draft | null): (keyof VisitorWords)[] {
  if (draft === null) return [];
  return (Object.keys(draft.words) as (keyof VisitorWords)[]).filter(
    key => (draft.words[key] ?? "").trim() !== (draft.saved[key] ?? "").trim()
  );
}

/** What stops each word being saved: its own check, or the route's refusal. */
function problemsOf(draft: Draft | null, refusals: Words): Words {
  const found: Words = {};
  for (const [key, text] of Object.entries(draft?.words ?? {}) as [
    keyof VisitorWords,
    string,
  ][]) {
    const problem = wordProblem(key, text) ?? refusals[key];
    if (problem !== undefined) found[key] = problem;
  }
  return found;
}

/** The words a refused save names, each with the route's reason. */
function refusalsOf(error: unknown): Words {
  const refused: Words = {};
  for (const issue of validationIssues(error)) {
    if (issue.path?.startsWith("words.") && issue.message !== undefined) {
      const key = issue.path.slice("words.".length) as keyof VisitorWords;
      refused[key] = issue.message;
    }
  }
  return refused;
}

/** How a save ended. */
type SaveOutcome =
  | { readonly kind: "saved"; readonly read: VisitorWordsRead | undefined }
  | { readonly kind: "stale"; readonly message: string }
  | { readonly kind: "refused"; readonly refusals: Words }
  | { readonly kind: "failed"; readonly message: string };

/** Save `draft`'s language, from the version it was read from. */
async function sendSave(draft: Draft): Promise<SaveOutcome> {
  const body: VisitorWordsSave = {
    language: draft.language,
    version: draft.version,
    words: draft.words,
  };
  try {
    const saved = await writePluginRoute<{ item?: VisitorWordsRead }>({
      plugin: PLUGIN,
      path: VISITOR_WORDS_ROUTE_PATH,
      method: "PUT",
      body,
    });
    return { kind: "saved", read: saved?.item };
  } catch (error) {
    // Someone else saved since the draft was read.
    if (isApiError(error) && error.status === 409) {
      return { kind: "stale", message: apiErrorMessage(error) };
    }
    const refusals = refusalsOf(error);
    return Object.keys(refusals).length > 0
      ? { kind: "refused", refusals }
      : { kind: "failed", message: apiErrorMessage(error) };
  }
}

/** What the screen shows above the words, apart from each word's own. */
export interface Notices {
  /** Someone else saved first. */
  readonly stale: string | null;
  /** A save or a read failed for another reason. */
  readonly failure: string | null;
}

const NO_NOTICES: Notices = { stale: null, failure: null };

/** The screen's state and what the author can do. */
export interface VisitorWordsState {
  readonly read: PluginRouteRead<VisitorWordsRead>;
  readonly draft: Draft | null;
  /** The read the rows are drawn from: the draft's own language's. */
  readonly shown: VisitorWordsRead | undefined;
  readonly changed: readonly (keyof VisitorWords)[];
  readonly problems: Words;
  readonly notices: Notices;
  readonly saving: boolean;
  /**
   * While a save or a reload is under way: its answer replaces the words, so
   * nothing is typed, put back or switched to under it.
   */
  readonly locked: boolean;
  /** A language chosen while changes are unsaved, waiting for the answer. */
  readonly switchTo: string | null;
  readonly choose: (language: string) => void;
  readonly keepEditing: () => void;
  readonly discardAndSwitch: () => void;
  readonly change: (key: keyof VisitorWords, text: string) => void;
  readonly cancel: () => void;
  readonly reload: () => void;
  readonly save: () => void;
}

/** The screen's state. */
export function useVisitorWords(): VisitorWordsState {
  // The language asked for; none reads the site's default.
  const [asked, setAsked] = useState<string | null>(null);
  const read = usePluginRoute<VisitorWordsRead>({
    plugin: PLUGIN,
    path: pathFor(asked),
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [switchTo, setSwitchTo] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [refusals, setRefusals] = useState<Words>({});
  const [notices, setNotices] = useState<Notices>(NO_NOTICES);

  const data = read.data;
  useEffect(() => {
    if (data === undefined) return;
    if (asked !== null && data.language !== asked) return;
    setDraft(current => current ?? draftOf(data));
  }, [data, asked]);

  const changed = changedOf(draft);
  const problems = useMemo(
    () => problemsOf(draft, refusals),
    [draft, refusals]
  );
  useEffect(() => leaveGuard(changed.length > 0), [changed.length]);

  const goTo = (language: string) => {
    setSwitchTo(null);
    setRefusals({});
    setNotices(NO_NOTICES);
    setDraft(null);
    setAsked(language);
  };
  /** The language as stored now, read past the cache, as the draft. */
  const readAgain = async (language: string) => {
    const fresh = await readPluginRoute<VisitorWordsRead>({
      plugin: PLUGIN,
      path: pathFor(language),
    });
    // Only over the draft of the language it read.
    if (fresh !== undefined) {
      setDraft(now =>
        now === null || now.language === fresh.language ? draftOf(fresh) : now
      );
    }
    read.refetch();
  };
  const settle = async (current: Draft, outcome: SaveOutcome) => {
    if (outcome.kind === "stale") {
      setNotices({ stale: outcome.message, failure: null });
    } else if (outcome.kind === "failed") {
      setNotices({ stale: null, failure: outcome.message });
    } else if (outcome.kind === "refused") {
      setRefusals(outcome.refusals);
    } else {
      toastMutationResult(
        `Visitor words saved for ${languageWord(current.language)}.`,
        undefined
      );
      // The save's own answer is what is stored now, with its new version: a
      // read made after it could already be someone else's save.
      if (outcome.read === undefined) await readAgain(current.language);
      else {
        // Only over the draft of the language it saved.
        const saved = outcome.read;
        setDraft(now =>
          now === null || now.language === saved.language ? draftOf(saved) : now
        );
        read.refetch();
      }
    }
  };

  return {
    read,
    draft,
    shown:
      draft !== null && data?.language === draft.language ? data : undefined,
    changed,
    problems,
    notices,
    saving,
    locked: saving || reloading,
    switchTo,
    choose: language => {
      if (language === draft?.language) return;
      if (changed.length > 0) setSwitchTo(language);
      else goTo(language);
    },
    keepEditing: () => setSwitchTo(null),
    discardAndSwitch: () => {
      if (switchTo !== null) goTo(switchTo);
    },
    change: (key, text) => {
      setDraft(current =>
        current === null
          ? current
          : { ...current, words: { ...current.words, [key]: text } }
      );
      setRefusals(({ [key]: _gone, ...rest }) => rest);
    },
    cancel: () =>
      setDraft(current =>
        current === null ? current : { ...current, words: current.saved }
      ),
    reload: () => {
      if (draft === null) return;
      setNotices(NO_NOTICES);
      setRefusals({});
      setReloading(true);
      readAgain(draft.language)
        .catch((error: unknown) =>
          setNotices({ stale: null, failure: apiErrorMessage(error) })
        )
        .finally(() => setReloading(false));
    },
    save: () => {
      if (draft === null) return;
      setSaving(true);
      setNotices(NO_NOTICES);
      void sendSave(draft)
        .then(outcome => settle(draft, outcome))
        .finally(() => setSaving(false));
    },
  };
}

/**
 * While `unsaved`, leaving the page asks first; the cleanup the effect runs
 * takes the question away again.
 */
function leaveGuard(unsaved: boolean): (() => void) | undefined {
  if (!unsaved) return undefined;
  const ask = (event: Event) => event.preventDefault();
  window.addEventListener("beforeunload", ask);
  return () => window.removeEventListener("beforeunload", ask);
}
