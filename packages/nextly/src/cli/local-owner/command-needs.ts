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

/** A permission a command needs. */
export type CommandNeed =
  /** A system permission, spelled as stored: `delete-media`. */
  | { kind: "system"; action: string; resource: string }
  /** An action on a collection or a Single, asked through its gate. */
  | {
      kind: "entity";
      action: "read" | "update";
      entity: { kind: "collection" | "single"; slug: string };
    };

/** The options a command's needs may depend on, as Commander parsed them. */
type CommandOptions = Readonly<Record<string, unknown>>;

/** The slugs of the configuration's Singles and field groups, for telling a slug's kind. */
export interface ConfiguredSlugs {
  singles: ReadonlySet<string>;
  fieldGroups: ReadonlySet<string>;
}

const system = (action: string, resource: string): CommandNeed => ({
  kind: "system",
  action,
  resource,
});

/**
 * `i18n:restore`'s need: an update of the entity it restores into, of the kind `--kind` names or
 * the configuration gives the slug. A field group's archive restores into every entity using it,
 * a change to the site's structure, so it needs `update-settings`.
 */
function restoreNeeds(
  options: CommandOptions,
  configured: ConfiguredSlugs
): CommandNeed[] {
  const slug = options.collection;
  if (typeof slug !== "string" || slug === "") return [];
  const kind =
    typeof options.kind === "string"
      ? options.kind
      : configured.singles.has(slug)
        ? "single"
        : configured.fieldGroups.has(slug)
          ? "field-group"
          : "collection";
  if (kind === "field-group") return [system("update", "settings")];
  return [
    {
      kind: "entity",
      action: "update",
      entity: { kind: kind === "single" ? "single" : "collection", slug },
    },
  ];
}

/** Each command that acts as a person, by its words, and what it needs. */
export const COMMAND_NEEDS: Readonly<
  Record<
    string,
    (options: CommandOptions, configured: ConfiguredSlugs) => CommandNeed[]
  >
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
