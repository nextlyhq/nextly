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
 * collections service or the Single registry (`workflowsFollowRowWrite`). Such a write, a rename
 * among them, is refused where it would take another entity's workflow, as a Builder save is
 * (`assertRowWriteTakesNoWorkflow`).
 *
 * @module domains/dynamic-collections/services/builder-workflow-refresh
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type {
  LoadedBuilderEntities,
  LoadedBuilderEntity,
} from "../../../di/load-dynamic-tables";
import type { Logger } from "../../../shared/types";
import type { PermissionSeedService } from "../../auth/services/permission-seed-service";
import { withSchemaChangeExcluded } from "../../schema/services/schema-change-exclusion";
import {
  builderVersionsOnSave,
  storedBuilderVersions,
} from "../../versions/builder-versions";
import type {
  BuilderWorkflowTarget,
  ConfiguredComponent,
  WorkflowChangeContext,
  WorkflowJudgement,
} from "../../workflows/registry";

import { isJudgedByRun } from "./judged-by-run";
import { publishedLast, refreshInTurn, startReading } from "./refresh-turns";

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
 * Judge the workflows again with the Builder's rows, publish the judgement, seed the permissions of
 * `slug` and of each entity the judgement newly attaches a workflow to, or whose workflow it
 * changed (`reattachedEntities`), bring review state into line, and, where the workflows changed,
 * check the scheduled releases they cover again. Warns of each Builder entity that falls back. Where a
 * refresh that started to read later has published (`startReading`), that one does all of this
 * with newer rows, and only `slug`'s permissions are left to seed here. One that publishes while
 * this one brings review state into line is followed here again.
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
    { reattachedEntities, registriesAlike },
    { recheckReleasesInWorkflowScopes },
  ] = await Promise.all([
    import("../../../di/container"),
    import("../../../di/load-dynamic-tables"),
    import("../../workflows/registry"),
    import("../../workflows/follow-registered"),
    import("../../workflows/release-recheck-signal"),
  ]);
  if (!container.has("config")) return;
  const reading = startReading();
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
  const seeded = [entity];
  if (reading.isNewest()) {
    const previous = registry.publishWorkflowJudgement(judgement);
    reading.published(
      !registriesAlike(previous.registered, judgement.registered)
    );
    // The change may have freed another entity's workflow, whose steps ask for permissions too.
    seeded.push(
      ...reattachedEntities(previous, judgement).filter(
        each => each.kind !== entity.kind || each.slug !== entity.slug
      )
    );
    for (const fallback of judgement.fallbacks) {
      logger.warn(
        registry.workflowFallbackWarning(
          fallback,
          config.db?.uiSchemaFile ?? "ui-schema.json"
        )
      );
    }
  }
  await seedPermissionsOf(container, seeded, logger);
  if (!reading.isNewest()) return;
  // A workflow attached, changed or switched turns the publish gate on, or withdraws approvals,
  // for documents a scheduled release may already hold: those releases are checked again now, as
  // a start checks them, so one that would publish an unapproved draft stops before its moment
  // and its owner is told. Once the judgement is published and review state follows it, which is
  // what the checks read; nothing where the save left every workflow and attachment as it was.
  if (await followsInForce(adapter, reading, judgement)) {
    await recheckReleasesInWorkflowScopes();
  }
}

/**
 * Bring review state into line with `judgement`, the one the refresh at `reading` published. A newer
 * judgement that comes into force meanwhile is followed here too, once this follow has stopped: the
 * newer refresh's own follow may have read the rows before this one's last commit. One that could
 * not read a Builder registry is not followed (`workflowFollowHeldBack`). Answers whether this
 * refresh is to have the scheduled releases checked again.
 */
async function followsInForce(
  adapter: DrizzleAdapter,
  reading: ReturnType<typeof startReading>,
  judgement: WorkflowJudgement
): Promise<boolean> {
  const [registry, { followRegisteredWorkflows }] = await Promise.all([
    import("../../workflows/registry"),
    import("../../workflows/follow-registered"),
  ]);
  let place = reading;
  let followed = judgement.registered;
  while (
    !(await followRegisteredWorkflows(
      adapter,
      followed.values(),
      () => !place.isNewest()
    ))
  ) {
    const inForce = registry.currentWorkflowJudgement();
    if (registry.workflowFollowHeldBack(inForce)) return false;
    place = publishedLast();
    followed = inForce.registered;
  }
  return place !== reading || reading.takesReleaseCheck();
}

