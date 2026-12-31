/**
 * What the admin says about a collection or Single removed from code: that it
 * is no longer in the configuration, that it can be read but not changed, and
 * the next step for where its retirement stands.
 *
 * Words only, so the navigation's mark, the list screen and the editor say the
 * same thing from one place, and a test can read them without rendering.
 *
 * @module components/features/entries/removed-from-code-notice
 */

import type {
  RemovedFromCodeMark,
  RemovedFromCodeState,
} from "@admin/types/removed-from-code";

/**
 * One piece of a sentence: plain text, a file set as code, or a command, which
 * the notice offers to copy. A command is written whole, as a terminal in the
 * project runs it, so what is copied works where it is pasted.
 */
export type NoticePart = string | { code: string } | { command: string };

export interface RemovedFromCodeNoticeText {
  /** Names the entity and says it is no longer in the configuration. */
  summary: string;
  /** The next step for its state. */
  step: readonly NoticePart[];
  /** The ways on, where the step leaves a choice: one line each. */
  ways?: readonly (readonly NoticePart[])[];
}

export interface RemovedEntity {
  kind: "collection" | "single";
  /** The name a reader knows it by. */
  label: string;
  slug: string;
}

/** Whether the server marked this entity removed from code. */
export function isRemovedFromCode(
  entity: RemovedFromCodeMark | null | undefined
): boolean {
  return entity?.removedFromCode === true;
}

/** Whether a removed entity's main table is gone, so its entries cannot be read either. */
export function removedEntityHasNoTable(
  entity: RemovedFromCodeMark | null | undefined
): boolean {
  return (
    isRemovedFromCode(entity) && stateHasNoTable(entity?.removedFromCodeState)
  );
}

/** Whether `state` says the main table is gone. */
function stateHasNoTable(state: RemovedFromCodeState | undefined): boolean {
  switch (state?.state) {
    case "half-retired":
    case "retirement-unfinished":
    case "table-lost":
      return true;
    case "attempt-stopped":
      return !state.mainTablePresent;
    default:
      return false;
  }
}

/** `nextly <args>`, run through the project's own install of it. */
const nextly = (args: string): NoticePart => ({
  command: `npx nextly ${args}`,
});

/**
 * The command that writes the migration retiring `slug`, named for it:
 * `migrate:create` refuses to run without a name.
 *
 * The name is spelled as that command spells the file's: lower-case letters
 * and digits, every other run of characters one underscore. So it is always one
 * it takes, whatever the slug holds, and nothing in it means anything to a
 * terminal.
 */
function retireCommand(slug: string): NoticePart {
  const name = `retire_${slug}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/_$/, "");
  return nextly(`migrate:create ${name}`);
}

/**
 * `file` as one word of a command. The names Nextly writes need nothing; one a
 * person gave a file may hold a space or a character a terminal acts on.
 */
function asArgument(file: string): string {
  return /^[A-Za-z0-9._-]+$/.test(file)
    ? file
    : `"${file.replace(/["\\$`]/g, "\\$&")}"`;
}

/** The ways on a state leaves to choose between, or none. */
function waysFor(
  state: RemovedFromCodeState | undefined
): NoticePart[][] | undefined {
  if (state?.state !== "attempt-stopped") return undefined;
  const file = asArgument(state.migration);
  return [
    [
      "Finish its remaining statements by hand, then run ",
      nextly(`migrate:resolve --applied ${file}`),
      ".",
    ],
    [
      "Or reverse the statements that ran, then run ",
      nextly(`migrate:resolve --failed-cleanup ${file}`),
      " and ",
      nextly("migrate"),
      ".",
    ],
  ];
}

/** The step a state names. */
function stepFor(
  entity: RemovedEntity,
  state: RemovedFromCodeState | undefined
): NoticePart[] {
  switch (state?.state) {
    case "not-dropped":
      return [
        "To retire it, run ",
        retireCommand(entity.slug),
        ", then ",
        nextly("migrate"),
        ". To keep it, declare it again in ",
        { code: "nextly.config.ts" },
        ".",
      ];
    case "drop-pending":
      return [
        "A migration that retires it is written but not applied yet. Run ",
        nextly("migrate"),
        " to apply ",
        { code: state.migration },
        ".",
      ];
    case "attempt-stopped":
      return [
        "An attempt to apply ",
        { code: state.migration },
        ", which retires it, stopped, or is still running. If it stopped, there are two ways on:",
      ];
    case "retirement-unfinished":
      return [
        "The migration ",
        { code: state.migration },
        " dropped its table, and its retirement is not finished. Run ",
        nextly("migrate"),
        " to finish it.",
      ];
    case "table-lost":
      return [
        "Its table was lost outside a migration. Run ",
        nextly("migrate:status"),
        ", which reports it. If its content is still needed, restore the database from a backup. Otherwise it can stay: nothing is served from it.",
      ];
    case "half-retired":
      return [
        "An earlier release left it part-retired: a migration dropped its table, and some of its records remain. Run ",
        nextly("prune"),
        ", which lists what remains.",
      ];
    default:
      return [
        "Run ",
        nextly("migrate:status"),
        " to see where its retirement stands.",
      ];
  }
}

/**
 * What can still be done with the entity's content, as the summary's last
 * sentence. Nothing where the main table is gone. After an attempt that
 * stopped part way, only that it cannot be changed: the attempt may have
 * dropped a table the read needs beside the main one.
 */
function access(
  entity: RemovedEntity,
  state: RemovedFromCodeState | undefined
): string {
  if (stateHasNoTable(state)) return "";
  const what = entity.kind === "single" ? "It" : "Its entries";
  return state?.state === "attempt-stopped"
    ? ` ${what} cannot be changed.`
    : ` ${what} can be read, but not changed.`;
}

/** The notice for `entity` in `state`. */
export function removedFromCodeNotice(
  entity: RemovedEntity,
  state: RemovedFromCodeState | undefined
): RemovedFromCodeNoticeText {
  if (state?.state === "plugin-removed")
    return pluginRemovedNotice(entity, state.plugin);
  const noun = entity.kind === "single" ? "Single" : "collection";
  const ways = waysFor(state);
  return {
    summary:
      `“${entity.label}” is no longer in the configuration: nextly.config.ts ` +
      `does not declare the ${noun} “${entity.slug}”.${access(entity, state)}`,
    step: stepFor(entity, state),
    ...(ways === undefined ? {} : { ways }),
  };
}

/**
 * The notice for an entity a plugin no longer in the configuration brought:
 * the plugin named, and adding it back as the way on. No retirement step is
 * named, since its data is kept until someone chooses to drop it.
 */
function pluginRemovedNotice(
  entity: RemovedEntity,
  plugin: string
): RemovedFromCodeNoticeText {
  const single = entity.kind === "single";
  return {
    summary:
      `“${entity.label}” comes from the plugin “${plugin}”, which is no longer in ` +
      `nextly.config.ts. ${single ? "It" : "Its entries"} can be read, but not changed.`,
    step: [
      `To change ${single ? "it" : "them"}, add the plugin back to `,
      { code: "nextly.config.ts" },
      ".",
    ],
  };
}

/** The notice as one plain sentence, for a tooltip or an accessible description. */
export function noticeAsText(notice: RemovedFromCodeNoticeText): string {
  const said = [notice.step, ...(notice.ways ?? [])]
    .map(line => line.map(partText).join(""))
    .join(" ");
  return `Removed from code. ${notice.summary} ${said}`;
}

/** The words of one piece, however it is drawn. */
function partText(part: NoticePart): string {
  if (typeof part === "string") return part;
  return "command" in part ? part.command : part.code;
}
