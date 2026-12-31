/**
 * Which grammar reads a given code language.
 *
 * One table, because two surfaces need the same answer and they must not
 * disagree about it: the code field's editor picks a grammar to parse as you
 * type, and a version comparison picks one to colour what it prints. Two maps
 * would agree on the day they were written and drift after — and the drift
 * would be invisible, because each looks correct beside its own caller.
 *
 * It answers with the grammar ALONE. An editor also wants linting, bracket
 * matching and completion, which a comparison has no use for; those stay with
 * the editor, where the `LanguageSupport` returned here supplies the parser
 * they hang off.
 *
 * Each grammar is a file of its own, fetched when its language is first asked
 * for: a field is written in one language, and the others would be downloaded
 * for nothing. So the answer comes a moment later than the text, and whoever
 * draws the text draws it at once, uncoloured.
 *
 * A language absent from the table answers null rather than falling back to a
 * near neighbour. Colouring SQL with a JavaScript grammar paints some of it
 * wrongly, and a reader has no way to tell which parts — worse than leaving it
 * uncoloured, which at least says nothing.
 *
 * @module lib/code-language
 */

import type { LanguageSupport } from "@codemirror/language";
import type { CodeLanguage } from "nextly/config";

const css = () => import("@codemirror/lang-css").then(m => m.css());
const html = () => import("@codemirror/lang-html").then(m => m.html());
const json = () => import("@codemirror/lang-json").then(m => m.json());
const markdown = () =>
  import("@codemirror/lang-markdown").then(m => m.markdown());
const python = () => import("@codemirror/lang-python").then(m => m.python());
const sql = () => import("@codemirror/lang-sql").then(m => m.sql());
const xml = () => import("@codemirror/lang-xml").then(m => m.xml());
const yaml = () => import("@codemirror/lang-yaml").then(m => m.yaml());
const javascript = (options: { jsx?: boolean; typescript?: boolean }) =>
  import("@codemirror/lang-javascript").then(m => m.javascript(options));

/**
 * Constructed on demand rather than held as values: a `LanguageSupport` carries
 * parser state, so sharing one instance between an editor and a comparison
 * rendering at the same time would have them reading each other's.
 *
 * `satisfies` rather than a type annotation, so a misspelled language is a
 * compile error while the table stays indexable by a plain string below.
 */
const GRAMMARS = {
  // Shipped by one grammar with flags, which is how the package exposes them:
  // TypeScript is JavaScript's parser told to admit type syntax.
  javascript: () => javascript({ jsx: true }),
  jsx: () => javascript({ jsx: true }),
  typescript: () => javascript({ typescript: true }),
  tsx: () => javascript({ typescript: true, jsx: true }),
  json,
  html,
  // scss and less are supersets: the CSS grammar reads the parts they share and
  // leaves their own syntax uncoloured, which is the honest half-answer. A
  // wrong grammar would colour that syntax as something it is not.
  css,
  scss: css,
  less: css,
  python,
  sql,
  yaml,
  markdown,
  xml,
} satisfies Partial<Record<CodeLanguage, () => Promise<LanguageSupport>>>;

/**
 * The grammar for a language once its file is here, or null when nothing here
 * reads it. A later call for the same language fetches nothing.
 */
export async function codeLanguageSupport(
  language: string
): Promise<LanguageSupport | null> {
  const table: Record<string, () => Promise<LanguageSupport>> = GRAMMARS;
  return Object.hasOwn(table, language) ? table[language]() : null;
}