/**
 * After a Builder save of an entity that names a workflow, before the save or after it
 * (`saveTouchesWorkflow`), refresh the workflows with the services the save ran with. Nothing
 * where the services are not registered. A rename asks the same, with the slug it moved from. The
 * refreshes of one process take turns (`refreshInTurn`), one held for an enclosing transaction's
 * commit among them, which runs with the schema lock already given back: each reads the rows once
 * its turn comes, and one that read them before the refresh published last did publishes nothing. So
 * of the refreshes of this process, the judgement published last is of the newest rows.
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
    const adapter = container.get<DrizzleAdapter>("adapter");
    await refreshInTurn(
      adapter,
      async () => {
        if (!(await saveTouchesWorkflow(body, entity))) return;
        await refreshBuilderWorkflows(adapter, entity, { warn });
      },
      warn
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
 * it is localized. As stored before the write, or as the write sends them, a key left `undefined`
 * where it sends none.
 */
export interface WorkflowRowSettings {
  workflow?: unknown;
  status?: unknown;
  versions?: unknown;
  fields?: unknown;
  localized?: unknown;
}

/**
 * Reads the settings the row stores now, or null where there is no such row, as the registry's own
 * service reads it. Given the transaction the row is written in, it reads the latest committed row
 * and holds it until that transaction ends.
 */
export type ReadStoredSettings = (
  tx?: TransactionContext
) => Promise<WorkflowRowSettings | null>;

/**
 * Write a collection's or Single's registry row with `write`. Where the write changes what its
 * workflow's judgement reads (`rowWriteOutcome`), it holds the schema lock, so it serializes with
 * saves and an older refresh never publishes over a newer save's. While a migration or another
 * schema change holds that lock the write is refused at once with nothing written
 * (`SERVICE_UNAVAILABLE`), for the caller to send again once that ends. Under the lock, with the
 * row read again:
 * - it is refused before anything is written where it would take another entity's workflow
 *   (`assertRowWriteTakesNoWorkflow`);
 * - where it bears on the entity's own workflow, it takes effect in this process as a rename does
 *   (`renameEntity`): once it commits the workflows are judged again with the rows as it left them
 *   (`refreshAfterBuilderSave`, which logs a refresh that fails rather than fail the write that
 *   landed), held until an enclosing transaction commits where the write is nested in one, and
 *   dropped if that rolls back.
 *
 * The rows of the exported collections service (`updateCollectionMetadata`) and the Single registry
 * (`updateSingle`) are written so. `sent` is the update as the caller sent it, the object itself.
 *
 * A write that sends what the row holds takes no schema lock and leaves the judgement in force as
 * it stands: the row, read again under its own lock in the write's transaction, still holds what
 * the caller read (`writeWhereUnchanged`), or the write goes the way of one that changes it.
 *
 * A write that sends none of these settings runs as it is. So does one Nextly's own start or
 * upgrade makes (`isJudgedByRun`), and one made inside a Schema Builder change
 * (`inSchemaBuilderChange`): every Builder save and schema route writes its row inside one, judges
 * it before it writes, and judges the workflows again once its whole save is made
 * (`workflowsFollowSave`), so it is judged once. A rename is judged and followed inside
 * `renameEntity`.
 */
