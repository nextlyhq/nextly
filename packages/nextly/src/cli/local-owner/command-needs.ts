/**
 * What each command that acts as a person needs that person to hold, as the admin would ask it of
 * them, so the gate can refuse a person who may not before the command reads or writes anything.
 *
 * A system permission (`delete-media`) is asked as stored; a collection's or a Single's is asked
 * through the access gate, its code-defined rule included (`permitted.ts`). The two workflow
 * commands are judged per collection and Single by the commands themselves, since what they may
 * list or move depends on which ones hold stranded documents: their entry needs nothing here.
 *
 * Every command that acts as a person has an entry; a test holds the two lists to each other.
 *
 * Light, as the classification beside it: it imports no database code.
 *
 * @module cli/local-owner/command-needs
 * @experimental
 */
import type { RunTarget } from "./setup-only";

/** A permission a command needs. */
export type CommandNeed =
  /** A system permission, spelled as stored: `delete-media`. */
  | { kind: "system"; action: string; resource: string }
  /** An action on a collection or a Single, asked through its gate. */
  | {
      kind: "entity";
      action: "read" | "update";
      entity: { kind: "collection" | "single"; slug: string };
      /**
       * The languages the command writes: one it names, kept under that name; the exact names it
       * will write, where it has read them; every language where it says none.
       */
      languages?: string | readonly string[];
    };

/** The options a command's needs may depend on, as Commander parsed them. */
type CommandOptions = Readonly<Record<string, unknown>>;

/** What the running command has said about its work before connecting. */
export interface RunFacts {
  target?: RunTarget;
}

const system = (action: string, resource: string): CommandNeed => ({
  kind: "system",
  action,
  resource,
});

/** The permission a change to the site's structure needs. */
const STRUCTURE = system("update", "settings");

/**
 * `i18n:restore`'s need: an update of the entity it chose to restore into, which it declares
 * before connecting, Builder-made entities included, in the language `--locale` names or every
 * language. A field group's archive restores into every
 * entity using it, a change to the site's structure, so it needs `update-settings`. A restore
 * that named no entity is held to that too, never let through on a guess from the slug.
 */
function restoreNeeds(options: CommandOptions, run: RunFacts): CommandNeed[] {
  const target = run.target;
  if (target === undefined || target.kind === "fieldGroup") return [STRUCTURE];
  return [
    {
      kind: "entity",
      action: "update",
      entity: { kind: target.kind, slug: target.slug },
      // `--locale` restores that language alone; otherwise every archived language.
      ...(typeof options.locale === "string" && options.locale !== ""
        ? { languages: options.locale }
        : {}),
    },
  ];
}

/** Each command that acts as a person, by its words, and what it needs. */
export const COMMAND_NEEDS: Readonly<
  Record<string, (options: CommandOptions, run: RunFacts) => CommandNeed[]>
> = {
  // Plugins' durable event deliveries are background work: reported and abandoned by whoever
  // manages it in the admin.
  "events abandon": () => [system("manage", "background-jobs")],
  "events report": () => [system("manage", "background-jobs")],
  "i18n:restore": restoreNeeds,
  // Removing thumbnails and sizes deletes media files; reindexing rewrites the media records.
  "media orphans": () => [system("delete", "media")],
  "media remove-sizes": () => [system("delete", "media")],
  "media reindex-usage": () => [system("update", "media")],
  "webhooks:prune": () => [system("delete", "webhooks")],
  // Judged per collection and Single by the commands themselves.
  "workflow:move-stranded": () => [],
  "workflow:stranded": () => [],
};
