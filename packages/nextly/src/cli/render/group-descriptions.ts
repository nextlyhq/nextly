/**
 * The help line of each of core's command groups the CLI builds from the operation list. A group
 * is made for the first operation under it, which says nothing about the group itself, so its
 * line comes from here: the one place it is set, kept as the group's line was when it was
 * registered by hand. A group not named here, a plugin's among them, has no line of its own.
 */
const CORE_GROUP_DESCRIPTIONS: Readonly<Record<string, string>> = {
  content:
    "Read entries and Singles, see their fields, and save changes as drafts (experimental)",
  sites: "Save live sites by name, and list and remove them (experimental)",
  workflows:
    "See a review workflow, where a document stands in it and what waits for you (experimental)",
  telemetry: "Manage anonymous CLI telemetry",
};

/** The help line of the group the words `path` lead to from `nextly`, where core gives it one. */
export function coreGroupDescription(
  path: readonly string[]
): string | undefined {
  return Object.hasOwn(CORE_GROUP_DESCRIPTIONS, path.join(" "))
    ? CORE_GROUP_DESCRIPTIONS[path.join(" ")]
    : undefined;
}