export async function workflowsFollowRowWrite<T>(
  adapter: DrizzleAdapter,
  logger: Logger,
  row: {
    kind: "collection" | "single";
    slug: string;
    stored: WorkflowRowSettings;
    sent: WorkflowRowSettings;
    readStored: ReadStoredSettings;
  },
  write: () => Promise<T>
): Promise<T> {
  if (isJudgedByRun(row.sent) || !sendsWorkflowSettings(row.sent)) {
    return write();
  }
  // Loaded with the writer scope it asks, as the schema lock loads it.
  const { inSchemaBuilderChange } = await import(
    "../../schema/migrate-create/writer-hold"
  );
  if (inSchemaBuilderChange()) return write();
  const asRead = await rowWriteOutcome(row);
  if (!asRead.bearsOnOwn && !asRead.mayTake) {
    const written = await writeWhereUnchanged(adapter, row, write);
    if (written !== CHANGED_SINCE_READ) return written;
  }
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
      // The row may have changed since the caller read it: no other write of these settings can
      // change it now.
      const asHeld = await rowWriteOutcome({
        ...row,
        stored: (await row.readStored()) ?? row.stored,
      });
      const bearsOnOwn = asRead.bearsOnOwn || asHeld.bearsOnOwn;
      if (asRead.mayTake || asHeld.mayTake) {
        await assertRowWriteTakesNoWorkflow(adapter, {
          ...entity,
          sent: row.sent,
        });
      }
      const written = await write();
      // Judged from the committed rows: run now where the write's transaction was its own, held
      // until the enclosing one commits where it was nested. The workflow sent is the save's body,
      // so the refresh runs for a removal as for a workflow named, and for a write of the other
      // settings alone, of an entity the judgement records a fallback for, as for any save of it.
      if (bearsOnOwn) {
        await adapter.afterCommit(() =>
          refreshAfterBuilderSave({ workflow: row.sent.workflow }, entity)
        );
      }
      return written;
    }
  );
}

/** Whether an update sends any setting a workflow's judgement reads. */
function sendsWorkflowSettings(sent: WorkflowRowSettings): boolean {
  return [
    sent.workflow,
    sent.status,
    sent.versions,
    sent.fields,
    sent.localized,
  ].some(value => value !== undefined);
}

/** What `writeWhereUnchanged` answers where the row holds other settings than the caller read. */
const CHANGED_SINCE_READ = Symbol("changed since read");

/**
 * Make a write that, by the row as the caller read it, changes nothing a workflow's judgement
 * reads, where that is still so: the row is read again under its own lock, in the transaction the
 * write is made in, so no other write comes between the two. Where the row has changed and the
 * write would change it back, nothing is written.
 */
async function writeWhereUnchanged<T>(
  adapter: DrizzleAdapter,
  row: {
    kind: "collection" | "single";
    slug: string;
    stored: WorkflowRowSettings;
    sent: WorkflowRowSettings;
    readStored: ReadStoredSettings;
  },
  write: () => Promise<T>
): Promise<T | typeof CHANGED_SINCE_READ> {
  // Loaded when an update is made, as the services load this module.
  const { writeRegistryRows } = await import("../../schema/schema-version");
  return writeRegistryRows(
    adapter,
    async tx => {
      const stored = await row.readStored(tx);
      if (stored !== null) {
        const now = await rowWriteOutcome({ ...row, stored });
        if (now.bearsOnOwn || now.mayTake) return CHANGED_SINCE_READ;
      }
      return write();
    },
    { wrote: written => written !== CHANGED_SINCE_READ }
  );
}

/**
 * Refuse a write of a Builder collection's or Single's registry row that would take another
 * entity's workflow, with the refusal a Schema Builder save gets (`assertNoWorkflowTaken`): the
 * entity as the write leaves it, what it sends over its row, judged beside the configuration in
 * force and every other Builder entity. Asked under the schema lock, before anything is written,
 * and every row is read here, the entity's own among them. A rename (`renamedTo`) is judged under
 * the new slug, the entity under its earlier one left out.
 *
 * A rename is refused too where the entity's own workflow is in use under the earlier slug and
 * cannot be under the new one. Any other write of a workflow the entity cannot use is written, and
 * the entity falls back, as at a start.
 *
 * Nothing is judged for a row the code owns, for one Nextly's own start or upgrade writes
 * (`isJudgedByRun`), or where a registry cannot be read (`storedWorkflowSides`).
 */
