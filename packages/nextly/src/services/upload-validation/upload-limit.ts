/**
 * The largest file an upload can send, as the server works it out for the
 * admin to state and check before sending.
 *
 * Two limits meet. The site's own `limits.fileSize` refuses a larger file once
 * Nextly reads it. A host can refuse a larger request body before Nextly runs
 * at all: Vercel answers a body over 4.5 MB with a plain-text 413. The file
 * has to fit under both, so the admin is told the lower.
 *
 * @module services/upload-validation/upload-limit
 */
import { parseByteSize } from "../../utils/parse-byte-size";

import { resolveUploadValidationConfig } from "./resolve-config";
import type { SecurityBlockLike } from "./types";

/**
 * Vercel's limit on a Function's request body. A larger body is refused with
 * `413 FUNCTION_PAYLOAD_TOO_LARGE` before the function runs.
 */
const VERCEL_REQUEST_BODY_LIMIT = 4.5 * 1000 * 1000;

/**
 * What a multipart upload carries beside the file: the boundaries and each
 * part's headers (a few hundred bytes) and the form's other fields, such as a
 * folder id. 64 KB is far more than those take, so a file that fits the
 * stated limit is never refused for the wrapping around it.
 */
const MULTIPART_ROOM = 64 * 1024;

/** The environment `uploadLimitFor` reads the host from. */
type HostEnv = Readonly<Record<string, string | undefined>>;

/**
 * The request body the host lets through, where Nextly can tell: Vercel's,
 * only where Vercel's own `VERCEL=1` says the server runs there. Any other
 * host is left to the site's `limits.requestBody`.
 */
function hostRequestBodyLimit(env: HostEnv): number | undefined {
  return env.VERCEL === "1" ? VERCEL_REQUEST_BODY_LIMIT : undefined;
}

/** The site's own `limits.requestBody`, for a plan or a proxy with another limit. */
function configuredRequestBodyLimit(
  security: SecurityBlockLike | undefined
): number | undefined {
  const raw = security?.limits?.requestBody;
  if (raw === undefined) return undefined;
  // `sanitizeConfig` refuses a malformed value at boot; a value that slipped
  // past it is read as no limit of the site's own rather than failing reads.
  try {
    return parseByteSize(raw);
  } catch {
    return undefined;
  }
}

/**
 * The largest file an upload can send, in bytes: the site's `limits.fileSize`,
 * or what the request body the host lets through leaves for the file where
 * that is lower. The site's own `limits.requestBody` replaces the host's.
 */
export function uploadLimitFor(
  security: SecurityBlockLike | undefined,
  env: HostEnv = process.env
): number {
  const { maxSize } = resolveUploadValidationConfig(security);
  const body =
    configuredRequestBodyLimit(security) ?? hostRequestBodyLimit(env);
  return body === undefined
    ? maxSize
    : Math.min(maxSize, Math.max(0, body - MULTIPART_ROOM));
}
