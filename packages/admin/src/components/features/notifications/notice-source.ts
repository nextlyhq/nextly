/**
 * Where an Inbox item came from, in the words a row shows beside its time:
 * the area of the admin that wrote it ("Releases", "Workflows"), or for a
 * plugin's kind, the plugin as the admin labels it ("Billing").
 *
 * A core kind is namespaced by the feature that writes it
 * (`releases.stopped`, `workflows.assigned`), so its first segment names that
 * feature; the row shows it as a word, never as the key. A plugin's kind is
 * namespaced by the plugin's slug, which is not its name, so the server's
 * `source` names it instead.
 *
 * @module components/features/notifications/notice-source
 */
import type { Notice } from "./notices-api";

/**
 * A core namespace whose name is not a word people read, and the word a row
 * shows for it. Only core kinds reach it: a plugin's item is named by its
 * `source` above, and no plugin may declare a kind in a core namespace.
 */
const CORE_SOURCE_WORDS: Readonly<Record<string, string>> = {
  i18n: "Translations",
};

/** The area or plugin an item comes from, as a row names it. */
export function noticeSource(notice: Pick<Notice, "kind" | "source">): string {
  if (notice.source) return notice.source.label;
  const namespace = notice.kind.split(".")[0] ?? "";
  if (Object.hasOwn(CORE_SOURCE_WORDS, namespace)) {
    return CORE_SOURCE_WORDS[namespace];
  }
  const words = namespace.replace(/[-_]+/g, " ").trim();
  if (words === "") return "";
  return words.charAt(0).toUpperCase() + words.slice(1);
}
