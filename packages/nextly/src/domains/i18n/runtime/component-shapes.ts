/**
 * The shapes of repeaters and groups that place a component inside, read with the component's
 * fields.
 *
 * Such a container holds its component's values inline in its rows, so what it translates inside
 * depends on that component's fields, which the registry holds (`placesComponent`). Its companion
 * ref carries a shape of its own text alone and the container's definition; each path that splits
 * or puts back its value first reads the shape again here, on its own transaction handle.
 *
 * @module domains/i18n/runtime/component-shapes
 */
import { getService } from "../../../di";
import { addressableFields } from "../../../shared/addressable-fields";
import { directComponentFields } from "../../field-groups/direct-component-fields";
import { extractFieldGroupReferences } from "../../field-groups/storage/field-group-field-type";
import type { ComponentSchemas } from "../../versions/restore-snapshot";
import type { LocalizedFieldRef } from "../companion-join";
import { storesPerLanguage } from "../per-language-storage";
import {
  componentStructureShape,
  hasTranslationColumn,
  type ComponentFieldsOf,
  placesComponent,
  shapeBeforeComponents,
  sharedStructureShape,
  type SharedStructureShape,
  type StructuredField,
} from "../shared-structure";

/**
 * `refs` with the shape of each container placing a component read again with that component's
 * fields, as the registry holds them now (read on `executor`, the caller's transaction handle
 * where it holds one): its text inside a row is then split into the language's overlay and put
 * back on read. A component whose fields cannot be read leaves the shape as it was; a component
 * field the definition no longer has is no longer read from an overlay, and a new one falls back
 * through the chain as any value no language holds does. The refs as they are where none places a
 * component, with no read.
 */
export async function withComponentShapes(
  refs: readonly LocalizedFieldRef[],
  executor?: unknown
): Promise<LocalizedFieldRef[]> {
  const placing = refs.flatMap(ref =>
    ref.placingComponents ? [ref.placingComponents] : []
  );
  if (placing.length === 0) return [...refs];
  const { resolveComponentSchemas } = await import(
    "../../versions/restore-version"
  );
  const schemas = await resolveComponentSchemas(
    placing as Parameters<typeof resolveComponentSchemas>[0],
    executor
  );
  return withShapesFrom(refs, schemas);
}

/** {@link withComponentShapes} from `schemas`, for a caller that resolved the components already. */
export function withShapesFrom(
  refs: readonly LocalizedFieldRef[],
  schemas: ComponentSchemas
): LocalizedFieldRef[] {
  const fieldsOf = (slug: string) => {
    const schema = schemas.get(slug);
    return schema?.resolved === false ? undefined : schema?.fields;
  };
  return refs.map(ref =>
    ref.placingComponents
      ? {
          ...ref,
          sharedStructure:
            sharedStructureShape(ref.placingComponents, fieldsOf) ??
            shapeBeforeComponents(ref.placingComponents),
        }
      : ref
  );
}

/** `companion` with its refs' component shapes read (`withComponentShapes`); null as null. */
export async function withComponentShapesOf<
  T extends { localizedFields: LocalizedFieldRef[] },
>(companion: T | null, executor?: unknown): Promise<T | null> {
  if (!companion) return companion;
  if (!companion.localizedFields.some(ref => ref.placingComponents)) {
    return companion;
  }
  return {
    ...companion,
    localizedFields: await withComponentShapes(
      companion.localizedFields,
      executor
    ),
  };
}

/**
 * The shape of each component field of `fields` that is one itself — placed at the top level of
 * the document, where its instances are rows of their own tables — by field name: what it
 * translates inside, read through each component's own fields as the registry holds them (read on
 * `executor`), as {@link withComponentShapes} reads a ref's. A component whose text no language
 * keeps its own of (its values are one for every language) is read as one that translates nothing
 * of its own, so no unit lists its text; so is one whose fields cannot be read. A component placed
 * directly in one is read all the same, by its own definition: its instances are rows of its own
 * tables, which keep its text per language whatever the component around it keeps (as
 * `perLanguageFieldNames` counts it). A field placing components
 * that translate nothing at all has no shape here. A component field placed INSIDE a container is
 * no answer of this: its text is the container's own, and the container's shape holds it
 * (`containerShapesOf`). A group with no name is no container: it only lays its fields out, so
 * the placements it holds are read as the level's own, reached by flattening the fields through
 * it (`addressableFields`).
 */
