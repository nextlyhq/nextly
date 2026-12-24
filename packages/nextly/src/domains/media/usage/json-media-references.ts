/**
 * The `mediaReferences` each collection's and Single's own `json` fields
 * declare, as this boot's configuration declares them.
 *
 * Published from the configuration at every boot, because the registry keeps
 * a field's settings as data and a declaration is a function: the record of
 * where each media item is used reads them here, by the document's kind, slug
 * and field name, at every save, rebuild and backfill alike.
 *
 * @module domains/media/usage/json-media-references
 */
import type { JsonFieldMediaReferences } from "../../../collections/fields/types/json";
import { fieldsStoredOnRow } from "../../schema/services/field-column-descriptor";

import type { DeclaredJsonReferences } from "./media-references";
import type { UsageSubjectKind } from "./media-usage-store";

/** An entity of the configuration, as far as its declarations are read. */
interface DeclaringEntity {
  readonly slug?: unknown;
  readonly fields?: unknown;
}

// On `globalThis`, as the other boot-published maps are, so a server module
// graph loaded twice reads the one a boot published.
const holder = globalThis as {
  __nextly_jsonMediaReferences?: Map<string, JsonFieldMediaReferences>;
};
const declarations = (holder.__nextly_jsonMediaReferences ??= new Map());

/** A declaration's key: the document's kind and slug, and the field's name. */
function keyOf(kind: UsageSubjectKind, slug: string, field: string): string {
  return `${kind}\u0000${slug}\u0000${field}`;
}

/**
 * Each `json` field stored on `entity`'s own row that declares its media, by
 * name: one inside a group with no name is stored there too.
 */
function declaredFields(
  entity: DeclaringEntity
): [string, JsonFieldMediaReferences][] {
  const fields = Array.isArray(entity.fields) ? entity.fields : [];
  return fieldsStoredOnRow(fields as readonly unknown[]).flatMap(field => {
    const { type, name, mediaReferences } = (field ?? {}) as {
      type?: unknown;
      name?: unknown;
      mediaReferences?: unknown;
    };
    return type === "json" &&
      typeof name === "string" &&
      name !== "" &&
      typeof mediaReferences === "function"
      ? [[name, mediaReferences as JsonFieldMediaReferences]]
      : [];
  });
}

/**
 * Publish the declarations of this configuration's collections and Singles,
 * a plugin's included, replacing what an earlier boot published.
 */
export function publishJsonMediaReferences(config: {
  readonly collections?: readonly DeclaringEntity[];
  readonly singles?: readonly DeclaringEntity[];
}): void {
  declarations.clear();
  const publish = (
    kind: UsageSubjectKind,
    entities: readonly DeclaringEntity[] | undefined
  ) => {
    for (const entity of entities ?? []) {
      if (typeof entity.slug !== "string") continue;
      for (const [name, read] of declaredFields(entity)) {
        declarations.set(keyOf(kind, entity.slug, name), read);
      }
    }
  };
  publish("collection", config.collections);
  publish("single", config.singles);
}

/** The declarations a document's own fields make, read by field name. */
export function declaredJsonReferencesOf(subject: {
  readonly kind: UsageSubjectKind;
  readonly slug: string;
}): DeclaredJsonReferences {
  return name => declarations.get(keyOf(subject.kind, subject.slug, name));
}
