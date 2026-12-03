/**
 * The routes the Forms admin reads visitors' files through:
 *
 * - `GET /submissions/:id/files`: the private files a submission holds, by
 *   id, each with its name, type and size, and where the person may open it
 *   (Nextly's checked download) or `null` where they may not. Asks reading
 *   submissions, and reads the submission as the person, so one they may not
 *   read has no files to them. A media item from before visitors' files were
 *   private is not listed: the admin reads it from the media library, as
 *   before.
 * - `GET /uploads-status`: whether this site can keep visitors' files, so
 *   the admin can say when it cannot and how to fix it. Asks reading forms
 *   or submissions.
 *
 * Opening a file is never this plugin's: the link is Nextly's download,
 * which judges the person again by the files collection's read rule and
 * records each download. Adding a copy to the media library is the admin's
 * own two requests as the person: that download, then a media upload, which
 * asks their media permission.
 *
 * @module routes/submission-files
 */
import {
  type PaginationMeta,
  type PluginRoute,
  type PluginRouteContext,
  NextlyError,
  respondDoc,
  respondList,
} from "@nextlyhq/plugin-sdk";

import { FORM_UPLOADS_SLUG } from "../collections/uploads";
import { formFilesSlug, uploadsStatus } from "../handlers/visitor-file-store";
import type { ResolvedFormBuilderConfig } from "../types";

import { toPageMeta } from "./public-forms";

/** The most files one submission can hold: every field, several files each. */
const MOST_FILES = 500;

/** A private file a submission holds, as the admin shows it. */
interface SubmissionFile {
  /** The file's id, as the submission's answer names it. */
  id: string;
  /** The file field it was sent for. */
  field: string;
  filename: string;
  mimeType: string;
  size: number;
  /** Nextly's checked download of it, or `null` when the person may not. */
  download: string | null;
  /** Whether the person may add a copy to the media library. */
  canCopyToMedia: boolean;
}

/** A list that is whole: one page holding every item. */
function wholeList(total: number): PaginationMeta {
  return toPageMeta({ total, limit: Math.max(total, 1), offset: 0 });
}

/** The collection `declared` as this site installed it. */
function installed(ctx: PluginRouteContext, declared: string): string {
  return ctx.self.collections[declared] ?? declared;
}

/** The file ids recorded for the submission `id` and not released. */
async function heldFileIds(
  ctx: PluginRouteContext,
  submissionId: string
): Promise<Map<string, string>> {
  const { data } = await ctx.services.ownCollections.listEntries(
    installed(ctx, FORM_UPLOADS_SLUG),
    {
      where: {
        submission: { equals: submissionId },
        file: { exists: true },
        releasedAt: { exists: false },
      },
      pagination: { limit: MOST_FILES },
      depth: 0,
    }
  );
  const held = new Map<string, string>();
  for (const row of data as Array<{ file?: unknown; field?: unknown }>) {
    if (typeof row.file === "string" && row.file !== "") {
      held.set(row.file, typeof row.field === "string" ? row.field : "");
    }
  }
  return held;
}

/** `GET /submissions/:id/files`. */
async function listSubmissionFiles(
  ctx: PluginRouteContext,
  config: ResolvedFormBuilderConfig
): Promise<Response> {
  // Read as the person: one they may not read is refused, as not found.
  const submission = (await ctx.services.collections.findEntryById(
    installed(ctx, config.formSubmissionOverrides.slug),
    ctx.params.id ?? "",
    { as: "user", user: ctx.user ?? undefined }
  )) as unknown as { id: unknown };
  const held = await heldFileIds(ctx, String(submission.id));
  if (held.size === 0) return respondList([], wholeList(0));

  const filesSlug = formFilesSlug(ctx);
  const [mayOpen, mayCopy, files] = await Promise.all([
    ctx.caller?.can("read", filesSlug) ?? false,
    ctx.caller?.can("create", "media") ?? false,
    ctx.services.ownCollections.listEntries(filesSlug, {
      where: { id: { in: [...held.keys()] } },
      pagination: { limit: held.size },
      depth: 0,
    }),
  ]);
  const items: SubmissionFile[] = (
    files.data as Array<Record<string, unknown>>
  ).map(file => {
    const id = String(file.id);
    return {
      id,
      field: held.get(id) ?? "",
      filename: typeof file.filename === "string" ? file.filename : "",
      mimeType: typeof file.mimeType === "string" ? file.mimeType : "",
      size: typeof file.size === "number" ? file.size : Number(file.size),
      download: mayOpen
        ? `/admin/api/files/${encodeURIComponent(filesSlug)}/${encodeURIComponent(id)}/download`
        : null,
      canCopyToMedia: mayOpen && mayCopy,
    };
  });
  return respondList(items, wholeList(items.length));
}

/** `GET /uploads-status`, for a person who may read forms or submissions. */
async function readUploadsStatus(
  ctx: PluginRouteContext,
  config: ResolvedFormBuilderConfig
): Promise<Response> {
  const caller = ctx.caller;
  const may =
    caller !== null &&
    ((await caller.can("read", installed(ctx, config.formOverrides.slug))) ||
      (await caller.can(
        "read",
        installed(ctx, config.formSubmissionOverrides.slug)
      )));
  if (!may) {
    throw NextlyError.forbidden({
      logContext: { reason: "form-uploads-status" },
    });
  }
  return respondDoc(uploadsStatus(ctx));
}

/** The visitors' files routes, under the plugin's admin mount. */
export function submissionFilesRoutes(
  config: ResolvedFormBuilderConfig
): PluginRoute[] {
  return [
    {
      method: "GET",
      path: "/submissions/:id/files",
      requiredPermission: ({ collection }) =>
        collection(config.formSubmissionOverrides.slug, "read"),
      handler: (_req, ctx) => listSubmissionFiles(ctx, config),
    },
    {
      method: "GET",
      path: "/uploads-status",
      checksAccess: true,
      handler: (_req, ctx) => readUploadsStatus(ctx, config),
    },
  ];
}
