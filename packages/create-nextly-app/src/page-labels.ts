/**
 * The page labels a copied install command carries: `npx create-nextly-app
 * --from quickstart` names the page of nextlyhq.com it was copied from. The
 * list is fixed, and it is exported so the website tests its copy buttons
 * against it: a page can't carry a label the installer would drop. Anything
 * not on the list is kept only as `other`, so what someone types (an email
 * address, a URL) never goes further than this module.
 *
 * The label is sent only with the installer's `install_started` usage event.
 * It is never printed, written into the project, or kept in a preset.
 *
 * @experimental
 */
import {
  pageLabelFrom,
  type PAGE_LABELS as CATALOG_PAGE_LABELS,
} from "@nextlyhq/telemetry";

/** A page the usage-data catalog lists, without its two fallbacks. */
type CatalogPage = Exclude<
  (typeof CATALOG_PAGE_LABELS)[number],
  "other" | "none"
>;

// Written out here, not read from the catalog, so the published types carry
// the list itself: the catalog is bundled into the installer, not published
// with it. `PAGE_LABELS` below refuses a label the catalog doesn't list, and
// the return type of `pageLabelOf` refuses one the catalog adds but this
// leaves out, so the two lists can't drift apart.
const LABELS = [
  "home",
  "quickstart",
  "installation",
  "docs",
  "blog",
  "llms",
  "readme",
] as const;

/**
 * A page an install command can be copied from.
 *
 * @experimental
 */
export type PageLabel = (typeof LABELS)[number];

/**
 * What a run records for `--from`: a listed page, `other` for anything else,
 * `none` when no label was given.
 *
 * @experimental
 */
export type RecordedPageLabel = PageLabel | "other" | "none";

/**
 * The fixed list of page labels, in order. Frozen, so no importer can add
 * to it at run time.
 *
 * @experimental
 */
export const PAGE_LABELS: readonly PageLabel[] = Object.freeze([
  ...LABELS,
] satisfies CatalogPage[]);

/**
 * The label a run records for the value given to `--from`: the label when it
 * names a listed page (whatever its case or surrounding spaces), `none` when
 * none was given, `other` for anything else. The usage-data catalog's own
 * rule, so the installer and the sender can never disagree.
 *
 * @experimental
 */
export function pageLabelOf(raw: string | undefined): RecordedPageLabel {
  return pageLabelFrom(raw);
}

/** The flag, as typed alone or as `--from=<label>`. */
const FLAG = "--from";

/**
 * The arguments without `--from` and its value, for the command a run shows
 * (the `--json` document's `command`). Read as the parser reads them: the
 * argument after `--from` is its value even when it starts with a dash, and
 * nothing after `--` is a flag.
 */
export function withoutPageLabel(args: readonly string[]): string[] {
  const kept: string[] = [];
  let value = false;
  for (const [index, arg] of args.entries()) {
    if (value) {
      // The label itself, whatever it looks like.
      value = false;
      continue;
    }
    if (arg === "--") {
      kept.push(...args.slice(index));
      break;
    }
    if (arg === FLAG) value = true;
    else if (!arg.startsWith(`${FLAG}=`)) kept.push(arg);
  }
  return kept;
}