export async function assertRowWriteTakesNoWorkflow(
  adapter: DrizzleAdapter,
  row: {
    kind: "collection" | "single";
    slug: string;
    renamedTo?: string;
    sent: WorkflowRowSettings;
  }
): Promise<void> {
  if (isJudgedByRun(row.sent)) return;
  const stored = await storedWorkflowSides(adapter, { strict: false });
  if (stored === null) return;
  const { rows, ...context } = stored;
  const list = row.kind === "collection" ? "collections" : "singles";
  const own = rows[list].find(each => each.slug === row.slug);
  // The Builder's own rows only, as a judgement tells them (`workflowSidesOf`).
  const isBuilders = context.builder[list].some(each => each.slug === row.slug);
  if (own === undefined || !isBuilders) return;
  const { assertNoWorkflowTaken } = await import("../../workflows/registry");
  await assertNoWorkflowTaken(
    await targetAfterWrite(own, row.sent, row.renamedTo ?? row.slug),
    row.kind,
    context,
    row.renamedTo === undefined ? {} : { renamedFrom: row.slug }
  );
}

/** The entity `stored` holds, under `slug`, as the registry judges it once `sent` is written. */
async function targetAfterWrite(
  stored: LoadedBuilderEntity,
  sent: WorkflowRowSettings,
  slug: string
): Promise<BuilderWorkflowTarget> {
  const [{ builderWorkflowTarget }, { storedVersions }] = await Promise.all([
    import("../../workflows/registry"),
    import("../../../di/load-dynamic-tables"),
  ]);
  return builderWorkflowTarget({
    slug,
    status: sent.status === undefined ? stored.status : sent.status === true,
    versions:
      sent.versions === undefined
        ? stored.versions
        : storedVersions(sent.versions),
    localized:
      sent.localized === undefined ? stored.localized : sent.localized === true,
    fields: Array.isArray(sent.fields) ? sent.fields : stored.fields,
    workflow: workflowAfter(stored, sent),
  });
}

/** The workflow a row names once a write lands: the one it sends, else the stored one. */
function workflowAfter(
  stored: WorkflowRowSettings,
  sent: WorkflowRowSettings
): string | null {
  return workflowNamed(
    sent.workflow === undefined ? stored.workflow : sent.workflow
  );
}

/**
 * What a row write that keeps the entity's slug does to the workflows, by the row as the caller
 * read it. A write that changes the workflow the row names, whether the entity keeps drafts
 * (`keepsDrafts`, read as a judgement reads the row), or what the `fields` rule reads of its fields
 * and localized flag:
 * - bears on the entity's own workflow (`bearsOnOwn`) where it changes the workflow named, or where
 *   the judgement in force records a fallback for the entity, whose rule read those settings;
 * - may take another entity's (`mayTake`) where the row names a workflow once it lands, whose
 *   permissions it can come to seed.
 *
 * A write that sends none of these settings, or sends what the row holds, does neither.
 */
