/**
 * `POST /api/forms/:slug/upload`: a visitor's file, for one file field of an
 * open form, before the form is submitted.
 *
 * A file answer in a submission names file ids. The route keeps the file as
 * a private file (`form-files`, as the plugin itself), never in the media
 * library, and records the upload (`form-uploads`): which form and field
 * it was made for, and, once a submission names it, that submission. A
 * submission a request writes may then name only uploads recorded here for
 * its own form and field that no other submission claimed
 * (`handlers/upload-claims`), so the files a submission holds are its own,
 * and are deleted with it.
 *
 * Refused unless the form exists and is open now (the reading `GET
 * /api/forms/:slug` and submitting make) and the named field is one of its
 * file fields. The body is read only up to the plugin's
 * `uploads.maxFileSize`, so an oversized request is refused without being
 * held in memory. The file is then judged, stored and recorded as a plain
 * form post's files are (`handlers/visitor-upload`): its type, its size,
 * Nextly's own checks of its contents, and the visitor's upload limit; a
 * file too large is refused in the language `?locale=` names. An
 * upload no submission claims is deleted after a day. Where the site cannot
 * keep private files, it is refused with `503`, and nothing is written.
 *
 * @module routes/form-upload
 */
import {
  NextlyError,
  respondAction,
  type PluginRoute,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import {
  fileFieldsOf,
  holdUploadRate,
  storeVisitorFile,
  uploadsEnabled,
  type FileField,
} from "../handlers/visitor-upload";
import type { ResolvedFormBuilderConfig } from "../types";
import { savedWordsReader } from "../utils/saved-visitor-words";
import { tooLargeMessage } from "../utils/upload-rules";
import { visitorWordsFor, type VisitorWords } from "../utils/visitor-words";

import { formAt, noSuchForm, type PublicForm } from "./public-forms";

/** Room in a request body for the multipart framing and the field's name. */
const MULTIPART_OVERHEAD = 64 * 1024;

/** The multipart body's text part: which field the file is for. */
const UPLOAD_PARTS = z.object({ field: z.string().trim().min(1).max(200) });

/** A refusal of the request's `path` part, as a validation error. */
function refusal(path: string, code: string, message: string, log = {}) {
  return NextlyError.validation({
    errors: [{ path, code, message }],
    logContext: log,
  });
}

function tooLarge(limit: number, words: VisitorWords): NextlyError {
  return refusal("file", "SIZE_EXCEEDED", tooLargeMessage(limit, words));
}

/** The site's default language, or none where it can't be read. */
async function defaultLanguageOf(
  ctx: PluginRouteContext
): Promise<string | undefined> {
  try {
    return await ctx.publicAddresses.defaultLanguage();
  } catch {
    return undefined;
  }
}

/**
 * The visitor's words, in the language `?locale=` names on the upload URL
 * (the page's, which its form's upload address carries), as the submit
 * route reads it: the author's saved words, then the site's, then the
 * plugin's. A URL naming none reads in the site's default language, as a
 * page in it is drawn.
 */
async function visitorWordsOf(
  req: Request,
  ctx: PluginRouteContext,
  config: ResolvedFormBuilderConfig
): Promise<VisitorWords> {
  const locale =
    new URL(req.url).searchParams.get("locale") ||
    (await defaultLanguageOf(ctx));
  return visitorWordsFor(locale, config.words, await savedWordsReader(ctx)());
}

/** The form at `slug` if it takes submissions now, refused as submit is. */
async function openFormAt(
  slug: string,
  ctx: PluginRouteContext,
  config: ResolvedFormBuilderConfig
): Promise<PublicForm & { id: string }> {
  const { doc, availability } = await formAt(slug, ctx, config);
  if (availability.kind === "closed") {
    throw NextlyError.conflict({
      reason: "state",
      message: availability.message,
      logContext: { entity: "form", slug, reason: "closed" },
    });
  }
  if (availability.kind !== "open" || typeof doc?.id !== "string") {
    throw noSuchForm(slug);
  }
  return doc as PublicForm & { id: string };
}

/**
 * The request body, read to `max` bytes and no further: a body past it is
 * refused, and its stream cancelled, before it is held whole.
 */
async function readCapped(
  req: Request,
  max: number,
  words: VisitorWords
): Promise<Buffer> {
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw tooLarge(max - MULTIPART_OVERHEAD, words);
    }
    chunks.push(value);
  }
}

/** The multipart body, refused when it is not one or is larger than `limit`. */
async function readUploadBody(
  req: Request,
  limit: number,
  words: VisitorWords
): Promise<FormData> {
  const max = limit + MULTIPART_OVERHEAD;
  const declared = Number(req.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > max) {
    throw tooLarge(limit, words);
  }
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("multipart/form-data")) {
    throw refusal("file", "INVALID", "Send the file as multipart form data.");
  }
  const bytes = await readCapped(req, max, words);
  try {
    return await new Response(new Uint8Array(bytes), {
      headers: { "content-type": type },
    }).formData();
  } catch {
    throw refusal("file", "INVALID", "The upload could not be read.");
  }
}

/** The form's file field named `name`, or a refusal naming `field`. */
function fileFieldOf(form: PublicForm, name: unknown): FileField {
  const parsed = UPLOAD_PARTS.safeParse({ field: name });
  const found = parsed.success
    ? fileFieldsOf(form.fields).find(field => field.name === parsed.data.field)
    : undefined;
  if (!found) {
    throw refusal(
      "field",
      "INVALID",
      "This form has no file field by that name."
    );
  }
  return found;
}

/** The one file the body carries, or a refusal. */
function theFile(body: FormData): File {
  const parts = body.getAll("file");
  const [file] = parts;
  if (parts.length !== 1 || typeof file === "string" || !file) {
    throw refusal("file", "MISSING_FIELD", "Choose one file to upload.");
  }
  if (file.size === 0) {
    throw refusal("file", "INVALID", "This file is empty.");
  }
  return file;
}

async function acceptUpload(
  req: Request,
  ctx: PluginRouteContext,
  config: ResolvedFormBuilderConfig,
  slug: string
): Promise<Response> {
  const form = await openFormAt(slug, ctx, config);
  if (!uploadsEnabled(config)) {
    throw refusal("field", "INVALID", "This form takes no files.");
  }
  await holdUploadRate(req, form.id, config);
  const words = await visitorWordsOf(req, ctx, config);
  const body = await readUploadBody(req, config.uploads.maxFileSize, words);
  const field = fileFieldOf(form, body.get("field"));
  const file = theFile(body);
  const stored = await storeVisitorFile(ctx, config, {
    formId: form.id,
    field,
    file,
    words,
  });
  if (!stored.ok) throw refusal("file", stored.code, stored.message);
  // What the visitor's form puts in the field's answer is `fileId`; the
  // rest is for showing the visitor what they uploaded. `mediaId` is the
  // same id under the name the answer had when files went to the media
  // library, so a form written then still sends it.
  return respondAction(
    "File uploaded.",
    {
      fileId: stored.fileId,
      mediaId: stored.fileId,
      field: field.name,
      filename: stored.filename,
      mimeType: stored.mimeType,
      size: stored.size,
    },
    { status: 201 }
  );
}

/** The upload route, at the root mount beside the other form endpoints. */
export function formUploadRoute(
  config: ResolvedFormBuilderConfig
): PluginRoute {
  return {
    method: "POST",
    path: "/forms/:slug/upload",
    mount: "root",
    public: true,
    handler: (req, ctx) => acceptUpload(req, ctx, config, ctx.params.slug),
  };
}