export async function componentFieldShapesOf(
  fields: readonly unknown[],
  executor?: unknown
): Promise<Map<string, SharedStructureShape>> {
  const placing = namedFieldsOf(addressableFields(fields)).filter(field => {
    const { single, many } = extractFieldGroupReferences(field);
    return many !== undefined || single !== undefined;
  });
  if (placing.length === 0) return new Map();
  const { resolveComponentSchemas } = await import(
    "../../versions/restore-version"
  );
  const schemas = await resolveComponentSchemas(
    placing as unknown as Parameters<typeof resolveComponentSchemas>[0],
    executor
  );
  // Each component the shapes reach, the placing fields' slugs and, through their fields, each
  // one they place in turn: a component whose text no language keeps its own of contributes no
  // text, wherever it sits, so its fields are read as none at every depth.
  const keptPerLanguage = new Map<string, boolean>();
  const gateOf = async (slug: string): Promise<boolean> => {
    const known = keptPerLanguage.get(slug);
    if (known !== undefined) return known;
    // Read on `executor`, a write's transaction where one is open, as the schemas above are.
    const meta = await getService(
      "fieldGroupRegistryService"
    ).getComponentBySlug(slug, executor);
    const kept =
      meta !== null &&
      storesPerLanguage(meta) &&
      (meta.fields ?? []).some(
        field =>
          typeof field.name === "string" &&
          hasTranslationColumn(
            field as StructuredField & { name: string },
            true
          )
      );
    keptPerLanguage.set(slug, kept);
    return kept;
  };
  const pending = [...new Set(schemas.keys())];
  while (pending.length > 0) {
    const slug = pending.shift() as string;
    await gateOf(slug);
    const schema = schemas.get(slug);
    const own = schema?.resolved === false ? undefined : schema?.fields;
    for (const field of own ?? []) {
      for (const placed of placedComponentSlugsOf(field)) {
        if (!keptPerLanguage.has(placed) && !pending.includes(placed)) {
          pending.push(placed);
        }
      }
    }
  }
  const fieldsOf = (slug: string): readonly StructuredField[] | undefined => {
    const schema = schemas.get(slug);
    const own = schema?.resolved === false ? undefined : schema?.fields;
    if (own === undefined) return undefined;
    if (keptPerLanguage.get(slug) === true) return own;
    // A component keeping no text of its own per language still holds the components placed
    // directly in it, each a row of its own table translated by its own definition: only those
    // are read, each through its own component's answer here, and the rest of its fields, one
    // value for every language, translate nothing. One placing none translates nothing at all.
    const placed = directComponentFields<StructuredField>(own);
    return placed.length > 0 ? placed : undefined;
  };
  const shapes = new Map<string, SharedStructureShape>();
  for (const field of placing) {
    const shape = componentStructureShape(field, fieldsOf);
    if (shape !== null) shapes.set(field.name, shape);
  }
  return shapes;
}

/** The field definitions of `fields` with a string name and type, in their order; the rest dropped. */
function namedFieldsOf(
  fields: readonly unknown[]
): (StructuredField & { name: string; type: string })[] {
  return fields.filter(
    (field): field is StructuredField & { name: string; type: string } =>
      typeof field === "object" &&
      field !== null &&
      typeof (field as { name?: unknown }).name === "string" &&
      typeof (field as { type?: unknown }).type === "string"
  );
}

/** The slugs of the components one field places: one, a zone's several, or none. */
function placedComponentSlugsOf(field: StructuredField): readonly string[] {
  const { single, many } = extractFieldGroupReferences(field);
  return many ?? (single === undefined ? [] : [single]);
}

/**
 * The shape of each container in `fields` that keeps its text inside, by field name, a container
 * placing a component read with that component's fields as the registry holds them (read on
 * `executor`), as {@link withComponentShapes} reads a ref's: a container whose only text is inside
 * a component is split by it too, and one whose component holds no text by its own text alone
 * (`shapeBeforeComponents`). For a path holding field definitions rather than companion refs, such
 * as a Single's first row.
 */
export async function containerShapesOf(
  fields: readonly unknown[],
  executor?: unknown
): Promise<Map<string, SharedStructureShape>> {
  const named = namedFieldsOf(fields);
  const placing = named.filter(field => placesComponent(field));
  let fieldsOf: ComponentFieldsOf | undefined;
  if (placing.length > 0) {
    const { resolveComponentSchemas } = await import(
      "../../versions/restore-version"
    );
    const schemas = await resolveComponentSchemas(
      placing as unknown as Parameters<typeof resolveComponentSchemas>[0],
      executor
    );
    fieldsOf = slug => {
      const schema = schemas.get(slug);
      return schema?.resolved === false ? undefined : schema?.fields;
    };
  }
  return new Map(
    named.flatMap(field => {
      const shape =
        sharedStructureShape(field, fieldsOf) ??
        (placesComponent(field) ? shapeBeforeComponents(field) : null);
      return shape ? [[field.name, shape] as const] : [];
    })
  );
}
