/**
 * Local uploads, served at the URLs Nextly gives them.
 *
 * Nextly's default storage writes uploads to `.nextly/uploads`, outside
 * `public/`, and links them as `/uploads/...`, so every request for one
 * comes here: this route sends the file with its headers to whoever may read
 * media, and answers 404 when media is kept in cloud storage instead.
 *
 * If you set `baseUrl` on local storage, move this folder to match it.
 */

import { createUploadsHandlers } from "nextly/api/uploads";

import config from "@nextly-config";

const handlers = createUploadsHandlers({ config });

export const GET = handlers.GET;
export const HEAD = handlers.HEAD;
