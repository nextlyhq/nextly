/**
 * A Schema Builder save that changes a collection's or Single's workflow, or what it depends on,
 * takes effect in the process that made it: the workflows are judged again with the Builder's
 * rows as they now stand, as a start judges them, and published; the entity's step permissions
 * are seeded; and review state follows, as a deploy's does (a workflow added or changed starts
 * every unpublished part at its first stage, a removed one has its review state removed and
 * recorded). A deploy reaches the same state through `nextly migrate` and the start after it.
 * A rename of a collection or Single takes effect the same way, once it commits
 * (`renameEntity`), so the workflow follows the entity to its new slug in that process too, and so
 * does a write of its registry row that changes the workflow it names, through the exported
 * collections service or the Single registry (`workflowsFollowRowWrite`).
 *
 * @module domains/dynamic-collections/services/builder-workflow-refresh
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { Logger } from "../../../shared/types";
import type { PermissionSeedService } from "../../auth/services/permission-seed-service";
import { withSchemaChangeExcluded } from "../../schema/services/schema-change-exclusion";
import {
  builderVersionsOnSave,
  storedBuilderVersions,
} from "../../versions/builder-versions";
import type { ConfiguredComponent } from "../../workflows/registry";

/**
 * Whether a Builder save bears on a workflow: it names one or removes one, the entity names one
 * as saved (`entity.workflow`, its row's, where the caller has it), or it named one before (attached
 * from the Schema Builder, or fallen back from, as published). Any save of such an entity, whatever
 * it changes, is refreshed: a row whose workflow no judgement has read yet, such as one a deploy
 * wrote, takes effect at its next save.
 *
 * A rename (`renamedFrom`) is asked under both slugs, since the judgement in force names the entity
 * by the one it had. It hands no row, so its Builder row is read under the new slug: one naming a
 * workflow the judgement has not judged there (`unjudgedBuilderWorkflow`, the question the publish
 * gate asks) bears on it too.
 */
async function saveTouchesWorkflow(
  body: unknown,
  entity: {
    kind: "collection" | "single";
    slug: string;
    workflow?: unknown;
    renamedFrom?: string;
  }
): Promise<boolean> {
  if (sentWorkflow(body) !== undefined || namesWorkflow(entity.workflow)) {
    return true;
  }
  const registry = await import("../../workflows/registry");
  const slugs =
    entity.renamedFrom === undefined
      ? [entity.slug]
      : [entity.renamedFrom, entity.slug];
  const namedBefore = slugs.some(slug => {
    const attached = registry.workflowAttachedTo(entity.kind, slug);
    const setInBuilder =
      entity.kind === "collection"
        ? attached?.setInBuilder?.collections
        : attached?.setInBuilder?.singles;
    return (
      setInBuilder?.includes(slug) === true ||
      registry.workflowFallbackOf(entity.kind, slug) !== null
    );
  });
  if (namedBefore || entity.renamedFrom === undefined) return namedBefore;
  const { unjudgedBuilderWorkflow } = await import(
    "../../workflows/unjudged-builder-workflow"
  );
  return (
    (await unjudgedBuilderWorkflow(registry.currentWorkflowJudgement(), {
      kind: entity.kind,
      slug: entity.slug,
    })) !== null
  );
}

/**
 * Judge the workflows again with the Builder's rows, publish the judgement, seed `slug`'s
 * permissions, bring review state into line, and, where the workflows changed, check the
 * scheduled releases they cover again. Warns of each Builder entity that falls back.
 * The configuration's own attachments were judged when it loaded, so they refuse nothing here.
 */
