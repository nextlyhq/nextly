/**
 * Whether this site can keep visitors' files, and what it is told when it
 * cannot.
 *
 * Visitors' files are private files (`form-files`). With no storage plugin
 * taking that collection they go to this server's own disk, which suits a
 * server with a lasting disk and nothing else: on a serverless host the disk
 * is read-only (Vercel) or gone after the request (the rest), so a file
 * stored there is refused or silently lost. A storage plugin that cannot
 * keep files private (an S3 store with a public URL) is refused by Nextly
 * itself.
 *
 * Either way uploads are refused, closed: never a file put in the public
 * media library instead, and never one kept where it will be lost. The site
 * still starts, and says at start, in the log, how to fix it; the upload is
 * refused with `503` and the reason logged; and the Forms admin shows the
 * same in plain words (`uploadsStatus`). A store that fails while this
 * server is running (a full disk, a bucket refusing writes) is remembered
 * for the admin too, until a file is stored again.
 *
 * @module handlers/visitor-file-store
 */
import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";

import { FORM_FILES_SLUG } from "../collections/files";

/** Where the fix is written up. */
const PRIVATE_STORAGE_DOCS =
  "https://nextlyhq.com/docs/plugins/form-builder#where-visitors-files-are-kept";

/**
 * The environment each serverless host sets in its functions, by host. Read
 * from the environment, as nothing else says where this server runs.
 */
const SERVERLESS_HOSTS: ReadonlyArray<readonly [string, string]> = [
  ["VERCEL", "Vercel"],
  ["NETLIFY", "Netlify"],
  ["AWS_LAMBDA_FUNCTION_NAME", "AWS Lambda"],
  ["K_SERVICE", "Google Cloud Run"],
];

/** The serverless host this server runs on, by name, or `undefined`. */
export function serverlessHost(
  env: Readonly<Record<string, string | undefined>> = process.env
): string | undefined {
  return SERVERLESS_HOSTS.find(([key]) => Boolean(env[key]))?.[1];
}

/** Why visitors' files cannot be kept here. */
export type FileStoreProblem =
  | { readonly kind: "ephemeral-disk"; readonly host: string }
  | { readonly kind: "not-private" }
  | { readonly kind: "store-failed" };

/** What the store check needs of the plugin's context. */
export type FileStoreContext = Pick<PluginContext, "self" | "files">;

/** The visitors' files collection, under this site's name. */
export function formFilesSlug(ctx: Pick<PluginContext, "self">): string {
  return ctx.self.collections[FORM_FILES_SLUG] ?? FORM_FILES_SLUG;
}

/**
 * Why this site cannot keep visitors' files as configured, or `undefined`
 * when it can: the files' storage refused by Nextly (one that cannot keep
 * them private), or this server's own disk on a host that does not keep it.
 */
export function fileStoreProblem(
  ctx: FileStoreContext,
  env?: Readonly<Record<string, string | undefined>>
): FileStoreProblem | undefined {
  if (!ctx.files) return { kind: "not-private" };
  let local: boolean;
  try {
    local = ctx.files.storageOf(formFilesSlug(ctx)).local;
  } catch (error) {
    if (NextlyError.isCode(error, "CONFIGURATION_ERROR")) {
      return { kind: "not-private" };
    }
    throw error;
  }
  const host = serverlessHost(env);
  return local && host !== undefined
    ? { kind: "ephemeral-disk", host }
    : undefined;
}

/** The configuration that fixes it, to copy into `nextly.config.ts`. */
const S3_FIX = `storage: [
  s3Storage({
    bucket: process.env.PRIVATE_BUCKET!,
    // No publicUrl: a public URL would serve every file in the bucket.
    collections: { "${FORM_FILES_SLUG}": true },
  }),
]`;

/**
 * The fix on Vercel: a private Blob store, which takes every private
 * collection, this one among them, once it is connected to the project.
 */
const VERCEL_FIX = `storage: [
  // A second Blob store, created with Private access.
  vercelBlobStorage({
    access: "private",
    storeId: process.env.PRIVATE_BLOB_STORE_ID,
  }),
]`;

/** The configuration that fixes `problem` where this server runs. */
function fixConfig(problem: FileStoreProblem): string {
  return problem.kind === "ephemeral-disk" && problem.host === "Vercel"
    ? VERCEL_FIX
    : S3_FIX;
}

/** What the start's log says about `problem`: what is wrong and the fix. */
export function fileStoreWarning(problem: FileStoreProblem): string {
  const what =
    problem.kind === "ephemeral-disk"
      ? `Visitors' files would be kept on this server's own disk, which ${problem.host} does not keep.`
      : "Visitors' files are kept by a storage that cannot keep them private.";
  return [
    `[form-builder] ${what} File uploads on forms are refused until a private storage takes the "${FORM_FILES_SLUG}" collection. In nextly.config.ts, for example:`,
    fixConfig(problem),
    `Details: ${PRIVATE_STORAGE_DOCS}`,
  ].join("\n");
}

/** What a visitor is told when their file cannot be kept. */
const UNAVAILABLE =
  "File uploads are not available on this site right now. Please try again later or contact the site.";

/** The refusal of an upload `problem` stops, its reason in the log only. */
export function fileStoreRefusal(
  problem: FileStoreProblem,
  cause?: unknown
): NextlyError {
  return NextlyError.serviceUnavailable({
    publicMessage: UNAVAILABLE,
    logMessage:
      problem.kind === "store-failed"
        ? "A visitor's file could not be stored."
        : fileStoreWarning(problem),
    ...(cause instanceof Error ? { cause } : {}),
    logContext: { reason: `form-files-${problem.kind}` },
  });
}

/** When storing a visitor's file last failed on this server, if it has. */
let lastFailure: Date | undefined;

/** Remember that storing failed, or, given `ok`, that it worked again. */
export function noteStoreOutcome(ok: boolean, at: Date = new Date()): void {
  lastFailure = ok ? undefined : at;
}

/** Whether visitors' files can be kept, as the Forms admin says it. */
export interface UploadsStatus {
  readonly ok: boolean;
  /** Why not, as the admin words it; absent when `ok`. */
  readonly problem?: FileStoreProblem["kind"];
  /** The serverless host, for an ephemeral disk. */
  readonly host?: string;
  /** When storing last failed, for `store-failed`. */
  readonly failedAt?: string;
  readonly docs: string;
}

/** Whether visitors' files can be kept now, for the Forms admin. */
export function uploadsStatus(ctx: FileStoreContext): UploadsStatus {
  const problem = fileStoreProblem(ctx);
  if (problem !== undefined) {
    return {
      ok: false,
      problem: problem.kind,
      ...(problem.kind === "ephemeral-disk" ? { host: problem.host } : {}),
      docs: PRIVATE_STORAGE_DOCS,
    };
  }
  if (lastFailure !== undefined) {
    return {
      ok: false,
      problem: "store-failed",
      failedAt: lastFailure.toISOString(),
      docs: PRIVATE_STORAGE_DOCS,
    };
  }
  return { ok: true, docs: PRIVATE_STORAGE_DOCS };
}
