/**
 * `nextly media list|get|upload|delete`: the media library from the terminal, as the person the
 * command line acts as, through the one run path and the Direct API's media calls, which REST's
 * media routes and the admin also reach. The upkeep commands beside them (`media orphans`,
 * `media remove-sizes`, `media reindex-usage`) are registered by hand under the same group.
 *
 * - `media list`: items newest first, as `{ items, meta }` with a cursor (`--limit`, `--after`,
 *   `--all`), filtered by folder, kind and words.
 * - `media get <id>`: one item.
 * - `media upload <file>`: a file from this machine, with its folder, alt text, caption and tags;
 *   a `draft`, on the local door only.
 * - `media delete <id>`: the item and its files, for good while there is no media trash; so
 *   `critical`.
 *
 * @module operations/core/media
 * @experimental
 */
import type { OperationDefinition } from "../../definition";

import { MEDIA_READ_OPERATIONS } from "./read";
import { MEDIA_WRITE_OPERATIONS } from "./write";

export const MEDIA_OPERATIONS: readonly OperationDefinition[] = [
  ...MEDIA_READ_OPERATIONS,
  ...MEDIA_WRITE_OPERATIONS,
];
