/**
 * The values a restore gives the field-group instances a document holds,
 * judged as an update judges an instance it holds.
 *
 * A person's update of an entry saves each field-group instance through the
 * field group's own write, which judges an instance the entry holds by the
 * group's rules for an update and one it does not hold as a create. A
 * restore writes its instances in exact mode, judged as made, so over a
 * document the target holds this judges the instances it already holds the
 * way that update would: each value the group's rules deny is kept as held,
 * and so differs from the one given, which the restore refuses by name.
 *
 * @module domains/data/restore-write/held-instances
 */
import type { FieldConfig } from "../../../collections/fields/types";
import { keepDeniedAtStored } from "../../../shared/lib/denied-change";
import { applyFieldGroupWriteAccessToDocument } from "../../field-groups/field-group-write-access";
import type { FieldGroupWriteAccess } from "../../field-groups/services/field-group-mutation-service";
import { shapeDefinitionsIn } from "../../versions/draft-save";
import type { ComponentSchemas } from "../../versions/restore-snapshot";

/**
 * `data`, in place, with each value the field groups' rules deny on an
 * instance `held` holds kept as held: the values of a document the target
 * holds, judged by the update its field groups' writes would run.
 */
export async function keepDeniedInstanceValuesAtHeld(args: {
  data: Record<string, unknown>;
  /** The document as the target holds it, with its field groups' instances. */
  held: Record<string, unknown>;
  fields: readonly FieldConfig[];
  /** The field groups' schemas, by slug (`resolveComponentSchemas`). */
  schemas: ComponentSchemas;
  access: FieldGroupWriteAccess;
}): Promise<void> {
  const { kept } = await keepDeniedAtStored({
    update: args.data,
    stored: args.held,
    // A restore writes what a version holds, never refused for rows without ids.
    idlessCopies: "keep",
    // Each instance told by its field, as the restore's write judges it.
    definitions: shapeDefinitionsIn(
      args.fields,
      slug => args.schemas.get(slug)?.fields
    ),
    applyRules: document =>
      applyFieldGroupWriteAccessToDocument({
        document,
        fields: args.fields,
        fieldGroupFields: { get: slug => args.schemas.get(slug)?.fields },
        access: args.access,
        live: args.held,
      }),
  });
  // In place: the caller holds this object.
  for (const key of Object.keys(args.data)) delete args.data[key];
  Object.assign(args.data, kept);
}
