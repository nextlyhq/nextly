/**
 * TypeScript Type Generator Service
 *
 * Generates TypeScript interfaces from collection and single definitions. Provides strong typing for
 * collections, singles, entries, and input types.
 *
 * Generates:
 * - Collection interfaces with all fields typed
 * - Single interfaces with all fields typed
 * - Config interface mapping slugs to types (collections, singles, field groups)
 * - Create/Update input types for collections
 * - Update input types for singles
 * - Module augmentation for type-safe collection and single access
 *
 * @module services/schema/type-generator
 * @since 1.0.0
 */

import type { FieldConfig, DataFieldConfig } from "@nextly/collections";

import {
  isTextField,
  isTextareaField,
  isRichTextField,
  isEmailField,
  isPasswordField,
  isCodeField,
  isIconField,
  isNumberField,
  isCheckboxField,
  isDateField,
  isSelectField,
  isRadioField,
  isUploadField,
  isRelationshipField,
  isRepeaterField,
  isGroupField,
  isJSONField,
  isChipsField,
  isFieldGroupField,
  isDataField,
} from "../../../collections/fields/guards";
import { declaresOwnId } from "../../../collections/fields/repeater-row-identity";
import { NextlyError } from "../../../errors";
import type { DynamicCollectionRecord } from "../../../schemas/dynamic-collections/types";
import type { DynamicFieldGroupRecord } from "../../../schemas/dynamic-field-groups/types";
import type { DynamicSingleRecord } from "../../../schemas/dynamic-singles/types";
import type { UserFieldDefinitionRecord } from "../../../schemas/user-field-definitions/types";
import { addressableFieldsOf } from "../../../shared/addressable-fields";
import { DEFAULT_TYPESCRIPT_CONFIG } from "../../../shared/types/config";
import { extractFieldGroupReferences } from "../../field-groups/storage/field-group-field-type";
import { currentFieldGroupTypeKey } from "../../field-groups/storage/field-group-type-key";
import { workflowAttachedTo } from "../../workflows/registry";
import { relationHoldsReferenceList } from "../field-rules";

import { renderFieldMember } from "./field-nullability";
import {
  hasLifecycleStatus,
  lifecycleStatusMember,
} from "./generated-lifecycle";
import {
  asScalarStorageField,
  pluginDeclaredImportNames,
  asStorageEquivalentField,
  isPluginDataField,
  pluginCodegenImports,
  pluginStorageFieldType,
  pluginTsType,
  reserveAppliedGlobals,
} from "./plugin-codegen";
import { relationshipTargetSlug } from "./relationship-target-slug";
import { typeIdentifierOf } from "./type-identifiers";

// ============================================================
// Types
// ============================================================

/** An entity a generated type belongs to, by its kind, as a sentence names it, and its address. */
export interface TypeOwner {
  kind: "collection" | "single" | "field group";
  slug: string;
}

/** A name the types file declares for an entity. */
interface EntityTypeName {
  typeName: string;
  /** Whose it is, as a sentence names it. */
  owner: string;
  entity: TypeOwner;
  /** Whether it is a create or update input's. */
  input?: boolean;
}

/** Two owners of one type name, each as a sentence names it. */
interface TypeNameClash {
  first: string;
  second: string;
  typeName: string;
  /** The two entities themselves, in the same order. */
  entities: [TypeOwner, TypeOwner];
}

/** The first of `names` an earlier one already has, or undefined where every name is its own. */
function firstNameClash(
  names: Iterable<EntityTypeName>
): TypeNameClash | undefined {
  const owners = new Map<string, EntityTypeName>();
  for (const name of names) {
    const { typeName } = name;
    const first = owners.get(typeName);
    if (first !== undefined) {
      return {
        first: first.owner,
        second: name.owner,
        typeName,
        entities: [first.entity, name.entity],
      };
    }
    owners.set(typeName, name);
  }
  return undefined;
}

/**
 * The version a read gives a document, which an update sends back so a save
 * made since refuses it. Optional: a server that issues none leaves it off.
 */
const DOCUMENT_VERSION_MEMBER = "  _rev?: string;";

/**
 * An update's choice to replace whatever is stored rather than send the
 * version it read: one of the two an update must say.
 */
const OVERWRITE_MEMBER = "_overwrite?: boolean";

/**
 * Result of generating TypeScript types for a single collection.
 */
export interface GeneratedTypeInterface {
  /** Collection slug */
  collectionSlug: string;

  /** Generated TypeScript interface code */
  code: string;

  /** Interface name (e.g., "Post", "User") */
  interfaceName: string;
  /**
   * `import type` lines the code needs, when a plugin field type declared them.
   *
   * A bare interface cannot carry its own imports without becoming
   * unconcatenable, so they are returned alongside for a caller assembling a
   * file itself. `generateTypesFile` collects and dedupes these across every
   * entity and emits them once, so it ignores this.
   */
  imports: string[];
}

/**
 * Result of generating TypeScript types for a single Single.
 */
export interface GeneratedSingleTypeInterface {
  /** Single slug */
  singleSlug: string;

  /** Generated TypeScript interface code */
  code: string;

  /** Interface name (e.g., "SiteSettings", "Header") */
  interfaceName: string;
  /**
   * `import type` lines the code needs, when a plugin field type declared them.
   *
   * A bare interface cannot carry its own imports without becoming
   * unconcatenable, so they are returned alongside for a caller assembling a
   * file itself. `generateTypesFile` collects and dedupes these across every
   * entity and emits them once, so it ignores this.
   */
  imports: string[];
}

/**
 * Result of generating the `User` interface.
 *
 * Carries no slug or interface name: there is exactly one User type and its
 * name is fixed, so only the code and what it has to import vary.
 */
export interface GeneratedUserInterface {
  /** Generated TypeScript interface code */
  code: string;

  /**
   * `import type` lines the code needs, when a plugin user field type
   * declared them. Returned rather than inlined for the same reason the
   * entity interfaces do it: a bare interface carrying imports cannot be
   * concatenated into a file.
   */
  imports: string[];
}

/**
 * Result of generating TypeScript types for a single Component.
 */
export interface GeneratedComponentTypeInterface {
  /** Component slug */
  componentSlug: string;

  /** Generated TypeScript interface code */
  code: string;

  /** Interface name (e.g., "SeoComponent", "HeroComponent") */
  interfaceName: string;
  /**
   * `import type` lines the code needs, when a plugin field type declared them.
   *
   * A bare interface cannot carry its own imports without becoming
   * unconcatenable, so they are returned alongside for a caller assembling a
   * file itself. `generateTypesFile` collects and dedupes these across every
   * entity and emits them once, so it ignores this.
   */
  imports: string[];
}

/**
 * Result of generating the complete types file.
 */
export interface GeneratedTypesFile {
  /** Generated TypeScript code for the types file */
  code: string;

  /** Suggested filename (default: "nextly-types.ts") */
  filename: string;
}

/**
 * Options for TypeScript type generation.
 */
export interface TypeGeneratorOptions {
  /**
   * Whether to include JSDoc comments in generated code.
   * @default true
   */
  includeComments?: boolean;

  /**
   * Whether to generate Create and Update input types.
   * @default true
   */
  generateInputTypes?: boolean;

  /**
   * Whether to generate Config interface mapping.
   * @default true
   */
  generateConfig?: boolean;

  /**
   * Whether to generate module augmentation.
   * @default true
   */
  generateModuleAugmentation?: boolean;

  /**
   * Custom filename for generated types.
   * @default "nextly-types.ts"
   */
  filename?: string;

  /**
   * Module to augment for GeneratedTypes.
   * @default "nextly"
   */
  moduleToAugment?: string;
  /**
   * The language codes the configuration locks, as configured: a read matches the code it is
   * given against them as written. Absent, or empty, where Settings manages the languages or
   * there are none, so a language is any code, checked at run time.
   */
  locales?: readonly string[];
  /**
   * Old codes a read still accepts for one release after their conversion, each with the code to
   * use instead. Written marked deprecated.
   */
  deprecatedLocales?: Readonly<Record<string, string>>;
}

// ============================================================
// TypeGenerator Class
// ============================================================

/**
 * Generates TypeScript type definitions from collection and single definitions.
 *
 * The generator creates TypeScript type definitions, providing strong typing
 * for all collections and singles.
 *
 * @example
 * ```typescript
 * const generator = new TypeGenerator();
 *
 * // Generate complete types file with collections only
 * const typesFile = generator.generateTypesFile(collections);
 * console.log(typesFile.code);
 *
 * // Generate complete types file with collections and singles
 * const typesFile = generator.generateTypesFile(collections, singles);
 * console.log(typesFile.code);
 *
 * // Generate interface for a single collection
 * const iface = generator.generateInterface(postsCollection);
 * console.log(iface.code);
 *
 * // Generate interface for a Single
 * const singleIface = generator.generateSingleInterface(siteSettingsSingle);
 * console.log(singleIface.code);
 * ```
 */