async function rowWriteOutcome(row: {
  kind: "collection" | "single";
  slug: string;
  stored: WorkflowRowSettings;
  sent: WorkflowRowSettings;
}): Promise<{ bearsOnOwn: boolean; mayTake: boolean }> {
  const { stored, sent } = row;
  const after = workflowAfter(stored, sent);
  const mayTake = after !== null;
  if (after !== workflowNamed(stored.workflow)) {
    return { bearsOnOwn: true, mayTake };
  }
  const changesSettings =
    (await changesDraftsKept(row.slug, stored, sent)) ||
    (await changesFieldsOrLocalized(stored, sent));
  if (!changesSettings) return { bearsOnOwn: false, mayTake: false };
  const registry = await import("../../workflows/registry");
  return {
    bearsOnOwn: registry.workflowFallbackOf(row.kind, row.slug) !== null,
    mayTake,
  };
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
 * Whether the write changes what the `fields` rule reads of the entity: its reading
 * (`draftSplitFieldsReading`, of its fields and its localized flag) as the row stores it, against
 * the row as the write leaves it. The same reading a judgement records, so a write that leaves
 * it as it is (an unrelated field added, the fields resent) judges nothing again.
 */
async function changesFieldsOrLocalized(
  stored: WorkflowRowSettings,
  sent: WorkflowRowSettings
): Promise<boolean> {
  if (sent.fields === undefined && sent.localized === undefined) return false;
  const { draftSplitFieldsReading, sameDraftSplitFieldsReading } = await import(
    "../../versions/draft-split-eligibility"
  );
  const listOf = (fields: unknown) => (Array.isArray(fields) ? fields : []);
  const before = draftSplitFieldsReading(
    listOf(stored.fields),
    stored.localized === true
  );
  const after = draftSplitFieldsReading(
    listOf(sent.fields === undefined ? stored.fields : sent.fields),
    (sent.localized === undefined ? stored.localized : sent.localized) === true
  );
  return !sameDraftSplitFieldsReading(before, after);
}

/**
 * Seed the permissions of each of `entities`, its workflow's step permissions among them, where
 * seeding runs, and give the new ones to the super-admin role, as every road that makes an entity's
 * does. One that could not be made is in the log (`PermissionSeedService`); an entity whose
 * seeding fails is warned of, and stops neither the others' nor what the refresh does next.
 */
async function seedPermissionsOf(
  container: { has(name: string): boolean; get<T>(name: string): T },
  entities: ReadonlyArray<{ kind: "collection" | "single"; slug: string }>,
  logger: { warn: (message: string) => void }
): Promise<void> {
  if (!container.has("permissionSeedService")) return;
  const seeder = container.get<PermissionSeedService>("permissionSeedService");
  for (const { kind, slug } of entities) {
    try {
      const { newPermissionIds } = await (kind === "collection"
        ? seeder.seedCollectionPermissions(slug)
        : seeder.seedSinglePermissions(slug));
      await seeder.assignNewPermissionsToSuperAdmin(newPermissionIds);
    } catch (error) {
      logger.warn(
        `The permissions of \`${slug}\` were not all made, so the steps of its review workflow may ask for one that no role holds: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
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
  const [{ container }, registry] = await Promise.all([
    import("../../../di/container"),
    import("../../workflows/registry"),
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
  const sides = await storedWorkflowSides(
    container.has("adapter")
      ? container.get<DrizzleAdapter>("adapter")
      : undefined,
    { strict: names }
  );
  if (sides === null) return;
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
      source: sides.source,
    }
  );
}

/**
 * What one Builder entity's change is judged beside, as the registry holds it now: the
 * configuration in force and the Builder's collections and Singles (`workflowSidesOf`), where field
 * groups are read from, and the rows themselves. Null where a registry could not be read, which
 * leaves the change unjudged; `strict` throws there instead. No row without an adapter.
 */
async function storedWorkflowSides(
  adapter: DrizzleAdapter | undefined,
  options: { strict: boolean }
) {
  const [{ container }, { loadBuilderEntities, workflowSidesOf }] =
    await Promise.all([
      import("../../../di/container"),
      import("../../../di/load-dynamic-tables"),
    ]);
  const config = container.has("config")
    ? container.get<
        WorkflowChangeContext["config"] & {
          fieldGroups?: readonly ConfiguredComponent[];
        }
      >("config")
    : {};
  const rows: LoadedBuilderEntities =
    adapter === undefined
      ? { collections: [], singles: [], components: [] }
      : await loadBuilderEntities(adapter, undefined, options);
  if ((rows.unreadRegistries?.length ?? 0) > 0) return null;
  return {
    ...workflowSidesOf(config, rows),
    source: { components: config.fieldGroups ?? [] },
    rows,
  };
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

/** The workflow a stored or sent workflow setting names, or null where it names none. */
function workflowNamed(workflow: unknown): string | null {
  return typeof workflow === "string" && workflow !== "" ? workflow : null;
}

/** Whether a stored or sent workflow setting names one. */
function namesWorkflow(workflow: unknown): boolean {
  return workflowNamed(workflow) !== null;
}

/** The workflow a request body sends, a slug or null to remove it; undefined where it sends none. */
function sentWorkflow(body: unknown): unknown {
  return body !== null && typeof body === "object"
    ? (body as Record<string, unknown>).workflow
    : undefined;
}
