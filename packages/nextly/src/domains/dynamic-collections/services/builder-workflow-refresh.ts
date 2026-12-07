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
import type {
  assertBuilderWorkflowNamed,
  ConfiguredComponent,
} from "../../workflows/registry";

/**
 * Whether a Builder save bears on a workflow: it names one (or removes one), or the entity has
 * one from the Schema Builder, in force or fallen back from, and the save changes what it needs
 * (Draft/Published, history, the fields). Any other save leaves the workflows as they are.
 */
async function saveTouchesWorkflow(
  body: unknown,
  entity: { kind: "collection" | "single"; slug: string }
): Promise<boolean> {
  if (body === null || typeof body !== "object") return false;
  const sent = body as Record<string, unknown>;
  if (sent.workflow !== undefined) return true;
  if (!["status", "versions", "fields"].some(key => sent[key] !== undefined)) {
    return false;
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
 * After a Builder save, when it named a workflow or changed what one needs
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
