/**
 * Downloading a month's usage as CSV from the Usage page.
 *
 * Read with `fetch` rather than followed as a link: a link can't renew an
 * expired session the way the page's own reads do, and would save the
 * server's refusal as the file. So the admin's request flow is asked first
 * (one read, which renews the session when it has expired), then the file
 * is read, checked, and only then saved.
 *
 * @module admin/client/usage-download
 */
import { apiErrorMessage, readPluginRoute } from "@nextlyhq/plugin-sdk/admin";
import { pluginRouteFullPath } from "nextly/config";

import { AI_PACKAGE, AI_ROUTES } from "../contract";

/** Where the admin's API answers, as the page's other addresses take it. */
const ADMIN_API = "/admin/api";

/** What a failed download says. */
const NOT_DOWNLOADED = "The usage couldn’t be downloaded. Try again.";

/** The file name the server gave, or the month's own. */
function fileName(response: Response, month: string): string {
  const disposition = response.headers.get("content-disposition");
  return (
    disposition?.match(/filename="([^"]+)"/)?.[1] ?? `ai-usage-${month}.csv`
  );
}

/** Saves `blob` as a file named `name`, as a browser download. */
function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/** Downloads `month`'s usage: null once saved, else why not. */
export async function downloadUsageCsv(month: string): Promise<string | null> {
  try {
    // Through the admin's request flow first, so an expired session is
    // renewed before the file is asked for.
    await readPluginRoute({ plugin: AI_PACKAGE, path: AI_ROUTES.settings });
    const response = await fetch(
      `${ADMIN_API}${pluginRouteFullPath(AI_PACKAGE, AI_ROUTES.usageCsv(month))}`,
      { credentials: "same-origin" }
    );
    if (!response.ok) return NOT_DOWNLOADED;
    save(await response.blob(), fileName(response, month));
    return null;
  } catch (error) {
    return apiErrorMessage(error, NOT_DOWNLOADED);
  }
}
