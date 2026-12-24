/**
 * Collection Schema Detail API Route Handlers for Next.js
 *
 * These route handlers can be re-exported in your Next.js application to provide
 * individual collection management endpoints at /api/collections/schema/[slug].
 *
 * Services are auto-initialized on first request using environment variables:
 * - DB_DIALECT: Database dialect ("postgresql" | "mysql" | "sqlite")
 * - DATABASE_URL: Database connection string
 *
 * Locked code-first collections surface as canonical FORBIDDEN: the registry
 * throws `NextlyError.forbidden` with the `collection-locked` reason in
 * `logContext`.
 *
 * @example
 * ```typescript
 * // In your Next.js app: app/api/collections/schema/[slug]/route.ts
 * export { GET, PATCH, DELETE } from 'nextly/api/collections-schema-detail';
 * ```
 *
 * @module api/collections-schema-detail
 */

import type { FieldConfig } from "@nextly/collections";

import { COLLECTION_DEFINITION_PERMISSIONS } from "../auth/collection-definition-policy";
import { getService } from "../di";
import { refuseFieldGroupFieldsChangedInHost } from "../domains/field-groups/field-group-fields-read-only";
import { withSchemaChangeExcluded } from "../domains/schema/services/schema-change-exclusion";
import { calculateSchemaHash } from "../domains/schema/services/schema-hash";
import {
  draftSplitResponseFields,
  schemaDraftSplit,
} from "../domains/versions/draft-split-eligibility";
import { resolveBuilderWebhooks } from "../domains/webhooks/builder-webhooks";
import { schemaReadWorkflow } from "../domains/workflows/stage-presentation";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";
import { getNextlyLogger } from "../observability/logger";
import {
  applyPluginAdminViews,
  type CollectionWithAdmin,
} from "../plugins/admin-views";
import { resolveBuilderRevalidate } from "../revalidation/builder-revalidate";
import { getHandlerConfig } from "../route-handler/handler-config";
import { claimedWrite } from "../route-handler/request/session-write-checks";
import type { CollectionRegistryService } from "../services/collections/collection-registry-service";
import type { FieldGroupRegistryService } from "../services/field-groups/field-group-registry-service";
import { requireBuilderEnabled } from "../shared/builder-access";
import { simplePluralize } from "../shared/lib/pluralization";

import {
  assertBuilderFieldNames,
  assertValidFieldsPayload,
} from "./fields-payload";
import { respondDoc, respondMutation } from "./response-shapes";
import {
  requireRouteAllPermissions,
  requireRouteCollectionAccess,
} from "./route-auth";
import { withErrorHandler } from "./with-error-handler";

/**
 * Context object for dynamic route handlers.
 * Next.js passes route params as a Promise.
 */
interface RouteContext {
  params: Promise<{ slug: string }>;
}

async function getCollectionRegistry(): Promise<CollectionRegistryService> {
  await getCachedNextly();
  return getService("collectionRegistryService");
}

async function getComponentRegistry(): Promise<FieldGroupRegistryService> {
  await getCachedNextly();
  return getService("fieldGroupRegistryService");
}

/**
 * GET handler for retrieving a single collection by slug.
 *
 * Requires a verified session or API key with read access to the
 * collection, matching the dispatcher's `getCollection` authorization. The
 * registry throws `NOT_FOUND` if no collection matches the slug.
 */
export const GET = withErrorHandler(
  async (request: Request, context: RouteContext) => {
    const { slug } = await context.params;
    await requireRouteCollectionAccess(request, "read", slug);

    const registry = await getCollectionRegistry();
    const collection = await registry.getCollection(slug);

    // Enrich component fields with inline schemas for Admin UI so form
    // rendering doesn't need extra API calls per component. If the component
    // registry is unavailable we fall back to the raw fields rather than
    // failing the whole request.
    let enrichedFields: Record<string, unknown>[] =
      collection.fields as unknown as Record<string, unknown>[];
    try {
      const componentRegistry = await getComponentRegistry();
      enrichedFields = await componentRegistry.enrichFieldsWithComponentSchemas(
        collection.fields as unknown as Record<string, unknown>[]
      );
    } catch (enrichError) {
      // Best-effort enrichment: surface the failure through the unified
      // observability seam (the boundary won't see it because we swallow
      // it on purpose to keep the GET responsive with raw fields).
      getNextlyLogger().warn({
        kind: "collection-schema-enrichment-failed",
        slug,
        err: String(enrichError),
      });
    }

    // Fold plugin-contributed view overrides (contributes.admin.views, D23)
    // onto this collection's admin.components so the existing client resolution
    // (Edit/List + before/after injection) renders them. Collection/Builder
    // slots win; plugin views fill empties only.
    const config = getHandlerConfig();
    const [collectionWithViews] = applyPluginAdminViews(
      [collection as unknown as CollectionWithAdmin],
      config?.plugins ?? []
    );

    // Derived flag: whether the draft/published working-draft split will actually
    // run for this collection. The admin editor reads it to decide whether a
    // "Save" stores a working draft or writes the live row, so it is derived from
    // the SAME shared predicate the mutation service gates on — a mismatch would
    // make the editor present a status-less save as a pending draft while the
    // server writes it live. Resolution runs over the ORIGINAL fields (not the
    // enriched ones, which drop the component localized/resolved markers).
    //
    // A resolution failure is propagated, not defaulted to false: for a
    // drafts-configured collection false is the destructive answer — the admin
    // would send an explicit published save that overwrites the live row instead
    // of storing a working draft — so this independently exported GET fails
    // closed and is retryable, matching the dispatcher path and the fail-closed
    // resolveComponentSchemas it calls into.
    const draftSplit = await schemaDraftSplit({
      status: (collection as { status?: boolean }).status,
      versions: collection.versions,
      fields: collection.fields,
      slug: (collection as { slug?: string }).slug,
      // The stored record is authoritative: no `localized` there means the
      // collection is untranslated, so the rule is asked with an explicit
      // answer rather than the absent one kept for older plugin callers.
      localized: (collection as { localized?: boolean }).localized === true,
    });

    return respondDoc({
      ...(collectionWithViews as unknown as typeof collection),
      fields: enrichedFields,
      ...draftSplitResponseFields(draftSplit),
      // The workflow that holds its publishing, and the one its definition file names that this
      // start could not use, as every schema read says them (`schemaReadWorkflow`).
      ...(await schemaReadWorkflow(
        "collection",
        (collection as { slug?: string }).slug ?? ""
      )),
    } as unknown as typeof collection);
  }
);

