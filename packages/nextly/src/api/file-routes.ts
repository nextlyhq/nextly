/**
 * The file routes of collections with `files`:
 *
 * - `POST /admin/api/files/:slug/uploads` starts an upload. Body
 *   `{ filename, mimeType, size, data? }`; answers 201
 *   `{ message, item: { id, upload: { url, method, headers, expiresAt } } }`.
 * - `POST /admin/api/files/:slug/uploads/:id/complete` confirms it. Answers
 *   200 `{ message, item: { id, fileStatus: "ready", filename, mimeType,
 *   size } }`, or 400 `FILE_REJECTED` / `FILE_NOT_UPLOADED`.
 * - `GET /admin/api/files/:slug/:id/download` opens a ready file: 200 with
 *   its bytes as an attachment, or 303 to a link that lasts at most a minute,
 *   as the collection's `delivery` says. A file the caller may not read, one
 *   that does not exist and one not yet ready are one 404.
 * - `PUT /admin/api/files/local/:token` and `GET /admin/api/files/local/:token`
 *   are the two ends of the local disk's signed private-file links: the
 *   bytes of an upload link (answered 204), and the file a download link
 *   names (200, as the checked download answers). The token alone decides:
 *   an expired, altered or misused one is refused with 403.
 *
 * A collection without `files`, an upload that does not exist and one that
 * is not the caller's are all answered with the same 404. A cookie-carried
 * write from another site is refused before anyone is recognised. Every
 * answer is marked private to its caller and never stored.
 *
 * @module api/file-routes
 * @experimental
 */
import { z } from "zod";

import { refuseCrossSiteWrite } from "../domains/files/file-caller";
import {
  DOWNLOAD_HEADERS,
  openFileForRequest,
  type OpenedFile,
} from "../domains/files/file-downloads";
import {
  completeUpload,
  startUpload,
  startUploadBody,
  type StartUploadBody,
} from "../domains/files/file-uploads";
import { NextlyError } from "../errors/nextly-error";
import { ensureServicesInitialized } from "../route-handler";
import { attachmentDisposition } from "../storage/private-files";
import { getMediaStorage } from "../storage/storage";

import { PRIVATE_NO_STORE_HEADERS } from "./authenticated-read";
import {
  SKIP_DATE_FORMATTING_HEADER,
  respondMutation,
} from "./response-shapes";
import { withErrorHandler } from "./with-error-handler";
import { nextlyValidationFromZod } from "./zod-to-nextly-error";

/**
 * The answer for an opened file: its bytes as an attachment, named for a
 * browser to save, or a 303 to the short link. Both are private to their
 * caller and stored by no cache, a redirect included, since a cache that kept
 * one would hand the link to whoever asked next.
 *
 * The bytes are the file's, not a payload of records: the router's date
 * formatting, which re-serialises a JSON body, is told to leave them alone,
 * so a JSON file is handed over byte for byte as it was confirmed.
 */
function downloadResponse(opened: OpenedFile): Response {
  if (opened.url !== undefined) {
    return new Response(null, {
      status: 303,
      headers: { ...DOWNLOAD_HEADERS, Location: opened.url },
    });
  }
  return new Response(opened.stream, {
    status: 200,
    headers: {
      ...DOWNLOAD_HEADERS,
      "Content-Type": opened.mimeType,
      "Content-Disposition": attachmentDisposition(opened.filename),
      "Content-Length": String(opened.size),
      [SKIP_DATE_FORMATTING_HEADER]: "1",
    },
  });
}

/**
 * The answer for a local download link: the file's bytes, with the headers
 * the checked download answers with and the type and disposition the link
 * was signed with. A file gone since the link was made is a 404.
 */
async function localFileResponse(token: string): Promise<Response> {
  const opened = await getMediaStorage()
    .getLocalPrivateStore()
    .openDownload(token);
  if (opened === null) {
    throw NextlyError.notFound({
      logContext: { reason: "local-file-link-target-missing" },
    });
  }
  return new Response(opened.stream, {
    status: 200,
    headers: {
      ...DOWNLOAD_HEADERS,
      "Content-Type": opened.mimeType,
      "Content-Disposition": opened.disposition,
      "Content-Length": String(opened.size),
      [SKIP_DATE_FORMATTING_HEADER]: "1",
    },
  });
}

/** The body of a start request, parsed at the boundary. */
async function startBody(request: Request): Promise<StartUploadBody> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw NextlyError.validation({
      errors: [
        {
          path: "",
          code: "invalid_json",
          message: "Request body is not valid JSON.",
        },
      ],
      logContext: { reason: "file-upload-invalid-json" },
    });
  }
  try {
    return startUploadBody.parse(raw);
  } catch (error) {
    if (error instanceof z.ZodError) throw nextlyValidationFromZod(error);
    throw error;
  }
}

/**
 * Serve one file route, named by `method` as the route parser names it, for
 * the collection and upload in `routeParams`.
 */
export const handleFileRoute: (
  request: Request,
  method: string,
  routeParams: Record<string, string>
) => Promise<Response> = withErrorHandler(
  async (
    request: Request,
    method: string,
    routeParams: Record<string, string>
  ): Promise<Response> => {
    // A local file link carries no cookie and recognises nobody: its token
    // is the whole credential, so another site sending it is no different
    // from this one, as for a bucket's signed link.
    const localLink =
      method === "receiveLocalFile" || method === "sendLocalFile";
    // Before the body is read or anyone recognised.
    if (!localLink) refuseCrossSiteWrite(request);
    // A signed-in person's request carries no staff credential, which is
    // what boots the app for other routes, so this one boots it itself, from
    // the handler's own configuration, as the router would.
    await ensureServicesInitialized();
    const slug = routeParams.slug ?? "";
    switch (method) {
      case "receiveLocalFile":
        await getMediaStorage()
          .getLocalPrivateStore()
          .receiveUpload(routeParams.token ?? "", request);
        return new Response(null, {
          status: 204,
          headers: PRIVATE_NO_STORE_HEADERS,
        });
      case "sendLocalFile":
        return localFileResponse(routeParams.token ?? "");
      case "startFileUpload": {
        const started = await startUpload(
          request,
          slug,
          await startBody(request)
        );
        return respondMutation("Upload started.", started, {
          status: 201,
          headers: PRIVATE_NO_STORE_HEADERS,
        });
      }
      case "completeFileUpload": {
        const done = await completeUpload(
          request,
          slug,
          routeParams.uploadId ?? ""
        );
        return respondMutation("Upload confirmed.", done, {
          headers: PRIVATE_NO_STORE_HEADERS,
        });
      }
      case "downloadFile":
        return downloadResponse(
          await openFileForRequest(request, slug, routeParams.fileId ?? "")
        );
      default:
        // Only a parser and switch that disagree reach this.
        throw NextlyError.notFound({
          logContext: { service: "files", method },
        });
    }
  }
);