/** Dedupe + lexically sort a list of strings for deterministic codegen output. */
function uniqueSorted(values: string[]): string[] {
  return Array.from(new Set(values)).sort();
}

export class TypeGenerator {
  private readonly includeComments: boolean;
  private readonly generateInputTypes: boolean;
  private readonly generateConfig: boolean;
  private readonly generateModuleAugmentation: boolean;
  private readonly filename: string;
  private readonly moduleToAugment: string;
  private readonly locales: readonly string[];
  private readonly deprecatedLocales: Readonly<Record<string, string>>;

  /**
   * Expressions the plugin callbacks returned during this run.
   *
   * Imports are filtered to the names these reference. Searching the whole
   * generated body instead would match the generator's own declarations — a
   * collection interface named `Posts` makes an unused `Posts` import look
   * used — so only what the plugins emitted is considered.
   */
  private pluginExpressions = new Map<object, string>();

  /**
   * Every expression a plugin emitted, in emission order and with repeats.
   *
   * `pluginExpressions` is keyed by field object so each field's own text can
   * be found when deciding whether it references an import. That makes it the
   * wrong thing to count with: two entities can share one field object, which
   * is how a shared field definition is normally written, and the map then
   * holds one entry for two emissions. Subtracting the map's occurrences from
   * the body would credit the generator with the difference and reserve a
   * global only the plugin ever wrote.
   */
  private pluginEmissions: Array<{
    expression: string;
    imported: ReadonlySet<string>;
  }> = [];

  /**
   * Whether a field in this run points at the built-in `media` collection, and
   * so names Nextly's `MediaFile`, which the file then has to import.
   */
  private referencesBuiltInMedia = false;

  /** The same, for the one interface being generated. */
  private interfaceReferencesBuiltInMedia = false;

  /**
   * Whether the members being written are an entry's or a draft's, whose
   * required fields may be empty (`asShaped`).
   */
  private memberShape: "entry" | "draft" = "entry";

  /**
   * The name the built-in media row goes by in this output: `MediaFile`, or an
   * alias when the config declares an interface of that name itself.
   */
  private builtInMediaName = "MediaFile";

  /**
   * Whether a whole types file is being generated, whose names decide the
   * built-in media row's name for every interface in it.
   */
  private inTypesFile = false;

