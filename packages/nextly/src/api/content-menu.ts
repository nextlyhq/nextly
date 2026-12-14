/**
 * GET /api/admin-meta/content-menu
 *
 * The signed-in reader's content types, `{ collections, singles, groups }`:
 * every collection and Single they may read, whole rather than a page, with
 * none the configuration declares `internal: true`, and the Content menu's
 * headings over them (`readContentMenu`).
 *
 * Gated on a SESSION rather than on a permission, as the workspace metadata
 * is: every signed-in role needs its navigation, and what each reader is told
 * about is decided by the shared read decision the content lists take, so a
 * reader with few grants gets a short answer rather than a refusal.
 *
 * Caching: `private, no-store`. The answer is per reader.
 *
 * @module api/content-menu
 */
import { isErrorResponse, requireAuthentication } from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { readContentMenu } from "../domains/content-menu/content-menu";
import { getCachedNextly } from "../init";

import {
  PRIVATE_NO_STORE_HEADERS,
  readAccessCaller,
  readCaller,
} from "./authenticated-read";
import { respondData } from "./response-shapes";
import { withErrorHandler } from "./with-error-handler";

export const getContentMenu = withErrorHandler(async (req: Request) => {
  // The session first: nothing is read for a caller who is not signed in.
  const auth = await requireAuthentication(req);
  if (isErrorResponse(auth)) throw toNextlyAuthError(auth);
  // After the authentication precondition: the reads below need the
  // services, which start on first use.
  await getCachedNextly();
  const caller = readAccessCaller(await readCaller(auth));
  const menu = await readContentMenu(caller);
  // Spread, so a member the answer gains later reaches the body as it is.
  return respondData({ ...menu }, { headers: PRIVATE_NO_STORE_HEADERS });
});