/**
 * PATCH handler for updating a collection.
 *
 * Requires create, update and delete on settings (or super-admin). The registry throws
 * `NextlyError.forbidden` with `reason: "collection-locked"` if the
 * collection is locked (code-first collections cannot be modified via API).
 */
const handlePatch = withErrorHandler(
  async (request: Request, context: RouteContext) => {
    // Schema DDL: refuse when the builder is disabled for this environment.
    requireBuilderEnabled("update-collection");

    // Initialize services first so the permission cache / DB is ready
    const registry = await getCollectionRegistry();

    // A definition change asks create, update and delete on settings.
    await requireRouteAllPermissions(
      request,
      COLLECTION_DEFINITION_PERMISSIONS
    );

    const { slug } = await context.params;

    // Body parse failure is a client error; surface as a single-issue
    // validation rather than letting the SyntaxError become a 500.
    let body: Record<string, unknown>;
    try {
      body = await request.json();
    } catch {
      throw NextlyError.validation({
        errors: [
          {
            path: "",
            code: "invalid_json",
            message: "Request body is not valid JSON.",
          },
        ],
      });
    }

    const updateData: Record<string, unknown> = {};

    if (body.labels !== undefined) {
      const labels = body.labels as {
        singular?: string;
        plural?: string;
      };

      if (labels.singular !== undefined) {
        const singular = labels.singular.trim();
        updateData.labels = {
          singular,
          plural: labels.plural?.trim() || simplePluralize(singular),
        };
      } else {
        updateData.labels = labels;
      }
    }

    if (body.description !== undefined) {
      updateData.description = body.description;
    }

    if (body.fields !== undefined) {
      // Same rules as ui-schema.json has (see api/fields-payload).
      // The names are judged under the lock below, against the row as stored then.
      assertValidFieldsPayload(body.fields, {
        kind: "collection",
        stored: "under-lock",
      });
      updateData.fields = body.fields;
      // The registry re-validates the field config; cast through `unknown`
      // to avoid `any` while keeping the existing trust boundary.
      updateData.schemaHash = calculateSchemaHash(
        body.fields as unknown as FieldConfig[]
      );
    }

    if (body.timestamps !== undefined) {
      updateData.timestamps = body.timestamps;
    }

    // Draft/Published toggle: forward the boolean so the registry layer
    // can flip the status column without disturbing other admin fields.
    if (body.status !== undefined) {
      updateData.status = body.status === true;
    }

    // i18n toggle: forward the localization flag. The registry stores it and the
    // companion `_locales` table is provisioned/removed on the next migrate
    // (migration-gated, via the schema-change preview).
    if (body.localized !== undefined) {
      updateData.localized = body.localized === true;
    }

    // Version history: the switch and its retention are stored as the Builder's own update stores
    // them, over the stored setting, once that is read under the lock below
    // (`settleSchemaRouteSave`, which refuses a retention sent without the switch).

    // Cache-revalidation toggle, normalized to the resolved config the write
    // path reads; on writes null (standard tags), off writes the disable config.
    if (body.revalidate !== undefined) {
      updateData.revalidate = resolveBuilderRevalidate(
        body.revalidate === true
      );
    }

    // Webhook recording toggle, normalized to the resolved policy boot reads;
    // on writes null (record), off writes the stored opt-out.
    if (body.webhooks !== undefined) {
      updateData.webhooks = resolveBuilderWebhooks(body.webhooks === true);
    }

    // Admin fields: support both nested admin object and flat top-level
    // fields. The registry's updateCollection expects data.admin as a merged
    // object, so when any admin override is present we fetch the existing
    // collection and merge.
    const ADMIN_KEYS = [
      "icon",
      "group",
      "order",
      "sidebarGroup",
      "hidden",
      "useAsTitle",
      "defaultColumns",
    ] as const;

    const adminOverrides: Record<string, unknown> = {};
    if (body.admin !== undefined) {
      const admin = body.admin as Record<string, unknown>;
      for (const key of ADMIN_KEYS) {
        if (admin[key] !== undefined) {
          adminOverrides[key] = admin[key];
        }
      }
    }
    // Flat top-level fields take precedence over nested admin fields
    for (const key of ADMIN_KEYS) {
      if (body[key] !== undefined) {
        adminOverrides[key] = body[key];
      }
    }

    if (body.hooks !== undefined) {
      updateData.hooks = body.hooks;
    }

    // The read of the stored admin settings and the row write hold the schema lock together,
    // refused at once while a migration holds it: the row describes storage a migration could be
    // moving. Everything above reads the request alone and is decided before the lock is taken.
    const updated = await withSchemaChangeExcluded(
      {
        adapter: getService("adapter"),
        logger: getService("logger"),
        label: `update collection "${slug}"`,
        // This route writes the registry row alone; any table change comes from the next migrate.
        // It issues no DDL, so it must not create the lock table on a role without DDL rights.
        issuesDdl: false,
      },
      async () => {
        const hasOverrides = Object.keys(adminOverrides).length > 0;
        // Read for every save: the history it stores and its workflow's judgement start from it.
        const existing = await registry.getCollection(slug);
        // The history this save stores and the judgement of the workflow it names, before the
        // write, as the Builder's own update has them.
        await (
          await import(
            "../domains/dynamic-collections/services/builder-workflow-refresh"
          )
        ).settleSchemaRouteSave("collection", slug, body, existing, updateData);
        if (body.fields !== undefined) {
          // A field name the collection already holds keeps working whatever its case; one this
          // save creates is the Builder's own.
          assertBuilderFieldNames(body.fields, existing.fields ?? []);
          // A field group's fields are changed only in its own editor: compared with each field
          // group as stored while the lock is held.
          await refuseFieldGroupFieldsChangedInHost(
            body.fields,
            getService("fieldGroupRegistryService"),
            () => existing.fields
          );
        }
        if (hasOverrides) {
          updateData.admin = {
            ...(existing.admin || {}),
            ...adminOverrides,
          };
        }

        // Update collection (source: "ui" to enforce locking rules)
        const written = await registry.updateCollection(slug, updateData, {
          source: "ui",
        });
        // The workflow it names takes effect in this process, as after the Builder's own save, in
        // the same critical section as the write, so refreshes serialize with saves. The route
        // takes no workflow, so none is passed as sent.
        await (
          await import(
            "../domains/dynamic-collections/services/builder-workflow-refresh"
          )
        ).refreshAfterBuilderSave(
          {},
          {
            kind: "collection",
            slug,
            workflow: (written as { workflow?: unknown } | null)?.workflow,
          }
        );
        return written;
      }
    );

    // Update endpoint: canonical mutation envelope so consumers receive a
    // server-authored toast message alongside the refreshed collection.
    return respondMutation("Collection updated.", updated);
  }
);