  constructor(options: TypeGeneratorOptions = {}) {
    this.includeComments = options.includeComments ?? true;
    this.generateInputTypes = options.generateInputTypes ?? true;
    this.generateConfig = options.generateConfig ?? true;
    this.generateModuleAugmentation =
      options.generateModuleAugmentation ?? true;
    // The file name of the config's default `typescript.outputFile`, read
    // from it so the two never name different files.
    this.filename =
      options.filename ??
      DEFAULT_TYPESCRIPT_CONFIG.outputFile.replace(/^.*\//, "");
    this.moduleToAugment = options.moduleToAugment ?? "nextly";
    this.locales = options.locales ?? [];
    this.deprecatedLocales = options.deprecatedLocales ?? {};
  }

  // ============================================================
  // Public API
  // ============================================================

  /**
   * Generates the complete types file with all collections, singles, components, and user type.
   *
   * @param collections - Array of collection records
   * @param singles - Optional array of single records
   * @param components - Optional array of component records
   * @param userFields - Optional array of custom user field definitions
   * @returns Generated types file with code and filename
   */
  generateTypesFile(
    collections: DynamicCollectionRecord[],
    singles: DynamicSingleRecord[] = [],
    components: DynamicFieldGroupRecord[] = [],
    userFields: UserFieldDefinitionRecord[] = [],
    permissionSlugs: string[] = [],
    eventNames: string[] = []
  ): GeneratedTypesFile {
    const lines: string[] = [];
    this.pluginExpressions = new Map();
    this.pluginEmissions = [];
    this.referencesBuiltInMedia = false;

    // File header
    lines.push("/* tslint:disable */");
    lines.push("/* eslint-disable */");
    lines.push("/**");
    lines.push(" * This file was automatically generated by Nextly.");
    lines.push(
      " * DO NOT MODIFY IT BY HAND. Instead, modify your source collections,"
    );
    lines.push(
      " * and run `npx nextly generate:types` to regenerate this file."
    );
    lines.push(" */");
    lines.push("");

    // Imports are decided after the body exists, so they can be filtered to
    // the names it actually references; they are spliced in here.
    const importSlot = lines.length;

    this.assertNoInterfaceNameCollisions(collections, singles, components);

    // Chosen before any interface is written, since every reference to the
    // built-in media row spells it.
    this.builtInMediaName = this.freeName(
      "MediaFile",
      this.declaredInterfaceNames(collections, singles, components)
    );
    this.inTypesFile = true;

    // Generate interfaces for each component (before collections/singles since they may reference components)
    for (const component of components) {
      const iface = this.generateComponentInterface(
        component,
        components,
        collections
      );
      lines.push(iface.code);
      lines.push("");
    }

    // Generate interfaces for each collection, each followed by its draft
    // interface when it keeps drafts
    for (const collection of collections) {
      for (const iface of [
        this.generateInterface(collection, collections, components),
        this.generateDraftInterface(collection, collections, components),
      ]) {
        if (iface !== null) lines.push(iface.code, "");
      }
    }

    // Generate interfaces for each single
    for (const single of singles) {
      const iface = this.generateSingleInterface(
        single,
        collections,
        components
      );
      lines.push(iface.code);
      lines.push("");
    }

    // The stage and step names of each attached workflow, so code that names
    // a stage or a step is checked against the definition.
    lines.push(...this.workflowUnions(collections, singles));

    // Generate User interface
    const userInterface = this.generateUserInterface(userFields);
    lines.push(userInterface.code);
    lines.push("");

    // Generate input types if enabled
    if (this.generateInputTypes) {
      // Collection input types (Create and Update)
      for (const collection of collections) {
        const inputTypes = this.generateCollectionInputTypes(collection);
        lines.push(inputTypes);
        lines.push("");
      }

      // Single input types (Update only - no Create since singles auto-create)
      for (const single of singles) {
        const inputTypes = this.generateSingleUpdateInput(single);
        lines.push(inputTypes);
        lines.push("");
      }
    }

    // Generate Config interface if enabled
    if (this.generateConfig) {
      const config = this.generateConfigInterface(
        collections,
        singles,
        components,
        permissionSlugs,
        eventNames
      );
      lines.push(config);
      lines.push("");
    }

    // Generate module augmentation if enabled
    if (this.generateModuleAugmentation) {
      const augmentation = this.generateModuleAugmentationCode();
      lines.push(augmentation);
      lines.push("");
    }

    // Only what this run declares or imports for itself is reserved, so a
    // plugin naming something a different configuration would have emitted is
    // not refused for a collision that cannot happen here.
    const reserved = this.declaredInterfaceNames(
      collections,
      singles,
      components
    );

    // Globals the emitted code relies on resolving. An import of one shadows it
    // for the whole file — a non-generic `Partial` makes every `Partial<Post>`
    // fail to compile — but only the ones this output actually wrote are worth
    // reserving, so a name no construct here uses stays free.
    // Reserved only where the generator itself wrote them. A plugin expression
    // naming `Partial<Model>` is the plugin using its own import, so its uses
    // are subtracted rather than removed from the text — deleting them would
    // also erase core's own `Partial<Post>` and reserve nothing.
    this.reserveGlobalsWritten(lines.slice(importSlot).join("\n"), reserved);

    // The built-in media row is Nextly's own `MediaFile`, imported rather than
    // redeclared, so the file names the very type `nextly.media` returns.
    const ownImports = new Map<string, string>();
    if (this.referencesBuiltInMedia) {
      ownImports.set(this.builtInMediaName, "nextly");
      reserved.add(this.builtInMediaName);
    }

    const imports: string[] = [];
    if (ownImports.size > 0) {
      imports.push(this.builtInMediaImport());
    }
    // A `declare module` augments only a module the app's program already
    // holds; one that nothing imports draws TS2664 ("Invalid module name in
    // augmentation") even when it resolves, and a new app imports only subpaths
    // such as `nextly/config`. This type-only import brings the augmented entry
    // into the program itself, and is erased from every build. An import above
    // from the same module already does that.
    if (
      this.generateModuleAugmentation &&
      !(ownImports.size > 0 && this.moduleToAugment === "nextly")
    ) {
      imports.push(`import type {} from "${this.moduleToAugment}";`);
    }
    // A blocks field is typed as the engine's document, imported from `nextly`
    // rather than the engine package so the generated file resolves against the
    // dependency every app already has.
    // User fields are a flat list rather than an entity, so they are wrapped to
    // be scanned alongside the rest: a plugin type used only there still names
    // types the generated `User` interface has to import.
    imports.push(
      ...pluginCodegenImports(
        [...collections, ...singles, ...components, { fields: userFields }],
        reserved,
        "tsImports",
        this.pluginExpressions,
        // What this file imports on its own behalf: a plugin naming the same
        // binding from the same module is asking for the one already there.
        ownImports
      )
    );
    if (imports.length > 0) lines.splice(importSlot, 0, ...imports, "");
    // An interface generated on its own afterwards picks its own name.
    this.builtInMediaName = "MediaFile";
    this.inTypesFile = false;

    return {
      code: lines.join("\n"),
      filename: this.filename,
    };
  }

  /**
   * Generates a TypeScript interface for a single collection.
   *
   * @param collection - The collection record to generate interface for
   * @param allCollections - Optional array of all collections for relationship type resolution
   * @param allComponents - Optional array of all components for component field type resolution
   * @returns Generated interface with code and metadata
   */
  generateInterface(
    collection: DynamicCollectionRecord,
    allCollections: DynamicCollectionRecord[] = [],
    allComponents: DynamicFieldGroupRecord[] = []
  ): GeneratedTypeInterface {
    return this.collectionInterface(
      collection,
      allCollections,
      allComponents,
      "entry"
    );
  }

  /**
   * Generates the draft interface of a collection that keeps drafts
   * (`status: true`), or `null` for one that does not.
   *
   * A draft is saved with its required fields still empty (they are judged
   * when it is published), so a read that can return a draft can hand back
   * `null` where the entry interface promises a value. This interface is the
   * entry interface with every field allowed to be empty, at every depth of a
   * group or a repeater, and is what a draft read returns. A field group's own
   * interface keeps its types, as its fields are judged on the field group's
   * own write.
   */
  generateDraftInterface(
    collection: DynamicCollectionRecord,
    allCollections: DynamicCollectionRecord[] = [],
    allComponents: DynamicFieldGroupRecord[] = []
  ): GeneratedTypeInterface | null {
    if (!hasLifecycleStatus(collection)) return null;
    return this.collectionInterface(
      collection,
      allCollections,
      allComponents,
      "draft"
    );
  }

  /** The entry interface of a collection, or its draft interface. */
  private collectionInterface(
    collection: DynamicCollectionRecord,
    allCollections: DynamicCollectionRecord[],
    allComponents: DynamicFieldGroupRecord[],
    shape: "entry" | "draft"
  ): GeneratedTypeInterface {
    const entryName = this.toPascalCase(collection.slug);
    const interfaceName =
      shape === "draft"
        ? this.toDraftInterfaceName(collection.slug)
        : entryName;
    const outerExpressions = this.beginOwnExpressions(interfaceName);
    const lines: string[] = [];

    // Interface JSDoc comment
    lines.push(
      ...(shape === "draft"
        ? this.docComment([
            `${collection.labels.singular} as a read that can return a draft returns it.`,
            "",
            "A draft may be saved with required fields still empty, so every field here",
            `may be empty. A published read returns \`${entryName}\`.`,
          ])
        : this.docComment(
            [`${collection.labels.singular} document type.`],
            collection.description
          ))
    );

    // Interface definition
    lines.push(`export interface ${interfaceName} {`);
    lines.push("  id: string;");
    lines.push(DOCUMENT_VERSION_MEMBER);

    // Generate field types. Restored in `finally`, so a throw cannot leave
    // the next interface rendered as a draft.
    const outerShape = this.memberShape;
    this.memberShape = shape;
    try {
      lines.push(
        ...this.fieldMembers(collection.fields, allCollections, allComponents)
      );
    } finally {
      this.memberShape = outerShape;
    }

    // Add timestamp fields if collection has timestamps
    if (collection.timestamps) {
      lines.push("  createdAt: string;");
      lines.push("  updatedAt: string;");
    }

    // The publish lifecycle, when this collection declares one. Without it a
    // consumer of these types cannot tell a draft from a published entry.
    if (hasLifecycleStatus(collection)) {
      lines.push(lifecycleStatusMember());
    }

    lines.push("}");

    return {
      collectionSlug: collection.slug,
      code: lines.join("\n"),
      interfaceName,
      imports: this.endOwnExpressions(
        outerExpressions,
        interfaceName,
        lines.join("\n")
      ),
    };
  }

  /**
   * Generates all interfaces for multiple collections.
   *
   * @param collections - Array of collection records
   * @returns Array of generated interfaces
   */
  generateAllInterfaces(
    collections: DynamicCollectionRecord[]
  ): GeneratedTypeInterface[] {
    return collections.map(collection =>
      this.generateInterface(collection, collections)
    );
  }

  /**
   * Generates a TypeScript interface for a Single.
   *
   * @param single - The single record to generate interface for
   * @param allCollections - Optional array of all collections for relationship type resolution
   * @param allComponents - Optional array of all components for component field type resolution
   * @returns Generated interface with code and metadata
   */
  generateSingleInterface(
    single: DynamicSingleRecord,
    allCollections: DynamicCollectionRecord[] = [],
    allComponents: DynamicFieldGroupRecord[] = []
  ): GeneratedSingleTypeInterface {
    const interfaceName = this.toPascalCase(single.slug);
    const outerExpressions = this.beginOwnExpressions(interfaceName);
    const lines: string[] = [];

    // Interface JSDoc comment
    lines.push(
      ...this.docComment([`${single.label} document type.`], single.description)
    );

    // Interface definition
    lines.push(`export interface ${interfaceName} {`);
    lines.push("  id: string;");
    lines.push(DOCUMENT_VERSION_MEMBER);

    // Generate field types
    lines.push(
      ...this.fieldMembers(single.fields, allCollections, allComponents)
    );

    // Singles always have updatedAt (no createdAt)
    lines.push("  updatedAt: string;");

    // A Single declares the lifecycle on the same flag a collection does.
    if (hasLifecycleStatus(single)) {
      lines.push(lifecycleStatusMember());
    }

    lines.push("}");

    return {
      singleSlug: single.slug,
      code: lines.join("\n"),
      interfaceName,
      imports: this.endOwnExpressions(
        outerExpressions,
        interfaceName,
        lines.join("\n")
      ),
    };
  }

  /**
   * Generates all interfaces for multiple singles.
   *
   * @param singles - Array of single records
   * @param allCollections - Optional array of all collections for relationship type resolution
   * @returns Array of generated interfaces
   */
  generateAllSingleInterfaces(
    singles: DynamicSingleRecord[],
    allCollections: DynamicCollectionRecord[] = []
  ): GeneratedSingleTypeInterface[] {
    return singles.map(single =>
      this.generateSingleInterface(single, allCollections)
    );
  }

  /**
   * Generates a TypeScript interface for a Component.
   *
   * @param component - The component record to generate interface for
   * @param allComponents - Optional array of all components for nested component type resolution
   * @param allCollections - Optional array of all collections for relationship type resolution
   * @returns Generated interface with code and metadata
   */
  generateComponentInterface(
    component: DynamicFieldGroupRecord,
    allComponents: DynamicFieldGroupRecord[] = [],
    allCollections: DynamicCollectionRecord[] = []
  ): GeneratedComponentTypeInterface {
    const interfaceName = this.toComponentInterfaceName(component.slug);
    const outerExpressions = this.beginOwnExpressions(interfaceName);
    const lines: string[] = [];

    // Interface JSDoc comment
    lines.push(
      ...this.docComment(
        [`${component.label} component type.`],
        component.description
      )
    );

    // Interface definition
    lines.push(`export interface ${interfaceName} {`);
    lines.push("  id: string;");
    // Add discriminator property for type narrowing in dynamic zones
    lines.push(`  ${currentFieldGroupTypeKey}: "${component.slug}";`);

    // Generate field types
    lines.push(
      ...this.fieldMembers(component.fields, allCollections, allComponents)
    );

    lines.push("}");

    return {
      componentSlug: component.slug,
      code: lines.join("\n"),
      interfaceName,
      imports: this.endOwnExpressions(
        outerExpressions,
        interfaceName,
        lines.join("\n")
      ),
    };
  }

  /**
   * Generates all interfaces for multiple components.
   *
   * @param components - Array of component records
   * @param allCollections - Optional array of all collections for relationship type resolution
   * @returns Array of generated interfaces
   */
  generateAllComponentInterfaces(
    components: DynamicFieldGroupRecord[],
    allCollections: DynamicCollectionRecord[] = []
  ): GeneratedComponentTypeInterface[] {
    return components.map(component =>
      this.generateComponentInterface(component, components, allCollections)
    );
  }

  /**
   * Generates a TypeScript interface for the User type.
   *
   * Includes hardcoded base fields (id, email, name, etc.) plus any
   * custom fields from user field definitions.
   *
   * Returns the imports beside the code, as the collection, single and
   * component methods do: a plugin user field's type can name something only
   * an import brings into scope, and a caller given the code alone would hold
   * a interface referring to identifiers it has no way to resolve.
   *
   * @param userFields - Array of custom user field definition records
   * @returns Generated User interface code and the imports it relies on
   */
  generateUserInterface(
    userFields: UserFieldDefinitionRecord[] = []
  ): GeneratedUserInterface {
    const outerExpressions = this.beginOwnExpressions("User");
    const lines: string[] = [];

    if (this.includeComments) {
      lines.push("/**");
      lines.push(" * User document type.");
      lines.push(" *");
      lines.push(
        " * Includes base user fields and any custom fields defined via"
      );
      lines.push(
        " * `defineConfig()` or the admin Settings > User Fields tab."
      );
      lines.push(" *");
      lines.push(" * @generated by Nextly TypeGenerator");
      lines.push(" */");
    }

    lines.push("export interface User {");

    // Base user fields (hardcoded, matches MinimalUser / users table schema)
    lines.push("  id: string;");
    lines.push("  email: string;");
    lines.push("  name: string | null;");
    lines.push("  image: string | null;");
    lines.push("  emailVerified: string | null;");
    lines.push("  isActive: boolean;");
    lines.push("  roles: string[];");
    lines.push("  createdAt: string;");
    lines.push("  updatedAt: string;");

    // Custom user fields from merged field definitions
    for (const field of userFields) {
      const fieldLine = this.generateUserFieldType(field);
      if (fieldLine) {
        lines.push(fieldLine);
      }
    }

    lines.push("}");

    const code = lines.join("\n");
    return {
      code,
      imports: this.endOwnExpressions(outerExpressions, "User", code),
    };
  }

  // ============================================================
  // Interface Generation
  // ============================================================

  /**
   * The type a plugin states for this field, recorded as an emission so the
   * imports it names reach the generated file.
   *
   * `undefined` means the plugin renders nothing of its own. That is also what
   * tells a caller the type it ends up with was built here rather than
   * contributed, so one call answers both what the type is and where it came
   * from — and a change to what counts as contributed lands in one place.
   */
  private adoptContributedType(
    field: Parameters<typeof pluginTsType>[0]
  ): string | undefined {
    const contributed = pluginTsType(field);
    if (contributed === undefined) return undefined;
    this.pluginExpressions.set(field, contributed);
    this.pluginEmissions.push({
      expression: contributed,
      imported: pluginDeclaredImportNames(field, "tsImports"),
    });
    return contributed;
  }

  /**
   * The rendered member for a field whose type a plugin states, or `undefined`
   * when the plugin renders nothing of its own.
   *
   * Rendering here rather than returning a flag is what keeps the two callers
   * from diverging: provenance is expressed by WHICH return runs, so there is
   * no value to thread and none to forget. Every other path reaches the plain
   * return at the end of its method, where the type was built in this file and
   * needs no bracketing.
   */
  private contributedMember(
    fieldName: string,
    field: Parameters<typeof pluginTsType>[0]
  ): string | undefined {
    const contributed = this.adoptContributedType(field);
    if (contributed === undefined) return undefined;
    return renderFieldMember(fieldName, contributed, this.asShaped(field), {
      contributed: true,
    });
  }

  /**
   * Generates a TypeScript type string for a single field.
   */
  private generateFieldType(
    field: DataFieldConfig,
    allCollections: DynamicCollectionRecord[] = [],
    allComponents: DynamicFieldGroupRecord[] = []
  ): string | null {
    // Skip fields without names
    if (!("name" in field) || !field.name) {
      return null;
    }

    const fieldName = field.name;

    let tsType: string;

    // Text fields (supports hasMany for array of strings)
    if (isTextField(field)) {
      const textField = field as { hasMany?: boolean };
      tsType = textField.hasMany ? "string[]" : "string";
    }
    // Textarea fields
    else if (isTextareaField(field)) {
      tsType = "string";
    }
    // RichText fields (stored as HTML/Lexical JSON string)
    else if (isRichTextField(field)) {
      tsType = "string";
    }
    // Email fields
    else if (isEmailField(field)) {
      tsType = "string";
    }
    // Password fields
    else if (isPasswordField(field)) {
      tsType = "string";
    }
    // Code fields
    else if (isCodeField(field)) {
      tsType = "string";
    }
    // Icon fields: the icon id, such as "lucide:star"
    else if (isIconField(field)) {
      tsType = "string";
    }
    // Number fields (supports hasMany for array of numbers)
    else if (isNumberField(field)) {
      const numField = field as { hasMany?: boolean };
      tsType = numField.hasMany ? "number[]" : "number";
    }
    // Checkbox fields
    else if (isCheckboxField(field)) {
      tsType = "boolean";
    }
    // Date fields
    else if (isDateField(field)) {
      tsType = "string";
    }
    // Select fields
    else if (isSelectField(field)) {
      tsType = this.buildSelectType(field);
    }
    // Radio fields
    else if (isRadioField(field)) {
      tsType = this.buildRadioType(field);
    }
    // Upload and relationship fields: both point at another collection's rows
    else if (isUploadField(field) || isRelationshipField(field)) {
      tsType = this.buildReferenceType(field, allCollections);
    }
    // Repeater fields
    else if (isRepeaterField(field)) {
      tsType = this.buildArrayType(field, allCollections, allComponents);
    }
    // Group fields
    else if (isGroupField(field)) {
      tsType = this.buildGroupType(field, allCollections, allComponents);
    }
    // JSON fields
    else if (isJSONField(field)) {
      tsType = "unknown";
    }
    // Chips fields (array of strings)
    else if (isChipsField(field)) {
      tsType = "string[]";
    }
    // Component fields
    else if (isFieldGroupField(field)) {
      tsType = this.buildComponentType(field, allComponents);
    }
    // Anything the built-ins above did not claim. A plugin-contributed type may
    // state its own rendering; asked once, because the callback is plugin code
    // and nothing requires it to be pure.
    else {
      const member = this.contributedMember(fieldName, field);
      if (member !== undefined) {
        return member;
      } else {
        // No rendering of its own, but the registry still knows what it stores.
        // Re-entered as the storage primitive's built-in type so the branch
        // above emits it, rather than degrading a number-backed type to
        // `unknown` for want of a callback.
        const storageType = pluginStorageFieldType(field);
        const asStorage =
          storageType === undefined
            ? null
            : this.generateFieldType(
                this.asScalarStorageField(field, storageType),
                allCollections,
                allComponents
              );
        if (asStorage !== null) return asStorage;
        tsType = "unknown";
      }
    }

    return renderFieldMember(fieldName, tsType, this.asShaped(field));
  }

  /**
   * The field as the member being written states it: unchanged in an entry
   * interface, and not required in a draft interface, where a required field
   * may still be empty.
   */
  private asShaped<F extends object>(field: F): F {
    if (this.memberShape !== "draft") return field;
    if (!("required" in field) || field.required !== true) return field;
    return { ...field, required: false };
  }

  // ============================================================
  // Field Type Builders
  // ============================================================

  /**
   * Generates a TypeScript type line for a custom user field definition.
   *
   * Code-sourced fields get precise types (e.g., select → union of option values).
   * UI-sourced fields get `string` for select/radio since options aren't known at compile time.
   */
  private generateUserFieldType(
    field: UserFieldDefinitionRecord
  ): string | null {
    if (!field.name) {
      return null;
    }

    const isCodeSourced = field.source === "code";

    let tsType: string;

    switch (field.type) {
      case "text":
      case "textarea":
      case "email":
      case "date":
        tsType = "string";
        break;

      case "number":
        tsType = "number";
        break;

      case "checkbox":
        tsType = "boolean";
        break;

      case "select":
      case "radio":
        if (isCodeSourced && field.options && field.options.length > 0) {
          // Code-sourced: precise union of option values
          tsType = field.options
            .map(opt => `"${this.escapeString(opt.value)}"`)
            .join(" | ");
        } else {
          // UI-sourced or no options: generic string
          tsType = "string";
        }
        break;

      case "json":
        // A JSON column hands back whatever was stored — object, array or
        // scalar — so the field cannot be narrowed further. Reached through the
        // storage fallback below when a `json`-backed plugin type declares no
        // rendering of its own; without a case here it fell to the unknown-type
        // default and generated `string`.
        tsType = "unknown";
        break;

      default: {
        // A plugin-contributed type renders itself; failing that, what the
        // registry says it stores. `string` remains the fallback only for a
        // type nothing in the process knows about, which is what a UI-authored
        // field of a since-removed plugin type is.
        const member = this.contributedMember(field.name, field);
        if (member !== undefined) {
          return member;
        }
        const storageType = pluginStorageFieldType(field);
        const asStorage =
          storageType === undefined
            ? null
            : this.generateUserFieldType(
                asStorageEquivalentField(field, storageType)
              );
        if (asStorage !== null) return asStorage;
        tsType = "string";
        break;
      }
    }

    return renderFieldMember(field.name, tsType, field);
  }

  /**
   * Builds TypeScript type for select fields.
   */
  private buildSelectType(field: DataFieldConfig): string {
    const selectField = field as {
      options?: Array<{ value: string; label: string } | string>;
      hasMany?: boolean;
    };

    if (!selectField.options || selectField.options.length === 0) {
      return selectField.hasMany ? "string[]" : "string";
    }

    const values = selectField.options.map(opt => {
      if (typeof opt === "string") {
        return `"${this.escapeString(opt)}"`;
      }
      return `"${this.escapeString(opt.value)}"`;
    });

    const unionType = values.join(" | ");

    if (selectField.hasMany) {
      return `(${unionType})[]`;
    }

    return unionType;
  }

  /**
   * Builds TypeScript type for radio fields.
   */
  private buildRadioType(field: DataFieldConfig): string {
    const radioField = field as {
      options?: Array<{ value: string; label: string } | string>;
    };

    if (!radioField.options || radioField.options.length === 0) {
      return "string";
    }

    const values = radioField.options.map(opt => {
      if (typeof opt === "string") {
        return `"${this.escapeString(opt)}"`;
      }
      return `"${this.escapeString(opt.value)}"`;
    });

    return values.join(" | ");
  }

  /**
   * The type of a field that points at another collection's rows, which an
   * upload and a relationship both are: the id, or the populated row, for one
   * target or a union over several, and an array of those when `hasMany`.
   */
  private buildReferenceType(
    field: DataFieldConfig,
    allCollections: DynamicCollectionRecord[]
  ): string {
    const reference = field as {
      type?: string;
      relationTo?: string | string[];
      hasMany?: boolean;
      options?: unknown;
    };

    // `relationTo` as a code-first field names it, else the `options.target` a Builder or
    // registry field names it by, as reads resolve it; and an upload naming neither points at
    // media, as reads expand it (the Builder's uploads name no target). Many-valued as reads
    // serve it.
    const relationTo =
      reference.relationTo ??
      relationshipTargetSlug(reference) ??
      (reference.type === "upload" ? "media" : undefined);
    const many = relationHoldsReferenceList(reference);

    if (!relationTo) {
      return many ? "string[]" : "string";
    }

    const targets = Array.isArray(relationTo) ? relationTo : [relationTo];
    const relationType = targets
      .map(rel => `string | ${this.relationTargetType(rel, allCollections)}`)
      .join(" | ");

    if (many) {
      return `(${relationType})[]`;
    }

    return relationType;
  }

  /**
   * Builds TypeScript type for repeater fields.
   */
  private buildArrayType(
    field: DataFieldConfig,
    allCollections: DynamicCollectionRecord[],
    allComponents: DynamicFieldGroupRecord[] = []
  ): string {
    const arrayField = field as {
      fields?: FieldConfig[];
    };

    if (!arrayField.fields || arrayField.fields.length === 0) {
      return "unknown[]";
    }

    // Build inline object type for array items
    const properties = this.buildObjectProperties(
      arrayField.fields,
      allCollections,
      allComponents
    );
    // Each row is saved with an id, which a write keeps when it is sent
    // back; optional, as a create may leave it out. Rows that declare an
    // `id` field of their own hold the author's value there instead.
    const rowId = declaresOwnId(arrayField.fields)
      ? ""
      : "    /** The row's saved id; send it back to keep the row's identity. */\n    id?: string;\n";

    return `Array<{
${rowId}${properties}
  }>`;
  }

  /**
   * Builds TypeScript type for group fields.
   */
  private buildGroupType(
    field: DataFieldConfig,
    allCollections: DynamicCollectionRecord[],
    allComponents: DynamicFieldGroupRecord[] = []
  ): string {
    const groupField = field as {
      fields?: FieldConfig[];
    };

    if (!groupField.fields || groupField.fields.length === 0) {
      return "Record<string, unknown>";
    }

    // Build inline object type for group
    const properties = this.buildObjectProperties(
      groupField.fields,
      allCollections,
      allComponents
    );

    return `{
${properties}
  }`;
  }

  /**
   * Builds TypeScript type for component fields.
   *
   * Handles:
   * - Single component mode: returns ComponentNameComponent (or null if not required)
   * - Multi-component mode (dynamic zone): returns union of component types
   * - Repeatable: wraps in array
   */
  private buildComponentType(
    field: DataFieldConfig,
    _allComponents: DynamicFieldGroupRecord[]
  ): string {
    const componentField = field as {
      component?: string;
      fieldGroup?: string;
      components?: string[];
      fieldGroups?: string[];
      repeatable?: boolean;
    };

    // Through the shared extractor: a migrated definition names its slugs
    // under fieldGroup / fieldGroups, and missing them emitted `unknown` —
    // dropping the static contract for every migrated field-group field.
    const { single, many } = extractFieldGroupReferences(componentField);
    const { repeatable } = componentField;

    let baseType: string;

    if (single !== undefined) {
      // Single component mode
      baseType = this.toComponentInterfaceName(single);
    } else if (many !== undefined && many.length > 0) {
      // Multi-component mode (dynamic zone) - create union type
      const componentTypes = many.map(slug =>
        this.toComponentInterfaceName(slug)
      );
      baseType = componentTypes.join(" | ");
    } else {
      // No component specified - fallback to unknown
      return "unknown";
    }

    // Wrap in array if repeatable
    if (repeatable) {
      if (many !== undefined && many.length > 1) {
        // Multi-component array needs parentheses
        return `(${baseType})[]`;
      }
      return `${baseType}[]`;
    }

    return baseType;
  }

  /**
   * Builds object properties for nested fields (array items, groups).
   */
  private buildObjectProperties(
    fields: FieldConfig[],
    allCollections: DynamicCollectionRecord[],
    allComponents: DynamicFieldGroupRecord[] = []
  ): string {
    // Extra indentation for nested properties
    return this.fieldMembers(fields, allCollections, allComponents)
      .map(member => "  " + member)
      .join("\n");
  }

  /**
   * The member line of each data field in `fields`, in order: the one walk an
   * interface, a group and a repeater row all make over their fields.
   */
  private fieldMembers(
    fields: readonly FieldConfig[],
    allCollections: DynamicCollectionRecord[],
    allComponents: DynamicFieldGroupRecord[]
  ): string[] {
    const members: string[] = [];
    for (const field of addressableFieldsOf(fields)) {
      if (!isDataField(field) && !isPluginDataField(field)) continue;
      const member = this.generateFieldType(
        field,
        allCollections,
        allComponents
      );
      if (member) members.push(member);
    }
    return members;
  }

  /**
   * The JSDoc block above a generated interface, or nothing when comments are
   * off: the summary lines (an empty one is a blank comment line), then the
   * entity's own description when it has one, then the generated marker.
   */
  private docComment(summary: string[], description?: string | null): string[] {
    if (!this.includeComments) return [];
    const lines = ["/**", ...summary.map(line => (line ? ` * ${line}` : " *"))];
    if (description) lines.push(" *", ` * ${description}`);
    lines.push(" *", " * @generated by Nextly TypeGenerator", " */");
    return lines;
  }

  // ============================================================
  // Input Types Generation
  // ============================================================

  /**
   * Generates Create and Update input types for a collection.
   */
  private generateCollectionInputTypes(
    collection: DynamicCollectionRecord
  ): string {
    const interfaceName = this.toPascalCase(collection.slug);
    const lines: string[] = [];

    // Create input type (omit id and timestamps)
    if (this.includeComments) {
      lines.push("/**");
      lines.push(` * ${collection.labels.singular} create input type.`);
      lines.push(" * Omits id and timestamp fields.");
      lines.push(" *");
      lines.push(" * @generated by Nextly TypeGenerator");
      lines.push(" */");
    }

    // A create is never judged by version, so it carries none.
    const omitFields = ["id", "_rev"];
    if (collection.timestamps) {
      omitFields.push("createdAt", "updatedAt");
    }

    // The lifecycle column is NOT NULL with a default, so a read always has a
    // value and the interface states it as required. A CREATE may omit it and
    // take the default, so it is dropped from the `Omit` and reintroduced as an
    // optional member rather than inherited as a required one.
    const createOmits = hasLifecycleStatus(collection)
      ? [...omitFields, "status"]
      : omitFields;
    const createBase = `Omit<${interfaceName}, ${createOmits.map(f => `"${f}"`).join(" | ")}>`;
    lines.push(
      `export type ${interfaceName}CreateInput = ${
        hasLifecycleStatus(collection)
          ? `${createBase} & { status?: ${interfaceName}["status"] }`
          : createBase
      };`
    );
    lines.push("");

    // Update input type (all fields optional except id)
    if (this.includeComments) {
      lines.push("/**");
      lines.push(` * ${collection.labels.singular} update input type.`);
      lines.push(" * All fields are optional except id.");
      lines.push(" *");
      lines.push(" * @generated by Nextly TypeGenerator");
      lines.push(" */");
    }

    lines.push(
      `export type ${interfaceName}UpdateInput = Partial<${interfaceName}> & { id: string; ${OVERWRITE_MEMBER} };`
    );

    return lines.join("\n");
  }

  /**
   * Generates Update input type for a Single.
   * Singles don't have a Create input type since they auto-create on first access.
   */
  private generateSingleUpdateInput(single: DynamicSingleRecord): string {
    const interfaceName = this.toPascalCase(single.slug);
    const lines: string[] = [];

    // Update input type (all fields optional, omit id and updatedAt)
    if (this.includeComments) {
      lines.push("/**");
      lines.push(` * ${single.label} update input type.`);
      lines.push(" * All fields are optional. Omits id and updatedAt.");
      lines.push(" *");
      lines.push(" * @generated by Nextly TypeGenerator");
      lines.push(" */");
    }

    lines.push(
      `export type ${interfaceName}UpdateInput = Partial<Omit<${interfaceName}, "id" | "updatedAt">> & { ${OVERWRITE_MEMBER} };`
    );

    return lines.join("\n");
  }

  // ============================================================
  // Config Interface Generation
  // ============================================================

  /**
   * Generates the Config interface that maps slugs to types.
   */
  private generateConfigInterface(
    collections: DynamicCollectionRecord[],
    singles: DynamicSingleRecord[] = [],
    components: DynamicFieldGroupRecord[] = [],
    permissionSlugs: string[] = [],
    eventNames: string[] = []
  ): string {
    const lines: string[] = [];

    if (this.includeComments) {
      lines.push("/**");
      lines.push(
        " * Configuration interface mapping collection, single, and field group slugs to their types."
      );
      lines.push(" *");
      lines.push(" * @generated by Nextly TypeGenerator");
      lines.push(" */");
    }

    lines.push("export interface Config {");

    // Collections section
    lines.push("  collections: {");
    for (const collection of collections) {
      const interfaceName = this.toPascalCase(collection.slug);
      lines.push(`    "${collection.slug}": ${interfaceName};`);
    }
    lines.push("  };");

    lines.push(...this.collectionDraftsConfigSection(collections));

    // Singles section
    lines.push("  singles: {");
    for (const single of singles) {
      const interfaceName = this.toPascalCase(single.slug);
      lines.push(`    "${single.slug}": ${interfaceName};`);
    }
    lines.push("  };");

    // Field groups section
    lines.push("  fieldGroups: {");
    for (const component of components) {
      const interfaceName = this.toComponentInterfaceName(component.slug);
      lines.push(`    "${component.slug}": ${interfaceName};`);
    }
    lines.push("  };");

    // Which fields above are backed by a timestamp column. The interfaces
    // describe the WIRE, where every timestamp is formatted text; in process
    // the driver hands back a Date for exactly these fields, and
    // `RowFromCollectionSlug` reads this map to say so. Names only: the rule
    // that applies them lives in the library, so it can improve without every
    // project regenerating.
    lines.push("  collectionDateFields: {");
    for (const collection of collections) {
      lines.push(
        `    "${collection.slug}": ${this.dateFieldUnion(
          collection.fields,
          collection.timestamps ? ["createdAt", "updatedAt"] : []
        )};`
      );
    }
    lines.push("  };");

    // A single's own date fields, and deliberately NOT its `updatedAt`. A
    // single is read through a deserializer that normalizes the system
    // timestamps to ISO strings, so `updatedAt` really is a string in process
    // here, unlike everywhere else. Its user-declared date fields are not
    // touched by that step and arrive as the `Date` the driver decoded.
    lines.push("  singleDateFields: {");
    for (const single of singles) {
      lines.push(
        `    "${single.slug}": ${this.dateFieldUnion(single.fields, [])};`
      );
    }
    lines.push("  };");

    // Permissions section (D47) — key union only; permission payloads are not
    // typed. Sorted + deduped for deterministic output. Narrows `PermissionSlug`.
    // Emitted ONLY when non-empty: an empty map would make `keyof P` resolve to
    // `never` (breaking every PermissionSlug); omitting the key falls back to
    // `string` (the safe default — same convention as CollectionSlug).
    const permissions = uniqueSorted(permissionSlugs);
    if (permissions.length > 0) {
      lines.push("  permissions: {");
      for (const slug of permissions) {
        lines.push(`    "${slug}": true;`);
      }
      lines.push("  };");
    }

    // Events section (D47) — key union only; event payloads are not typed.
    // Sorted + deduped; emitted only when non-empty (see permissions above).
    const events = uniqueSorted(eventNames);
    if (events.length > 0) {
      lines.push("  events: {");
      for (const name of events) {
        lines.push(`    "${name}": true;`);
      }
      lines.push("  };");
    }

    // Languages section: the codes the configuration locks, and old codes still accepted. Emitted
    // only when there are some, as the permissions and events above are: an empty map would type
    // every read's language as `never`, where none written leaves it any code.
    lines.push(...this.localesConfigSection());

    // Workflows section: each attached workflow's stage and step names, by
    // collection and Single. Emitted only when one is attached, as the
    // permissions and events above are.
    lines.push(...this.workflowConfigSection(collections, singles));

    // User section
    lines.push("  user: User;");

    lines.push("}");

    return lines.join("\n");
  }

  /**
   * The `Config` lines naming the draft interface of each collection that
   * keeps drafts, which the read API returns from a read that can return a
   * draft. None when no collection keeps drafts, as the permissions and events
   * maps are emitted only when non-empty, so a project without drafts
   * generates the file it did before.
   */
  private collectionDraftsConfigSection(
    collections: DynamicCollectionRecord[]
  ): string[] {
    const withDrafts = collections.filter(hasLifecycleStatus);
    if (withDrafts.length === 0) return [];
    return [
      "  collectionDrafts: {",
      ...withDrafts.map(
        ({ slug }) => `    "${slug}": ${this.toDraftInterfaceName(slug)};`
      ),
      "  };",
    ];
  }

  /**
   * The `Config` lines naming the site's languages: `locales`, the codes the configuration locks,
   * exactly as configured; and `deprecatedLocales`, each old code still accepted with the code to
   * use, marked deprecated. Sorted for deterministic output; none of either where there are none.
   */
  private localesConfigSection(): string[] {
    const lines: string[] = [];
    const codes = uniqueSorted([...this.locales]);
    if (codes.length > 0) {
      lines.push("  locales: {");
      for (const code of codes)
        lines.push(`    ${JSON.stringify(code)}: true;`);
      lines.push("  };");
    }
    const old = uniqueSorted(Object.keys(this.deprecatedLocales));
    if (old.length > 0) {
      lines.push("  deprecatedLocales: {");
      for (const code of old) {
        const current = JSON.stringify(this.deprecatedLocales[code]);
        lines.push(`    /** @deprecated Use ${current}. */`);
        lines.push(`    ${JSON.stringify(code)}: ${current};`);
      }
      lines.push("  };");
    }
    return lines;
  }

  // ============================================================
  // Module Augmentation Generation
  // ============================================================

  /**
   * Generates module augmentation for type-safe collection access.
   */
  private generateModuleAugmentationCode(): string {
    const lines: string[] = [];

    if (this.includeComments) {
      lines.push("/**");
      lines.push(" * Module augmentation for type-safe collection access.");
      lines.push(" * This extends the Nextly module with generated types.");
      lines.push(" *");
      lines.push(" * @generated by Nextly TypeGenerator");
      lines.push(" */");
    }

    lines.push(`declare module "${this.moduleToAugment}" {`);
    lines.push("  export interface GeneratedTypes extends Config {}");
    lines.push("}");

    return lines.join("\n");
  }

  // ============================================================
  // Utility Methods
  // ============================================================

  /**
   * The union of field names an entity stores in a timestamp column, written as
   * a TypeScript type expression.
   *
   * A `date` field is stored as a timestamp, and so is a plugin field whose
   * declared storage primitive is `date` — the same two cases the column
   * descriptor maps to a timestamp column, so the emitted names are exactly the
   * ones the driver decodes. `never` when there are none, which leaves the row
   * type equal to the wire type.
   */
  private dateFieldUnion(
    fields: readonly FieldConfig[],
    builtIn: readonly string[]
  ): string {
    const names = [...builtIn];
    for (const field of addressableFieldsOf(fields)) {
      if (!("name" in field) || !field.name) continue;
      if (isDateField(field) || pluginStorageFieldType(field) === "date") {
        names.push(field.name);
      }
    }
    if (names.length === 0) return "never";
    return names.map(name => `"${name}"`).join(" | ");
  }

  /**
   * The type a relationship or upload names for the collection it points at.
   *
   * A configured collection is its own generated interface. `users` and
   * `media` are built in when the config does not declare them, so no
   * interface is generated per slug: a user is the generated `User`, and a
   * media row is Nextly's `MediaFile`. Any other slug keeps its own name.
   */
  private relationTargetType(
    slug: string,
    allCollections: DynamicCollectionRecord[]
  ): string {
    if (allCollections.some(c => c.slug === slug)) {
      return this.toPascalCase(slug);
    }
    if (slug === "users") return "User";
    if (slug === "media") {
      this.referencesBuiltInMedia = true;
      this.interfaceReferencesBuiltInMedia = true;
      return this.builtInMediaName;
    }
    return this.toPascalCase(slug);
  }

  /**
   * An entity's type name, as both generators name it (`typeIdentifierOf`): valid TypeScript
   * whatever the slug. e.g., "blog-posts" -> "BlogPosts", "404" -> "_404".
   */
  private toPascalCase(slug: string): string {
    return typeIdentifierOf(slug);
  }

  /**
   * Converts a field group slug to its generated interface name.
   *
   * e.g. "seo" -> "SeoFieldGroup", "hero-section" -> "HeroSectionFieldGroup".
   * The suffix matches the `Config.fieldGroups` map key so the generated file
   * reads in one vocabulary.
   */
  private toComponentInterfaceName(slug: string): string {
    return this.toPascalCase(slug) + "FieldGroup";
  }

  /**
   * The name of a collection's draft interface: its entry interface's name
   * with `Draft` after it, e.g. "posts" -> "PostsDraft".
   */
  private toDraftInterfaceName(slug: string): string {
    return this.toPascalCase(slug) + "Draft";
  }

  /**
   * A plugin field retyped as the scalar its storage primitive writes.
   *
   * `hasMany` goes with it: the primitive maps to one column, so generating a
   * list would promise a shape the table cannot hold — the column mapper and
   * the Zod fallback both emit the scalar.
   */
  /**
   * Start recording plugin expressions for one interface, returning the map to
   * restore afterwards.
   *
   * The recorder is swapped rather than diffed: the same generator can produce
   * an interface twice, and two interfaces can share a field object, either of
   * which makes "what was added since" report nothing for the later call.
   */
  private beginOwnExpressions(declares: string): {
    expressions: Map<object, string>;
    emissions: Array<{ expression: string; imported: ReadonlySet<string> }>;
    referencesBuiltInMedia: boolean;
    builtInMediaName: string;
  } {
    const outer = {
      expressions: this.pluginExpressions,
      emissions: this.pluginEmissions,
      referencesBuiltInMedia: this.interfaceReferencesBuiltInMedia,
      builtInMediaName: this.builtInMediaName,
    };
    this.pluginExpressions = new Map();
    this.interfaceReferencesBuiltInMedia = false;
    // Generated on its own, an interface has only its own name to collide
    // with; inside a types file the file's choice already accounts for it.
    if (!this.inTypesFile) {
      this.builtInMediaName = this.freeName("MediaFile", new Set([declares]));
    }
    // Scoped with them: this interface reserves against what IT wrote, so
    // emissions from an earlier call would make it credit the generator with
    // text that is not in this body and under-reserve.
    this.pluginEmissions = [];
    return outer;
  }

  /**
   * Finish that recording: the imports this interface's own expressions need,
   * with its entries merged back so `generateTypesFile` keeps accumulating
   * across entities — which it needs both for the file's imports and to tell
   * its own use of a global utility apart from a plugin's.
   *
   * `declares` is the interface's own name, the one binding a lone interface
   * introduces and one an import of that name would conflict with. `body` is
   * the emitted source, read for the globals it relies on.
   */
  private endOwnExpressions(
    outer: {
      expressions: Map<object, string>;
      emissions: Array<{ expression: string; imported: ReadonlySet<string> }>;
      referencesBuiltInMedia: boolean;
      builtInMediaName: string;
    },
    declares: string,
    body: string
  ): string[] {
    const own = this.pluginExpressions;
    // The globals this one interface wrote, on the same terms the whole-file
    // path uses: an import landing beside it shadows them just as surely.
    const reserved = new Set([declares]);
    this.reserveGlobalsWritten(body, reserved);
    const imports = pluginCodegenImports(
      [{ fields: [...own.keys()] }],
      reserved,
      "tsImports",
      own
    );
    for (const [field, expression] of own) {
      outer.expressions.set(field, expression);
    }
    // Concatenated rather than merged: a repeat is the thing the whole-file
    // reservation has to see.
    outer.emissions.push(...this.pluginEmissions);
    this.pluginExpressions = outer.expressions;
    this.pluginEmissions = outer.emissions;
    // The built-in media row is named by the generator itself, not a plugin,
    // so its import is added here rather than found among the expressions.
    if (this.interfaceReferencesBuiltInMedia) {
      imports.unshift(this.builtInMediaImport());
    }
    this.interfaceReferencesBuiltInMedia = outer.referencesBuiltInMedia;
    this.builtInMediaName = outer.builtInMediaName;
    return imports;
  }

  /** The import that brings Nextly's media row in under this output's name. */
  private builtInMediaImport(): string {
    return this.builtInMediaName === "MediaFile"
      ? `import type { MediaFile } from "nextly";`
      : `import type { MediaFile as ${this.builtInMediaName} } from "nextly";`;
  }

  /**
   * `wanted` when nothing here declares it, otherwise the first free
   * `Nextly<wanted>`, `Nextly<wanted>2`, ...
   */
  private freeName(wanted: string, declared: ReadonlySet<string>): string {
    if (!declared.has(wanted)) return wanted;
    let candidate = `Nextly${wanted}`;
    for (let n = 2; declared.has(candidate); n++) {
      candidate = `Nextly${wanted}${n}`;
    }
    return candidate;
  }

  /**
   * Reserve the globals this output relies on resolving, so no import shadows
   * them. Shared with the Zod generator, which emits different files from the
   * same expressions and needs the identical rule.
   */
  private reserveGlobalsWritten(body: string, reserved: Set<string>): void {
    reserveAppliedGlobals(body, this.pluginEmissions, reserved);
  }

  private asScalarStorageField(
    field: DataFieldConfig,
    storageType: Parameters<typeof asStorageEquivalentField>[1]
  ): DataFieldConfig {
    // Delegated so this and the Zod generator drop `hasMany` by the same rule;
    // two copies of it is how the storage fallbacks drifted apart before.
    return asScalarStorageField(field, storageType);
  }

  /**
   * Every top-level name this run will declare.
   *
   * An import sharing one of these conflicts with the local declaration
   * (TS2440), so the import scan is given them to refuse the clash before the
   * file is written. `User` is always emitted, `Config` when the config
   * interface is generated, and the rest are one interface per entity plus the
   * input aliases when those are generated — a collection declares
   * `<Name>CreateInput` and `<Name>UpdateInput`, a single `<Name>UpdateInput`.
   */
  private declaredInterfaceNames(
    collections: DynamicCollectionRecord[],
    singles: DynamicSingleRecord[],
    components: DynamicFieldGroupRecord[]
  ): Set<string> {
    // `GeneratedTypes` is deliberately absent: it is only ever declared inside
    // `declare module`, which creates no top-level binding, so an import of
    // that name coexists with it. `Config` is declared only when the config
    // interface is generated.
    const names = new Set<string>(["User"]);
    if (this.generateConfig) names.add("Config");
    for (const { typeName } of this.entityTypeNames(
      collections,
      singles,
      components
    )) {
      names.add(typeName);
    }
    return names;
  }

  /**
   * Every name this run declares for an entity, with whose it is, as a sentence names it: the one
   * list both `declaredInterfaceNames` and `typeNameClash` read, so neither can miss a name the
   * other knows. The input aliases come last and are marked, and only a run that writes them has
   * them. `User` and `Config` are the file's own and belong to no entity, so they are not here.
   */
  private *entityTypeNames(
    collections: DynamicCollectionRecord[],
    singles: DynamicSingleRecord[],
    components: DynamicFieldGroupRecord[]
  ): Generator<EntityTypeName> {
    for (const { slug } of collections) {
      yield {
        typeName: this.toPascalCase(slug),
        owner: `collection '${slug}'`,
        entity: { kind: "collection", slug },
      };
    }
    for (const collection of collections) {
      if (!hasLifecycleStatus(collection)) continue;
      yield {
        typeName: this.toDraftInterfaceName(collection.slug),
        owner: `the draft type of collection '${collection.slug}'`,
        entity: { kind: "collection", slug: collection.slug },
      };
    }
    for (const { slug } of singles) {
      yield {
        typeName: this.toPascalCase(slug),
        owner: `single '${slug}'`,
        entity: { kind: "single", slug },
      };
    }
    for (const { slug } of components) {
      yield {
        typeName: this.toComponentInterfaceName(slug),
        owner: `field group '${slug}'`,
        entity: { kind: "field group", slug },
      };
    }
    for (const { kind, slug } of this.attachedSlugs(collections, singles)) {
      for (const typeName of this.workflowAliasNames(slug)) {
        yield {
          typeName,
          owner: `the workflow of ${kind} '${slug}'`,
          entity: { kind, slug },
        };
      }
    }
    if (!this.generateInputTypes) return;
    for (const { slug } of collections) {
      const name = this.toPascalCase(slug);
      yield {
        typeName: `${name}CreateInput`,
        owner: `the create input of collection '${slug}'`,
        entity: { kind: "collection", slug },
        input: true,
      };
      yield {
        typeName: `${name}UpdateInput`,
        owner: `the update input of collection '${slug}'`,
        entity: { kind: "collection", slug },
        input: true,
      };
    }
    // Singles are update-only; there is no create input for them.
    for (const { slug } of singles) {
      yield {
        typeName: `${this.toPascalCase(slug)}UpdateInput`,
        owner: `the update input of single '${slug}'`,
        entity: { kind: "single", slug },
        input: true,
      };
    }
  }

  /**
   * Each collection and Single a registered workflow is attached to, with its
   * stage and step names, in declaration order: collections, then Singles.
   */
  private *attachedSlugs(
    collections: DynamicCollectionRecord[],
    singles: DynamicSingleRecord[]
  ): Generator<{
    kind: "collection" | "single";
    slug: string;
    names: { stages: string[]; steps: string[] };
  }> {
    for (const [kind, list] of [
      ["collection", collections],
      ["single", singles],
    ] as const) {
      for (const { slug } of list) {
        const names = this.workflowNamesOf(kind, slug);
        if (names !== undefined) yield { kind, slug, names };
      }
    }
  }

  /**
   * The stage and step names of the workflow attached to a collection or
   * Single, from the registered workflows, or `undefined` when none is.
   */
  private workflowNamesOf(
    kind: "collection" | "single",
    slug: string
  ): { stages: string[]; steps: string[] } | undefined {
    const attached = workflowAttachedTo(kind, slug);
    if (attached === undefined) return undefined;
    return {
      stages: attached.workflow.stages.map(stage => stage.name),
      steps: attached.workflow.steps.map(step => step.name),
    };
  }

  /** The two aliases an attached workflow generates for a collection or Single. */
  private workflowAliasNames(slug: string): [string, string] {
    const name = this.toPascalCase(slug);
    return [`${name}WorkflowStage`, `${name}WorkflowStep`];
  }

  /** A union of string literals, or `never` for none. */
  private literalUnion(values: readonly string[]): string {
    return values.length === 0
      ? "never"
      : values.map(value => JSON.stringify(value)).join(" | ");
  }

  /** The Stage and Step aliases of every attached workflow, as lines. */
  private workflowUnions(
    collections: DynamicCollectionRecord[],
    singles: DynamicSingleRecord[]
  ): string[] {
    const lines: string[] = [];
    for (const { slug, names } of this.attachedSlugs(collections, singles)) {
      const [stage, step] = this.workflowAliasNames(slug);
      if (this.includeComments) {
        lines.push(
          `/** The stages and steps of the workflow \`${slug}\` is attached to. */`
        );
      }
      lines.push(`export type ${stage} = ${this.literalUnion(names.stages)};`);
      lines.push(`export type ${step} = ${this.literalUnion(names.steps)};`);
      lines.push("");
    }
    return lines;
  }

  /** The `workflows` member of `Config`, or nothing when none is attached. */
  private workflowConfigSection(
    collections: DynamicCollectionRecord[],
    singles: DynamicSingleRecord[]
  ): string[] {
    const attached = [...this.attachedSlugs(collections, singles)];
    if (attached.length === 0) return [];
    const membersOf = (kind: "collection" | "single") =>
      attached
        .filter(entry => entry.kind === kind)
        .map(({ slug }) => {
          const [stage, step] = this.workflowAliasNames(slug);
          return `      "${slug}": { stage: ${stage}; step: ${step} };`;
        });
    return [
      "  workflows: {",
      "    collections: {",
      ...membersOf("collection"),
      "    };",
      "    singles: {",
      ...membersOf("single"),
      "    };",
      "  };",
    ];
  }

  /**
   * Fails when two entities would generate the same interface name, before a
   * file is made of them. A clash with an input alias is left to
   * `typeNameClash`, which `generate:types` and `build` ask first: `db:sync
   * --types` asks nothing first, and goes on with such a pair.
   */
  private assertNoInterfaceNameCollisions(
    collections: DynamicCollectionRecord[],
    singles: DynamicSingleRecord[],
    components: DynamicFieldGroupRecord[]
  ): void {
    const clash = firstNameClash(
      [...this.entityTypeNames(collections, singles, components)].filter(
        ({ input }) => input !== true
      )
    );
    if (clash === undefined) return;
    throw NextlyError.validation({
      errors: [
        {
          path: "fieldGroups",
          code: "GENERATED_TYPE_NAME_COLLISION",
          message:
            `${clash.first} and ${clash.second} both generate the ` +
            `interface '${clash.typeName}'. Rename one of them: the ` +
            `generated types cannot distinguish the two. A renamed entity ` +
            `starts with a new, empty table, and the old one is dropped ` +
            `with its content.`,
        },
      ],
      logContext: {
        reason: "generated-type-name-collision",
        interfaceName: clash.typeName,
        claimedBy: clash.first,
        conflictsWith: clash.second,
      },
    });
  }

  /**
   * The first two entities that would generate one type name, each as a
   * sentence names it, or undefined where every name is its own.
   *
   * Distinct slugs can still collide: a field group `seo` and a collection
   * `seo-field-group` both produce `SeoFieldGroup`, because the suffix this
   * appends is itself a legal part of a slug. Slug-uniqueness validation does
   * not catch it — the slugs differ. TypeScript would then MERGE the two
   * declarations rather than reject them, so each `Config` entry would silently
   * acquire the other's required fields and the generated API would type calls
   * against a shape no row ever has.
   */
  typeNameClash(
    collections: DynamicCollectionRecord[],
    singles: DynamicSingleRecord[],
    components: DynamicFieldGroupRecord[]
  ): TypeNameClash | undefined {
    return firstNameClash(
      this.entityTypeNames(collections, singles, components)
    );
  }

  /**
   * Escapes a string for use in TypeScript string literal.
   */
  private escapeString(str: string): string {
    return str
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r")
      .replace(/\t/g, "\\t");
  }
}
