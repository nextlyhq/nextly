/**
 * How the SEO plugin's data goes into an archive (an export, a backup) and
 * comes back out of one (an import, a restore): `contributes.archive`.
 *
 * Every table the plugin keeps is in exactly one place:
 *
 * - `content_dates` travels (`archive/tables`);
 * - `addresses`, who holds each public address, is derived from the pages
 *   and redirects: never archived, and rebuilt once a run ends;
 * - `not_found`, `notes` and `code_addresses` are the site's own working
 *   state, labelled `runtime`, and stay with the site.
 *
 * Its collections and its settings Single go into archives as every
 * collection does, but for the problem list's, which is derived and checked
 * again in full by the rebuild. Its connections' credentials are settings
 * declared secret, which core seals and keeps out of every export.
 *
 * @module archive
 */
import type { PluginArchiveDeclaration } from "@nextlyhq/plugin-sdk";

import type { ProblemChecks } from "../problems/check";
import { PROBLEMS_SLUG } from "../problems/store";
import {
  addressClaims,
  addressNotes,
  codeAddresses,
  contentDates,
  notFoundLog,
} from "../schema/tables";

import { rebuildSeo } from "./rebuild";
import { contentDatesTable, runtimeTable } from "./tables";

/** The SEO plugin's archive hook, rebuilding with the problem list's `checks`. */
export function seoArchive(checks: ProblemChecks): PluginArchiveDeclaration {
  return {
    // No table's rows name another's, so the order is free.
    tables: {
      [contentDates.name]: contentDatesTable,
      [notFoundLog.name]: runtimeTable(notFoundLog),
      [addressNotes.name]: runtimeTable(addressNotes),
      [codeAddresses.name]: runtimeTable(codeAddresses),
    },
    derived: {
      tables: [addressClaims.name],
      collections: [PROBLEMS_SLUG],
    },
    rebuild: ctx => rebuildSeo(ctx, checks),
  };
}
