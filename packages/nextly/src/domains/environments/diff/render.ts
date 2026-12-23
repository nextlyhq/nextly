/**
 * The two comparisons as people read them: `data diff` as terminal text and
 * as a Markdown summary to paste into a pull request, `sites diff` as
 * terminal text. `--json` prints the comparison itself, so it needs nothing
 * here.
 *
 * Every text a site sent has already been made safe to print (control
 * characters removed) where the command read the site's answer; Markdown
 * also escapes what would break a table or add markup.
 *
 * @module domains/environments/diff/render
 * @experimental
 */
import type { ContentDiff, EntryRef, ScopeDiff } from "./content";
import type { SetupDiff } from "./setup";

/** The most entries of one kind (added, changed, missing) a summary lists. */
const LISTED = 20;

const KIND_HEADINGS: Record<ScopeDiff["kind"], string> = {
  collection: "Collections",
  single: "Singles",
};

/** A count as shown: a dash where the person may not read the scope there. */
function countOf(count: number | null): string {
  return count === null ? "-" : String(count);
}

/** An entry as a line names it: its id, then its title where readable. */
function entryName(entry: EntryRef): string {
  return entry.title === null ? entry.id : `${entry.id}  ${entry.title}`;
}

/** What one scope's comparison comes to, in a few words. */
function scopeSummary(scope: ScopeDiff, diff: ContentDiff): string {
  switch (scope.state) {
    case "only-from":
      // A site leaves out what the person may not read there, so a scope
      // missing from one side may be one they can't see: said both ways.
      return `not on ${diff.to.site}, or you may not read it there`;
    case "only-to":
      return `not on ${diff.from.site}, or you may not read it there`;
    case "not-readable": {
      const where = [
        ...(scope.from.readable ? [] : [diff.from.site]),
        ...(scope.to.readable ? [] : [diff.to.site]),
      ];
      return `not compared: you may not read it on ${where.join(" or ")}`;
    }
    case "same":
      return "same";
    case "differs": {
      const parts = [
        ...(scope.added.length > 0 ? [`${scope.added.length} added`] : []),
        ...(scope.changed.length > 0
          ? [`${scope.changed.length} changed`]
          : []),
        ...(scope.missing.length > 0
          ? [`${scope.missing.length} missing`]
          : []),
      ];
      return parts.length === 0 ? "counts differ" : parts.join(", ");
    }
  }
}

/** Up to `LISTED` lines of one kind of entry, then how many more there are. */
function listedLines<T extends EntryRef>(
  entries: readonly T[],
  mark: string,
  kind: string,
  line: (entry: T) => string
): string[] {
  const lines = entries
    .slice(0, LISTED)
    .map(entry => `      ${mark} ${line(entry)}`);
  if (entries.length > LISTED) {
    lines.push(
      `      … and ${entries.length - LISTED} more ${kind} (--json lists every one)`
    );
  }
  return lines;
}

/**
 * `data diff` as terminal text: each side's site and schema version, then
 * per collection and Single its counts and what differs, the entries
 * listed under it.
 *
 * @experimental
 */
export function contentText(diff: ContentDiff): string[] {
  const lines = [
    `${diff.from.site} → ${diff.to.site}`,
    `  schema version  ${diff.from.schemaVersion ?? "none"} → ${diff.to.schemaVersion ?? "none"}`,
  ];
  if (diff.same) {
    lines.push(
      "",
      `${diff.from.site} and ${diff.to.site} hold the same content, as far as you may read it.`
    );
    return lines;
  }
  const width = Math.max(...diff.scopes.map(scope => scope.slug.length));
  for (const kind of ["collection", "single"] as const) {
    const scopes = diff.scopes.filter(scope => scope.kind === kind);
    if (scopes.length === 0) continue;
    lines.push("", KIND_HEADINGS[kind]);
    for (const scope of scopes) {
      lines.push(
        `  ${scope.slug.padEnd(width)}  ${countOf(scope.from.count)} → ${countOf(scope.to.count)}  ${scopeSummary(scope, diff)}`
      );
      lines.push(
        ...listedLines(scope.added, "+", "added", entryName),
        ...listedLines(
          scope.changed,
          "~",
          "changed",
          entry => `${entryName(entry)}  (${entry.fields.join(", ")})`
        ),
        ...listedLines(scope.missing, "-", "missing", entryName)
      );
      if (scope.notCompared.length > 0) {
        lines.push(
          `      not compared, readable on one site only: ${scope.notCompared.join(", ")}`
        );
      }
    }
  }
  const differing = diff.scopes.filter(scope => scope.state !== "same").length;
  lines.push(
    "",
    `${differing} of ${diff.scopes.length} collections and Singles differ. + added on ${diff.to.site}, ~ changed, - missing from ${diff.to.site}.`
  );
  return lines;
}

