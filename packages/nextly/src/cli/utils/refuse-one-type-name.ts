/**
 * What stops the generated types from being written, asked by `generate:types` and `build` before
 * they write any file: two addresses that differ only by `-` and `_`, and two names that give one
 * generated type. The site itself works with either, so a start and a command that writes no types
 * accept both.
 *
 * @module cli/utils/refuse-one-type-name
 */
import { resolve } from "node:path";

import {
  judgeMigrationAddresses,
  type LatestSnapshot,
  RECORD_KEY,
  REFUSED_ADDRESS_NEXT_STEP,
} from "../../domains/schema/migrate-create/addresses";
import {
  loadLatestSnapshot,
  SnapshotFileError,
} from "../../domains/schema/migrate-create/snapshot-io";
import {
  TypeGenerator,
  type TypeOwner,
} from "../../domains/schema/services/type-generator";
import type { DynamicCollectionRecord } from "../../schemas/dynamic-collections/types";
import type { DynamicFieldGroupRecord } from "../../schemas/dynamic-field-groups/types";
import type { DynamicSingleRecord } from "../../schemas/dynamic-singles/types";
import {
  type AddressKind,
  addressSnakeForm,
  type JudgedAddress,
  sharesNamespace,
} from "../../shared/address-rule";
import { CliError } from "../errors/cli-error";

/** The entities the types are generated from. */
interface TypedEntities {
  collections: DynamicCollectionRecord[];
  singles: DynamicSingleRecord[];
  components: DynamicFieldGroupRecord[];
}

/**
 * What the refusal of two names that give one type leaves undone beside the types, in
 * `generate:types`: it also writes the plugin
 * import map, which the development server's check writes again where the map has fallen behind
 * (`checkAdminComponents`). `build` never writes the map.
 */
const MAP_NOT_WRITTEN =
  "The plugin import map was not written either: the development server brings an existing one up to date when you open the admin.";

/** `owners`, each by its kind and address. */
const named = (owners: readonly TypeOwner[]): string =>
  owners.map(({ kind, slug }) => `${kind} '${slug}'`).join(" or ");

/**
 * How a person gives one of `owners` another address: in its definition, or, for one a plugin
 * brings, through the plugin. The Schema Builder fixes an address at the first save and no update
 * sends a new one, so one made there is deleted and created again.
 */
function howToRename(
  owners: readonly TypeOwner[],
  entities: TypedEntities
): string[] {
  const records = {
    collection: entities.collections,
    single: entities.singles,
    "field group": entities.components,
  };
  const fromBuilder = ({ kind, slug }: TypeOwner) =>
    records[kind].some(each => each.slug === slug && each.source === "ui");
  const builder = owners.filter(fromBuilder);
  const code = owners.filter(owner => !fromBuilder(owner));
  return [
    ...(code.length > 0
      ? [
          `For ${named(code)}, set another \`slug\` in its definition, or use \`.rename()\` on the plugin that brings it.`,
        ]
      : []),
    ...(builder.length > 0
      ? [
          `The Schema Builder fixes a saved address: delete ${named(builder)} there and create it again under another one.`,
        ]
      : []),
  ];
}

/** What another address costs an entity, whichever way it gets one (`howToRename`). */
const ADDRESS_COST =
  "its new table starts empty, and the old one is dropped with its content.";

/**
 * The refusal of `entities` that cannot be given distinct type names, naming both of the two that
 * clash, or undefined where each can.
 * The addresses are asked first: such a pair gives one type name too, and the address is what
 * there is to change. The types are asked about only by a run that writes them: a build that writes
 * the Zod schemas alone has no types file for two names to meet in.
 */
export async function oneTypeNameRefusal(
  entities: TypedEntities,
  {
    migrationsDir,
    writesTypes,
    command,
    say,
  }: {
    /** Absolute. */
    migrationsDir: string;
    writesTypes: boolean;
    /** The command asking, which decides what the refusal can offer. */
    command: "generate:types" | "build";
    /** Told of a check that could not be made. */
    say: (line: string) => void;
  }
): Promise<CliError | undefined> {
  const addresses = await oneAddressFormRefusal(entities, {
    migrationsDir,
    writesTypes,
    say,
  });
  if (addresses !== undefined || !writesTypes) return addresses;
  const clash = new TypeGenerator().typeNameClash(
    entities.collections,
    entities.singles,
    entities.components
  );
  if (clash === undefined) return undefined;
  return new CliError("CONFIG_INVALID", {
    what: `No types were written: ${clash.first} and ${clash.second} both generate the type '${clash.typeName}'.`,
    why: "TypeScript would merge the two into one type or refuse the file, so neither would describe what it is given.",
    next: [
      `Change the address of the one that holds no content, then run the command again: ${ADDRESS_COST}`,
      ...howToRename(clash.entities, entities),
      command === "build"
        ? "If both hold content, types can't be written for both: run `nextly build --no-types` to build without writing them."
        : "If both hold content, types can't be written for both.",
      ...(command === "generate:types" ? [MAP_NOT_WRITTEN] : []),
    ].join(" "),
  });
}

