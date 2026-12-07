/**
 * A Schema Builder save that changes a collection's or Single's workflow, or what it depends on,
 * takes effect in the process that made it: the workflows are judged again with the Builder's
 * rows as they now stand, as a start judges them, and published; the entity's step permissions
 * are seeded; and review state follows, as a deploy's does (a workflow added or changed starts
 * every unpublished part at its first stage, a removed one has its review state removed and
 * recorded). A deploy reaches the same state through `nextly migrate` and the start after it.
 *
 * @module domains/dynamic-collections/services/builder-workflow-refresh
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { PermissionSeedService } from "../../auth/services/permission-seed-service";
import {
  builderVersionsOnSave,
  storedBuilderVersions,
} from "../../versions/builder-versions";
import type {
  assertBuilderWorkflowNamed,
  ConfiguredComponent,
} from "../../workflows/registry";

/**
 * Whether a Builder save bears on a workflow: it names one or removes one, or the entity named one
 * before it (attached from the Schema Builder, or fallen back from). Every published judgement
 * holds each Builder entity that names a workflow one way or the other, so any save of such an
 * entity, whatever it changes, is refreshed.
 */
async function saveTouchesWorkflow(
  body: unknown,
  entity: { kind: "collection" | "single"; slug: string }
): Promise<boolean> {
  if (
    body !== null &&
    typeof body === "object" &&
    (body as Record<string, unknown>).workflow !== undefined
  ) {
    return true;
  }
  const { workflowAttachedTo, workflowFallbackOf } = await import(
    "../../workflows/registry"
  );
  const attached = workflowAttachedTo(entity.kind, entity.slug);
  const setInBuilder =
    entity.kind === "collection"
      ? attached?.setInBuilder?.collections
      : attached?.setInBuilder?.singles;
  return (
    setInBuilder?.includes(entity.slug) === true ||
    workflowFallbackOf(entity.kind, entity.slug) !== null
  );
}

/**
 * Judge the workflows again with the Builder's rows, publish the judgement, seed `slug`'s
 * permissions and bring review state into line. Warns of each Builder entity that falls back.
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
    { followRegisteredWorkflows },
  ] = await Promise.all([
    import("../../../di/container"),
    import("../../../di/load-dynamic-tables"),
    import("../../workflows/registry"),
    import("../../workflows/follow-registered"),
  ]);
  if (!container.has("config")) return;
  const config = container.get<
    Parameters<typeof judgeWorkflowsWithBuilderRows>[1] & {
      fieldGroups?: readonly ConfiguredComponent[];
      db?: { uiSchemaFile?: string };
    }
  >("config");
  // The configuration file the code's workflows were registered from, kept as the start found it.
  const configPath =
    registry.registeredWorkflows().find(entry => entry.builtIn !== true)
      ?.configPath ?? null;
  const judgement = await judgeWorkflowsWithBuilderRows(
    adapter,
    config,
    configPath,
    { components: config.fieldGroups ?? [] }
  );
  for (const fallback of judgement.fallbacks) {
    logger.warn(
      registry.workflowFallbackWarning(
        fallback,
        config.db?.uiSchemaFile ?? "ui-schema.json"
      )
    );
  }
  registry.publishWorkflowJudgement(judgement);
  await seedEntityPermissions(container, entity);
  await followRegisteredWorkflows(adapter, judgement.registered.values());
}

/**
 * After a Builder save of an entity that names a workflow, before the save or after it
 * (`saveTouchesWorkflow`), refresh the workflows with the services the save ran with. Nothing
 * where the services are not registered.
 */
