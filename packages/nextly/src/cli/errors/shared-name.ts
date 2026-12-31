/**
 * A name that several things have, as a refusal's data says it (`SharedNamePublicData`): read
 * back from an error's data, and written for a person at a terminal.
 *
 * @module cli/errors/shared-name
 */
import type {
  PublicData,
  SharedNamePublicData,
} from "../../errors/public-data";

/** The most things of one name a refusal is read for, and the longest each of their texts. */
const CHOICES_MOST = 10;
const TEXT_MOST = 2_000;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

/**
 * The shared name `data` tells of, each text made safe by `safe`, or undefined where it tells of
 * none. `data` can come from a site, so nothing of it is taken as given.
 */
export function sharedNameIn(
  data: unknown,
  safe: (text: string) => string
): SharedNamePublicData | undefined {
  const shared = isRecord(data) ? data.sharedName : undefined;
  if (
    !isRecord(shared) ||
    shared.kind !== "folder" ||
    typeof shared.count !== "number" ||
    !Array.isArray(shared.choices)
  ) {
    return undefined;
  }
  const text = (value: string) => safe(value).slice(0, TEXT_MOST);
  const choices = shared.choices
    .slice(0, CHOICES_MOST)
    .flatMap((choice: unknown) =>
      isRecord(choice) &&
      typeof choice.id === "string" &&
      typeof choice.path === "string"
        ? [{ id: text(choice.id), path: text(choice.path) }]
        : []
    );
  return { sharedName: { kind: "folder", count: shared.count, choices } };
}

/** The things of one name an error's data tells of, for a person: where each is, and its ID. */
export function sharedNameWhy(data: PublicData): string | undefined {
  const shared = sharedNameIn(data, text => text)?.sharedName;
  if (shared === undefined || shared.choices.length === 0) return undefined;
  const more = shared.count - shared.choices.length;
  const named = shared.choices.map(
    ({ id, path }) => `${JSON.stringify(path)} (${id})`
  );
  return `They are ${named.join(", ")}${more > 0 ? `, and ${String(more)} more` : ""}.`;
}