/** Whether an address is refused for differing from another only by `-` and `_`. */
const isOfOneForm = ({ refusal }: JudgedAddress): boolean =>
  refusal.code === "SLUG_SAME_SNAKE_CASE";

/**
 * The addresses of `judged` that differ from each other only by `-` and `_`, together. Where every
 * address is new each of a pair is refused, so both are in `judged`, for this or another reason.
 */
function addressesOfOneForm(judged: readonly JudgedAddress[]): string[][] {
  const byForm = new Map<string, JudgedAddress[]>();
  for (const each of judged) {
    // A field group's address may have the form of a collection's or a Single's.
    const space = each.entity.kind === "fieldGroup" ? "fieldGroup" : "entry";
    const key = `${space}:${addressSnakeForm(each.entity.address)}`;
    byForm.set(key, [...(byForm.get(key) ?? []), each]);
  }
  return [...byForm.values()]
    .filter(group => group.some(isOfOneForm))
    .map(group => [...new Set(group.map(({ entity }) => entity.address))]);
}

/**
 * The address a refused one differs from only by `-` and `_`, where the configuration no longer
 * declares it and only the newest snapshot has it, or undefined where the two are both declared. A
 * declared one is the one the refusal names, as the rule looks at those first.
 */
function removedAddressLike(
  { entity }: JudgedAddress,
  entities: TypedEntities,
  latest: LatestSnapshot
): string | undefined {
  const form = addressSnakeForm(entity.address);
  const kinds = (Object.keys(RECORD_KEY) as AddressKind[]).filter(kind =>
    sharesNamespace(entity.kind, kind)
  );
  const like = (addresses: string[]) =>
    addresses.find(
      address =>
        address !== entity.address && addressSnakeForm(address) === form
    );
  const declared = {
    collection: entities.collections,
    single: entities.singles,
    fieldGroup: entities.components,
  };
  const bothDeclared = like(
    kinds.flatMap(kind => declared[kind].map(({ slug }) => slug))
  );
  if (bothDeclared !== undefined) return undefined;
  const recorded = latest?.data.entities;
  return recorded === undefined
    ? undefined
    : like(kinds.flatMap(kind => Object.keys(recorded[RECORD_KEY[kind]])));
}

/**
 * The refusal of a new address that differs from another only by `-` and `_`, by the one address rule and
 * against the newest snapshot, as `migrate:check` does; one the snapshot records already exists
 * and is not judged. A history whose newest snapshot cannot be read here (a template's older
 * format is one) tells no new address from an existing one, so none is judged, and the run says so:
 * the types do not depend on it, and two such names still clash by their type. No snapshot at all
 * tells no more. A run that writes the types refuses such a pair there all the same, since it gives
 * one type; a build that writes none goes on, and names the pair, since it may be an existing one.
 */
async function oneAddressFormRefusal(
  entities: TypedEntities,
  {
    migrationsDir,
    writesTypes,
    say,
  }: Omit<Parameters<typeof oneTypeNameRefusal>[1], "command">
): Promise<CliError | undefined> {
  let latest: Awaited<ReturnType<typeof loadLatestSnapshot>>;
  try {
    latest = await loadLatestSnapshot(resolve(migrationsDir, "meta"));
  } catch (error) {
    if (!(error instanceof SnapshotFileError)) throw error;
    say(
      "Addresses that differ only by `-` and `_` were not checked: the newest migration snapshot is in a form this check does not read, so a new address can't be told from an existing one. A site made from a template starts with such a snapshot, until its first migration of its own. The generated files are not affected."
    );
    return undefined;
  }
  const judged = judgeMigrationAddresses(entities, latest).refused;
  // The rule's other refusals are the migrate commands' to make: they do not touch a type's name.
  const refused = judged.filter(isOfOneForm);
  if (refused.length === 0) return undefined;
  if (latest === null && !writesTypes) {
    for (const addresses of addressesOfOneForm(judged)) {
      say(
        `${addresses.map(address => `'${address}'`).join(" and ")} differ only by \`-\` and \`_\` and were not checked: no migration snapshot says which addresses already exist, so a new one can't be told from an existing one.`
      );
    }
    return undefined;
  }
  return new CliError("CONFIG_INVALID", {
    what: "No files were written: an address differs from another only by `-` and `_`.",
    why: refused
      .map(each => {
        const removed = removedAddressLike(each, entities, latest);
        const origin =
          removed === undefined
            ? ""
            : `. '${removed}' is no longer in the configuration, but the newest migration still records it.`;
        return `${each.refusal.code}: ${each.refusal.message}${origin}`;
      })
      .join("\n"),
    // The cost first: each step after it takes an entity away. One refused here can hold content,
    // since with no snapshot every address counts as new.
    next: [
      `An entity that gets another address loses its content: ${ADDRESS_COST}`,
      REFUSED_ADDRESS_NEXT_STEP,
      ...howToRename(
        refused.map(({ entity }) => ({
          kind: entity.kind === "fieldGroup" ? "field group" : entity.kind,
          slug: entity.address,
        })),
        entities
      ),
      "Then run the command again.",
    ].join(" "),
  });
}