async function refreshBuilderWorkflows(
  adapter: DrizzleAdapter,
  entity: { kind: "collection" | "single"; slug: string },
  logger: { warn: (message: string) => void }
): Promise<void> {
  const [
    { container },
    { judgeWorkflowsWithBuilderRows },
    registry,
    { followRegisteredWorkflows, registriesAlike },
    { recheckReleasesInWorkflowScopes },
  ] = await Promise.all([
    import("../../../di/container"),
    import("../../../di/load-dynamic-tables"),
    import("../../workflows/registry"),
    import("../../workflows/follow-registered"),
    import("../../workflows/release-recheck-signal"),
  ]);
  if (!container.has("config")) return;
  const config = container.get<
    Parameters<typeof judgeWorkflowsWithBuilderRows>[1] & {
      fieldGroups?: readonly ConfiguredComponent[];
      db?: { uiSchemaFile?: string };
    }
  >("config");
  // The configuration file the code's workflows were registered from, kept as the start found it:
  // the published judgement's own, else the one an attached workflow shows.
  const configPath =
    registry.currentWorkflowJudgement().configPath ??
    registry.registeredWorkflows().find(entry => entry.builtIn !== true)
      ?.configPath ??
    null;
  const judgement = await judgeWorkflowsWithBuilderRows(
    adapter,
    config,
    configPath,
    { components: config.fieldGroups ?? [] }
  );
  // Neither published nor followed where a Builder registry could not be read, as a start holds
  // its own follow back (`workflowFollowHeldBack`): the entities that registry holds are unknown,
  // so following would remove their review state as though their workflows had been taken away.
  // The strict read above already refuses such a registry; this keeps a judgement that names one
  // from ever being acted on here. The judgement in force stays, and the next start judges again.
  if (registry.workflowFollowHeldBack(judgement)) {
    logger.warn(
      `The review workflows were not judged again, since ${(judgement.builderRowsUnread ?? []).join(", ")} could not be read. They take effect at the next start.`
    );
    return;
  }
  for (const fallback of judgement.fallbacks) {
    logger.warn(
      registry.workflowFallbackWarning(
        fallback,
        config.db?.uiSchemaFile ?? "ui-schema.json"
      )
    );
  }
  const previous = registry.currentWorkflowJudgement().registered;
  registry.publishWorkflowJudgement(judgement);
  await seedEntityPermissions(container, entity);
  await followRegisteredWorkflows(adapter, judgement.registered.values());
  // A workflow attached, changed or switched turns the publish gate on, or withdraws approvals,
  // for documents a scheduled release may already hold: those releases are checked again now, as
  // a start checks them, so one that would publish an unapproved draft stops before its moment
  // and its owner is told. Once the judgement is published and review state follows it, which is
  // what the checks read; nothing where the save left every workflow and attachment as it was.
  if (!registriesAlike(previous, judgement.registered)) {
    await recheckReleasesInWorkflowScopes();
  }
}

/**
 * After a Builder save of an entity that names a workflow, before the save or after it
 * (`saveTouchesWorkflow`), refresh the workflows with the services the save ran with. Nothing
 * where the services are not registered. A rename asks the same, with the slug it moved from.
 */
