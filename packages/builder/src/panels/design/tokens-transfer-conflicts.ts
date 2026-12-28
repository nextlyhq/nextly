/**
 * How a variable the file and the site both hold differs, field by field,
 * as the import preview lists it under "Different from this site".
 *
 * Its own module so the import's planning (`tokens-transfer`) and the
 * preview's offer to drop the dark values a changed colour would keep
 * (`import-dark-values`) read one answer.
 *
 * @module tokens-transfer-conflicts
 */
import type { SiteToken } from "@nextlyhq/blocks-engine";

import { DARK_VALUE_WORDS } from "../../glossary/editor-words";

/** One field a conflict differs in: the site's value and the file's. */
export interface ConflictField {
  readonly field: string;
  readonly mine: string;
  readonly imported: string;
  /**
   * Set on a colour's Dark row where the file changes its light value and
   * states no dark one, so the site's dark value stays beside a light value
   * it was never paired with. The preview may offer to drop it.
   */
  readonly keptDark?: true;
}

/** Whether both sides state something and the statements differ. */
function differs(
  mine: string | undefined,
  theirs: string | undefined
): boolean {
  return mine !== undefined && theirs !== undefined && mine !== theirs;
}

/**
 * Each field the site's variable and the file's state differently. Kind, code
 * name and light value always count; dark value, name and description count
 * only where both state one, since one side leaving a field unset is the file
 * filling it in rather than contradicting it.
 *
 * `imported` is the token applying would store, the file's laid onto the
 * site's; `stated` is the file's own, which says whether a dark value came
 * from the file. A colour whose light value changes while its dark value
 * stays only because the file has none gets a Dark row saying so: a
 * light-only palette would otherwise leave dark mode on the old colours
 * with nothing in the preview to show it.
 */
export function conflictFields(
  mine: SiteToken,
  imported: SiteToken,
  stated: SiteToken
): ConflictField[] {
  const fields: ConflictField[] = [];
  const note = (field: string, a: string | undefined, b: string | undefined) =>
    fields.push({ field, mine: a ?? "none", imported: b ?? "none" });
  if (mine.kind !== imported.kind) note("Kind", mine.kind, imported.kind);
  if (mine.name !== imported.name) note("Code name", mine.name, imported.name);
  const lightChanges = mine.values.light !== imported.values.light;
  if (lightChanges) note("Light", mine.values.light, imported.values.light);
  if (differs(mine.values.dark, imported.values.dark)) {
    note("Dark", mine.values.dark, imported.values.dark);
  } else if (
    lightChanges &&
    imported.kind === "color" &&
    mine.values.dark !== undefined &&
    stated.values.dark === undefined
  ) {
    fields.push({
      field: "Dark",
      mine: mine.values.dark,
      imported: DARK_VALUE_WORDS.kept,
      keptDark: true,
    });
  }
  if (differs(mine.label, imported.label)) {
    note("Name", mine.label, imported.label);
  }
  if (differs(mine.description, imported.description)) {
    note("Description", mine.description, imported.description);
  }
  return fields;
}