export async function refreshAfterBuilderSave(
  body: unknown,
  entity: { kind: "collection" | "single"; slug: string }
): Promise<void> {
  if (entity.slug === "" || !(await saveTouchesWorkflow(body, entity))) return;
  const { container } = await import("../../../di/container");
  if (!container.has("adapter")) return;
  const logger = container.has("logger")
    ? container.get<{ warn?: (message: string) => void }>("logger")
    : undefined;
  const warn = (message: string) => logger?.warn?.(message);
  try {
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

/**
 * Refuse a Builder save whose named workflow a start would fall back from, by the one judge
 * (`assertBuilderWorkflowNamed`), with everything a start judges it with: the configuration in
 * force and every Builder collection and Single as the registry holds them, read strictly. A save
 * naming no workflow is not judged.
 */
export async function assertBuilderWorkflowSavable(
  entity: Parameters<typeof assertBuilderWorkflowNamed>[0],
  kind: "collection" | "single"
): Promise<void> {
  if (entity.workflow === undefined || entity.workflow === null) return;
  const [
    { container },
    registry,
    { loadBuilderEntities, builderWorkflowTargetsOf },
  ] = await Promise.all([
    import("../../../di/container"),
    import("../../workflows/registry"),
    import("../../../di/load-dynamic-tables"),
  ]);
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
        {
          strict: true,
        }
      )
    : { collections: [], singles: [] };
  await registry.assertBuilderWorkflowNamed(entity, kind, {
    config,
    builder: {
      collections: builderWorkflowTargetsOf(
        rows.collections,
        config.collections ?? []
      ),
      singles: builderWorkflowTargetsOf(rows.singles, config.singles ?? []),
    },
    source: { components: config.fieldGroups ?? [] },
  });
}

/** What a schema save judges a workflow by: as stored, or as the save stores it. */
export interface BuilderSaveSettings {
  status?: boolean;
  versions?: unknown;
  localized?: boolean;
  fields?: readonly unknown[];
  workflow?: string | null;
}

/**
 * Judge a schema save of a Builder collection or Single before it writes anything, the one judge
 * every schema save goes through (the Builder's updates and the standalone schema routes). The
 * entity is judged as it stands after the save, `changes` over `stored` (a key left `undefined`
 * keeps the stored value; `null` clears it), with everything a start judges it with
 * (`assertBuilderWorkflowSavable`). Whenever the entity names a workflow, before the save or after
 * it, every save is judged, whatever it changes: what a workflow needs (Draft/Published, history,
 * the fields, and whether the entity is localized, which the draft split reads) is not a list a
 * save can be sorted by. A save of an entity that names none either side is not judged.
 */
export async function judgeBuilderSave(
  kind: "collection" | "single",
  slug: string,
  stored: BuilderSaveSettings,
  changes: BuilderSaveSettings
): Promise<void> {
  const after: BuilderSaveSettings = { ...stored };
  for (const [key, value] of Object.entries(changes)) {
    if (value !== undefined) Object.assign(after, { [key]: value });
  }
  if (!namesWorkflow(stored.workflow) && !namesWorkflow(after.workflow)) {
    return;
  }
  await assertBuilderWorkflowSavable(
    {
      slug,
      status: after.status === true,
      versions: storedBuilderVersions(after.versions),
      localized: after.localized === true,
      fields: after.fields ?? [],
      workflow: after.workflow ?? null,
    },
    kind
  );
}

/**
 * A standalone schema route's save (`nextly/api/collections-schema-detail`,
 * `nextly/api/singles-schema-detail`), settled as the Builder's own update settles it: the history
 * it stores, from the switch and cap its `body` sends over the `stored` setting
 * (`builderVersionsOnSave`), written into `updateData`; then the save judged (`judgeBuilderSave`)
 * before the route writes. The routes take no workflow, so the stored one stays, with the drafts
 * it needs.
 */
export async function settleSchemaRouteSave(
  kind: "collection" | "single",
  slug: string,
  body: Record<string, unknown>,
  stored: {
    status?: boolean;
    versions?: unknown;
    localized?: boolean;
    fields?: readonly unknown[];
    workflow?: string | null;
  },
  updateData: Record<string, unknown>
): Promise<void> {
  const versions = builderVersionsOnSave(
    {
      versions:
        body.versions === undefined ? undefined : body.versions === true,
      versionsMaxPerDoc: body.versionsMaxPerDoc,
    },
    stored
  );
  if (versions !== undefined) updateData.versions = versions;
  await judgeBuilderSave(
    kind,
    slug,
    {
      status: stored.status === true,
      versions: stored.versions,
      localized: stored.localized === true,
      fields: stored.fields ?? [],
      workflow: stored.workflow,
    },
    {
      status: updateData.status as boolean | undefined,
      versions: updateData.versions,
      localized: updateData.localized as boolean | undefined,
      fields: updateData.fields as readonly unknown[] | undefined,
    }
  );
}

/** Whether a stored or sent workflow setting names one. */
function namesWorkflow(workflow: string | null | undefined): boolean {
  return typeof workflow === "string" && workflow !== "";
}
