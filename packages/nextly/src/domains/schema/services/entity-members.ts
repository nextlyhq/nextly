/**
 * The members of a collection's entry, a Single's document and a field
 * group's value, in order, and what a create or update sends of them: decided
 * once for `generate:types` and the OpenAPI document alike, which render them
 * from here (as `field-shape.ts` decides each field's own shape).
 *
 * A member is either one the system writes (the id, the version, the
 * timestamps, the lifecycle status, a field group's type key) or the entity's
 * own fields, which `field-shape.ts` shapes.
 *
 * @module domains/schema/services/entity-members
 */
import type { FieldConfig } from "@nextly/collections";

import { LIFECYCLE_STATUSES } from "../../../lib/status-transition";
import type { DynamicCollectionRecord } from "../../../schemas/dynamic-collections/types";
import type { DynamicFieldGroupRecord } from "../../../schemas/dynamic-field-groups/types";
import type { DynamicSingleRecord } from "../../../schemas/dynamic-singles/types";
import { currentFieldGroupTypeKey } from "../../field-groups/storage/field-group-type-key";

import type { FieldShape } from "./field-shape";
import { hasLifecycleStatus } from "./generated-lifecycle";

/** A member the system writes, the same on every entity of its kind. */
export interface SystemMember {
  readonly kind: "system";
  readonly name: string;
  readonly shape: FieldShape;
  /** May be absent. Never null: the system writes a value or none. */
  readonly optional: boolean;
}

/** An entity's own fields, at their place among the system's members. */
export interface FieldMembers {
  readonly kind: "fields";
  readonly fields: readonly FieldConfig[];
}

export type EntityMember = SystemMember | FieldMembers;

const STRING: FieldShape = { kind: "string" };

function system(
  name: string,
  shape: FieldShape,
  optional = false
): SystemMember {
  return { kind: "system", name, shape, optional };
}

/** The row's id. */
const ID = system("id", STRING);

/**
 * The version a read gives a document, which an update sends back so a save
 * made since refuses it. Optional: a server that issues none leaves it off.
 */
const VERSION = system("_rev", STRING, true);

/**
 * The lifecycle status. Not optional and not nullable: the column is NOT NULL
 * with a default, so a read always has a value.
 */
const STATUS = system("status", {
  kind: "literals",
  values: LIFECYCLE_STATUSES,
});

/**
 * An update's choice to replace whatever is stored rather than send the
 * version it read: one of the two an update must say.
 */
export const OVERWRITE = system("_overwrite", { kind: "boolean" }, true);

/** A collection's entry: its id, its version, its fields, then what the system keeps. */
export function collectionMembers(
  collection: Pick<DynamicCollectionRecord, "fields" | "timestamps"> & {
    status?: boolean;
  }
): EntityMember[] {
  return [
    ID,
    VERSION,
    { kind: "fields", fields: collection.fields },
    ...(collection.timestamps
      ? [system("createdAt", STRING), system("updatedAt", STRING)]
      : []),
    ...(hasLifecycleStatus(collection) ? [STATUS] : []),
  ];
}

/** A Single's document: as a collection's entry, with only `updatedAt` kept. */
export function singleMembers(
  single: Pick<DynamicSingleRecord, "fields"> & { status?: boolean }
): EntityMember[] {
  return [
    ID,
    VERSION,
    { kind: "fields", fields: single.fields },
    system("updatedAt", STRING),
    ...(hasLifecycleStatus(single) ? [STATUS] : []),
  ];
}

/**
 * A field group's value: its id, the key naming which group it is (what a
 * reader narrows a several-group field by), then its fields.
 */
export function fieldGroupMembers(
  fieldGroup: Pick<DynamicFieldGroupRecord, "fields" | "slug">
): EntityMember[] {
  return [
    ID,
    system(currentFieldGroupTypeKey, {
      kind: "literals",
      values: [fieldGroup.slug],
    }),
    { kind: "fields", fields: fieldGroup.fields },
  ];
}

/**
 * What a collection's create leaves out of its entry, and whether the
 * lifecycle status comes back as optional. A create is never judged by
 * version, so it carries none, and the system writes the id and timestamps.
 * The status column has a default, so a create may leave it off.
 */
export function collectionCreateInput(
  collection: Pick<DynamicCollectionRecord, "timestamps"> & {
    status?: boolean;
  }
): { omits: string[]; optionalStatus: boolean } {
  const omits = ["id", "_rev"];
  if (collection.timestamps) omits.push("createdAt", "updatedAt");
  const optionalStatus = hasLifecycleStatus(collection);
  if (optionalStatus) omits.push("status");
  return { omits, optionalStatus };
}

/** What a Single's update leaves out of its document: what the system writes. */
export const SINGLE_UPDATE_OMITS: readonly string[] = ["id", "updatedAt"];