export async function refreshAfterBuilderSave(
  body: unknown,
  entity: {
    kind: "collection" | "single";
    slug: string;
    /** The workflow the entity's row names as saved, where the caller has the row. */
    workflow?: unknown;
    /** The slug a rename moved the entity from: the one the judgement in force names it by. */
    renamedFrom?: string;
  }
): Promise<void> {
  if (entity.slug === "") return;
  const { container } = await import("../../../di/container");
  if (!container.has("adapter")) return;
  const logger = container.has("logger")
    ? container.get<{ warn?: (message: string) => void }>("logger")
    : undefined;
  const warn = (message: string) => logger?.warn?.(message);
  try {
    // Inside the guard: a rename's question reads its registry row, and a read that fails after
    // the change has committed is the next start's to settle, never the change's answer.
    if (!(await saveTouchesWorkflow(body, entity))) return;
    await refreshBuilderWorkflows(
      container.get<DrizzleAdapter>("adapter"),
      entity,
      { warn }
    );
  } catch (error) {
    // The save itself landed: saying it failed would be untrue. The workflows are judged again at
    // the next start, as a deploy's are.
    warn(
      `The review workflow of \`${entity.slug}\` was saved, and takes effect at the next start: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

/**
 * What a registry row write of a collection or Single holds that its workflow's judgement reads:
 * the workflow it names, its Draft/Published switch, its history setting, its fields and whether
 * it is localized; and, as stored, the hash of its stored fields. As stored before the write, or
 * as the write sends them, a key left `undefined` where it sends none.
 */
export interface WorkflowRowSettings {
  workflow?: unknown;
  status?: unknown;
  versions?: unknown;
  fields?: unknown;
  localized?: unknown;
  schemaHash?: unknown;
}

/**
 * Write a collection's or Single's registry row with `write`, and where the write bears on its
 * workflow (`rowWriteBearsOnWorkflow`) have it take effect in this process as a rename does
 * (`renameEntity`): the write holds the schema lock, so its refresh serializes with saves and an
 * older one never publishes over a newer save's, and once it commits the workflows are judged again
 * with the rows as it left them (`refreshAfterBuilderSave`, which logs a refresh that fails rather
 * than fail the write that landed). Held until an enclosing transaction commits where the write is
 * nested in one, and dropped if that rolls back. The rows of the exported collections service
 * (`updateCollectionMetadata`) and the Single registry (`updateSingle`) are written so.
 *
 * A write that does not bear on the workflow, one that sends none of these settings included, runs
 * as it is and leaves the judgement in force as it stands. So does one made inside a Schema
 * Builder change (`inSchemaBuilderChange`): every Builder save and schema route writes its row
 * inside one and judges the workflows again once its whole save is made (`workflowsFollowSave`),
 * so it is judged once. A rename is followed by `renameEntity` itself.
 */
export async function workflowsFollowRowWrite<T>(
  adapter: DrizzleAdapter,
  logger: Logger,
  row: {
    kind: "collection" | "single";
    slug: string;
    stored: WorkflowRowSettings;
    sent: WorkflowRowSettings;
  },
  write: () => Promise<T>
): Promise<T> {
  if (!(await rowWriteBearsOnWorkflow(row))) return write();
  // Loaded with the writer scope it asks, as the schema lock loads it.
  const { inSchemaBuilderChange } = await import(
    "../../schema/migrate-create/writer-hold"
  );
  if (inSchemaBuilderChange()) return write();
  const entity = { kind: row.kind, slug: row.slug };
  return withSchemaChangeExcluded(
    {
      adapter,
      logger,
      label: `change the workflow settings of ${row.kind} "${row.slug}"`,
      // A row write and no DDL: the lock is taken where its table exists, never created.
      issuesDdl: false,
    },
    async () => {
      const written = await write();
      // Judged from the committed rows: run now where the write's transaction was its own, held
      // until the enclosing one commits where it was nested. The workflow sent is the save's body,
      // so the refresh runs for a removal as for a workflow named, and for a write of the other
      // settings alone, of an entity the judgement records a fallback for, as for any save of it.
      await adapter.afterCommit(() =>
        refreshAfterBuilderSave({ workflow: row.sent.workflow }, entity)
      );
      return written;
    }
  );
}

/**
 * Whether a row write bears on the entity's workflow: it changes the workflow the row names; or,
 * while the judgement in force records a fallback for the entity, it changes what that fallback's
 * rule read of the row: whether the entity keeps drafts (`keepsDrafts`, read as a judgement reads
 * the row), its fields (by the hash of what it stores) or its localized flag. A write that sends
 * none of them, or sends what the row holds, does not.
 */
async function rowWriteBearsOnWorkflow(row: {
  kind: "collection" | "single";
  slug: string;
  stored: WorkflowRowSettings;
  sent: WorkflowRowSettings;
}): Promise<boolean> {
  const { stored, sent } = row;
  const named = (workflow: unknown) =>
    namesWorkflow(workflow) ? workflow : null;
  if (
    sent.workflow !== undefined &&
    named(sent.workflow) !== named(stored.workflow)
  ) {
    return true;
  }
  const sendsJudgedSettings = [
    sent.status,
    sent.versions,
    sent.fields,
    sent.localized,
  ].some(value => value !== undefined);
  if (!sendsJudgedSettings) return false;
  const registry = await import("../../workflows/registry");
  if (registry.workflowFallbackOf(row.kind, row.slug) === null) return false;
  return (
    (await changesDraftsKept(row.slug, stored, sent)) ||
    (await changesFieldsOrLocalized(stored, sent))
  );
}

/** Whether the write changes whether the entity keeps drafts, as a judgement reads the row. */
async function changesDraftsKept(
  slug: string,
  stored: WorkflowRowSettings,
  sent: WorkflowRowSettings
): Promise<boolean> {
  if (sent.status === undefined && sent.versions === undefined) return false;
  const [registry, { storedVersions }] = await Promise.all([
    import("../../workflows/registry"),
    import("../../../di/load-dynamic-tables"),
  ]);
  const keeps = (settings: WorkflowRowSettings) =>
    registry.keepsDrafts(
      registry.builderWorkflowTarget({
        slug,
        status: settings.status === true,
        versions: storedVersions(settings.versions),
        fields: [],
      })
    );
  return (
    keeps(stored) !==
    keeps({
      status: sent.status === undefined ? stored.status : sent.status,
      versions: sent.versions === undefined ? stored.versions : sent.versions,
    })
  );
}

/**
 * Whether the write changes the entity's localized flag, or its fields: compared by the hash a
 * save stores of them (`calculateSchemaHash`) with the one the row stores.
 */
async function changesFieldsOrLocalized(
  stored: WorkflowRowSettings,
  sent: WorkflowRowSettings
): Promise<boolean> {
  if (
    sent.localized !== undefined &&
    (sent.localized === true) !== (stored.localized === true)
  ) {
    return true;
  }
  if (!Array.isArray(sent.fields)) return false;
  const { calculateSchemaHash } = await import(
    "../../schema/services/schema-hash"
  );
  return (
    calculateSchemaHash(
      sent.fields as Parameters<typeof calculateSchemaHash>[0]
    ) !== stored.schemaHash
  );
}

/** Seed `entity`'s permissions, its workflow's step permissions among them, where seeding runs. */
async function seedEntityPermissions(
  container: { has(name: string): boolean; get<T>(name: string): T },
  entity: { kind: "collection" | "single"; slug: string }
): Promise<void> {
  if (!container.has("permissionSeedService")) return;
  const seeder = container.get<PermissionSeedService>("permissionSeedService");
  await (entity.kind === "collection"
    ? seeder.seedCollectionPermissions(entity.slug)
    : seeder.seedSinglePermissions(entity.slug));
}

/** What a schema save judges a workflow by: as stored, or as the save stores it. */
export interface BuilderSaveSettings {
  status?: boolean;
  versions?: unknown;
  localized?: boolean;
  fields?: readonly unknown[];
  workflow?: string | null;
}

/** What a schema save of a Builder collection or Single sends that its workflow depends on. */
export interface BuilderSaveRequest {
  /** The version-history switch. */
  versions?: boolean;
  /** The retention sent with the switch, as sent (`builderVersionsOnSave` coerces it). */
  versionsMaxPerDoc?: unknown;
  workflow?: string | null;
  status?: boolean;
  localized?: boolean;
  fields?: readonly unknown[];
}

/**
 * Settle a schema update of a Builder collection or Single, the one place every update settles
 * its workflow (the Builder's collection and Single updates, and the standalone schema routes):
 * the history it stores, from what it sends over `stored` (`builderVersionsOnSave`), and the save
 * judged (`judgeBuilderSave`) before anything is written. `stored` is the row as read under the
 * schema lock, inside the critical section the write happens in, so a save landing between a
 * caller's first read and this one is what the settings and the judgement start from. Answers the
 * history to store, `undefined` where the save leaves it as it is.
 */
export async function settleBuilderSave(
  kind: "collection" | "single",
  slug: string,
  sent: BuilderSaveRequest,
  stored: BuilderSaveSettings
): Promise<ReturnType<typeof builderVersionsOnSave>> {
  const versions = builderVersionsOnSave(sent, stored);
  await judgeBuilderSave(kind, slug, stored, {
    status: sent.status,
    versions,
    localized: sent.localized,
    fields: sent.fields,
    workflow: sent.workflow,
  });
  return versions;
}

/**
 * Judge a schema save of a Builder collection or Single before it writes anything, the one judge
 * every schema save goes through, a create's (`stored` null) as much as an update's. The entity is
 * judged as it stands after the save, `changes` over `stored` (a key left `undefined` keeps the
 * stored value; `null` clears it), beside the configuration in force and every other Builder
 * collection and Single as the registry holds them (`assertBuilderWorkflowNamed`): refused where
 * the workflow it names cannot be used, or where the save would take an attachment from any other
 * entity. Every save is judged, whatever it changes, since a new slug can take another entity's
 * attachment and what a workflow needs is not a list a save can be sorted by; only where the
 * entity names none and no workflow is in force at all is there nothing to judge. The registry is
 * read strictly where the entity names a workflow either side; for any other save a registry that
 * cannot be read leaves it unjudged, as it was before workflows were named.
 */
export async function judgeBuilderSave(
  kind: "collection" | "single",
  slug: string,
  stored: BuilderSaveSettings | null,
  changes: BuilderSaveSettings
): Promise<void> {
  const after: BuilderSaveSettings = { ...stored };
  for (const [key, value] of Object.entries(changes)) {
    if (value !== undefined) Object.assign(after, { [key]: value });
  }
  const names =
    namesWorkflow(stored?.workflow) || namesWorkflow(after.workflow);
  const [{ container }, registry, { loadBuilderEntities, workflowSidesOf }] =
    await Promise.all([
      import("../../../di/container"),
      import("../../workflows/registry"),
      import("../../../di/load-dynamic-tables"),
    ]);
  // Where the entity names none and no workflow is in force anywhere (none attached, none fallen
  // back from), no attachment exists for this save to take, and the registry is not read.
  if (
    !names &&
    registry.registeredWorkflows().length === 0 &&
    registry.workflowFallbacks().length === 0
  ) {
    return;
  }
  const config = container.has("config")
    ? container.get<
        Parameters<typeof registry.judgeWorkflowAttachments>[0] & {
          fieldGroups?: readonly ConfiguredComponent[];
        }
      >("config")
    : {};
  const rows = container.has("adapter")
    ? await loadBuilderEntities(
        container.get<DrizzleAdapter>("adapter"),
        undefined,
        { strict: names }
      )
    : { collections: [], singles: [], components: [] };
  if ((rows.unreadRegistries?.length ?? 0) > 0) return;
  const sides = workflowSidesOf(config, rows);
  const list = kind === "collection" ? "collections" : "singles";
  await registry.assertBuilderWorkflowNamed(
    {
      slug,
      status: after.status === true,
      versions: storedBuilderVersions(after.versions),
      localized: after.localized === true,
      fields: after.fields ?? [],
      workflow: after.workflow ?? null,
    },
    kind,
    {
      config: sides.config,
      // A create judges the entities as they stand without it.
      builder:
        stored === null
          ? {
              ...sides.builder,
              [list]: sides.builder[list].filter(each => each.slug !== slug),
            }
          : sides.builder,
      source: { components: config.fieldGroups ?? [] },
    }
  );
}

/**
 * A standalone schema route's save (`nextly/api/collections-schema-detail`,
 * `nextly/api/singles-schema-detail`), settled as every update is (`settleBuilderSave`) from the
 * row the route read under the schema lock, with the history it stores written into `updateData`.
 * The routes take no workflow, so the stored one stays, with the drafts it needs.
 */
export async function settleSchemaRouteSave(
  kind: "collection" | "single",
  slug: string,
  body: Record<string, unknown>,
  stored: BuilderSaveSettings,
  updateData: Record<string, unknown>
): Promise<void> {
  const versions = await settleBuilderSave(
    kind,
    slug,
    {
      versions:
        body.versions === undefined ? undefined : body.versions === true,
      versionsMaxPerDoc: body.versionsMaxPerDoc,
      status: updateData.status as boolean | undefined,
      localized: updateData.localized as boolean | undefined,
      fields: updateData.fields as readonly unknown[] | undefined,
    },
    stored
  );
  if (versions !== undefined) updateData.versions = versions;
}

/** Whether a stored or sent workflow setting names one. */
function namesWorkflow(workflow: unknown): boolean {
  return typeof workflow === "string" && workflow !== "";
}

/** The workflow a request body sends, a slug or null to remove it; undefined where it sends none. */
function sentWorkflow(body: unknown): unknown {
  return body !== null && typeof body === "object"
    ? (body as Record<string, unknown>).workflow
    : undefined;
}