/** `handlePatch`, asked the session-write checks first (`claimedWrite`). */
export const PATCH = claimedWrite(handlePatch);

/**
 * DELETE handler for removing a collection.
 *
 * Requires create, update and delete on settings (or super-admin). The registry throws
 * `NextlyError.forbidden` with `reason: "collection-locked-delete"` if the
 * collection is locked (code-first collections cannot be deleted via API), and
 * a conflict naming what depends on it while anything does.
 */
const handleDelete = withErrorHandler(
  async (request: Request, context: RouteContext) => {
    // Schema DDL: refuse when the builder is disabled for this environment.
    requireBuilderEnabled("delete-collection");

    // Initialize services first so the permission cache / DB is ready
    const registry = await getCollectionRegistry();

    // A definition change asks create, update and delete on settings.
    await requireRouteAllPermissions(
      request,
      COLLECTION_DEFINITION_PERMISSIONS
    );

    const { slug } = await context.params;

    // The dependents check and the row removal hold the schema lock together, refused at once
    // while a migration holds it: the check reads storage a migration could be moving, and the
    // removal acts on what it found.
    await withSchemaChangeExcluded(
      {
        adapter: getService("adapter"),
        logger: getService("logger"),
        label: `delete collection "${slug}"`,
        // This route removes rows alone; the table drop comes from the next migrate. It issues no
        // DDL, so it must not create the lock table on a role without DDL rights.
        issuesDdl: false,
      },
      async () => {
        // The registry row's removal is followed by a drop of the collection's
        // table, so it is refused while anything still depends on the collection.
        await registry.assertNothingDependsOn([slug]);
        await registry.deleteCollection(slug);
      }
    );

    return new Response(null, { status: 204 });
  }
);

/** `handleDelete`, asked the session-write checks first (`claimedWrite`). */
export const DELETE = claimedWrite(handleDelete);
