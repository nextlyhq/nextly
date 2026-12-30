"use client";

/**
 * A code language's grammar for an editor on the page: null until its file has
 * come, so the editor is there to read and type in meanwhile, and colours the
 * text when it has.
 *
 * @module lib/use-code-language
 */
import type { LanguageSupport } from "@codemirror/language";
import { useEffect, useState } from "react";

import { codeLanguageSupport } from "./code-language";

/** The grammar of `language`, or null while it loads and where nothing reads it. */
export function useCodeLanguage(language: string): LanguageSupport | null {
  const [loaded, setLoaded] = useState<{
    language: string;
    support: LanguageSupport | null;
  } | null>(null);

  useEffect(() => {
    let live = true;
    codeLanguageSupport(language).then(
      support => {
        if (live) setLoaded({ language, support });
      },
      // Colour is the one thing lost where its file can't be fetched: the text
      // stays as readable and as writable as it is while the file is awaited.
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [language]);

  // A grammar that came for the language before this one reads nothing here.
  return loaded?.language === language ? loaded.support : null;
}