/**
 * `text` as one Markdown table cell or list item: on one line, with every
 * character that would end the cell, open markup or start HTML escaped.
 *
 * @experimental
 */
export function markdownCell(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/[\\`*_[\]|#]/g, character => `\\${character}`)
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .trim();
}

/**
 * `data diff` as Markdown for a pull request: a table of every collection
 * and Single, then the entries that differ under each heading.
 *
 * @experimental
 */
export function contentMarkdown(diff: ContentDiff): string[] {
  const from = markdownCell(diff.from.site);
  const to = markdownCell(diff.to.site);
  const lines = [
    `### Content: ${from} → ${to}`,
    "",
    `Schema version: ${markdownCell(diff.from.schemaVersion ?? "none")} → ${markdownCell(diff.to.schemaVersion ?? "none")}`,
    "",
  ];
  if (diff.same) {
    lines.push(
      `${from} and ${to} hold the same content, as far as the person comparing may read it.`
    );
    return lines;
  }
  lines.push(
    `| | ${from} | ${to} | Added | Changed | Missing |`,
    "|---|---:|---:|---:|---:|---:|"
  );
  for (const scope of diff.scopes) {
    const name =
      scope.kind === "single"
        ? `Single: ${markdownCell(scope.slug)}`
        : markdownCell(scope.slug);
    // A scope compared shows its three counts; one that wasn't says why
    // once, across the three cells.
    const compared = scope.state === "same" || scope.state === "differs";
    const cells = compared
      ? [scope.added, scope.changed, scope.missing].map(entries =>
          String(entries.length)
        )
      : [markdownCell(scopeSummary(scope, diff)), "", ""];
    lines.push(
      `| ${name} | ${countOf(scope.from.count)} | ${countOf(scope.to.count)} | ${cells.join(" | ")} |`
    );
  }
  for (const scope of diff.scopes) {
    if (scope.state !== "differs") continue;
    const items = [
      ...scope.added
        .slice(0, LISTED)
        .map(entry => `- Added: ${markdownCell(entryName(entry))}`),
      ...scope.changed
        .slice(0, LISTED)
        .map(
          entry =>
            `- Changed: ${markdownCell(entryName(entry))} (${markdownCell(entry.fields.join(", "))})`
        ),
      ...scope.missing
        .slice(0, LISTED)
        .map(entry => `- Missing: ${markdownCell(entryName(entry))}`),
    ];
    const more =
      Math.max(0, scope.added.length - LISTED) +
      Math.max(0, scope.changed.length - LISTED) +
      Math.max(0, scope.missing.length - LISTED);
    if (items.length === 0) continue;
    lines.push("", `#### ${markdownCell(scope.slug)}`, "", ...items);
    if (more > 0) lines.push(`- … and ${more} more`);
  }
  return lines;
}

/**
 * `sites diff` as terminal text: a row per fact with both sides' values, a
 * `≠` before each that differs, then any warning.
 *
 * @experimental
 */
export function setupText(diff: SetupDiff): string[] {
  const factWidth = Math.max(4, ...diff.rows.map(row => row.fact.length));
  const fromWidth = Math.max(
    diff.from.site.length,
    ...diff.rows.map(row => row.from.length)
  );
  const line = (mark: string, fact: string, from: string, to: string) =>
    `${mark} ${fact.padEnd(factWidth)}  ${from.padEnd(fromWidth)}  ${to}`.trimEnd();
  const lines = [
    line(" ", "", diff.from.site, diff.to.site),
    // `≠` marks a fact that differs, `?` one the person may not be told on a site.
    ...diff.rows.map(row =>
      line(
        row.differs ? "≠" : row.compared ? " " : "?",
        row.fact,
        row.from,
        row.to
      )
    ),
  ];
  if (diff.sharedStorage === null) {
    lines.push(
      "",
      "Whether they share storage is not known: a site has no storage fingerprint yet."
    );
  }
  for (const warning of diff.warnings) lines.push("", `Warning: ${warning}`);
  const uncompared = diff.rows.filter(row => !row.compared).length;
  lines.push(
    "",
    diff.same
      ? `${diff.from.site} and ${diff.to.site} are set up alike.`
      : `${diff.rows.filter(row => row.differs).length} of ${diff.rows.length} facts differ.${
          uncompared === 0
            ? ""
            : ` ${uncompared} could not be compared: you may not be told them on a site.`
        }`
  );
  return lines;
}
