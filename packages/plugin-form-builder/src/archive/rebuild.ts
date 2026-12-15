/**
 * What the Forms plugin makes again once an import or restore has ended.
 *
 * A submission's response key is a keyed digest of what tells one person
 * from another (`handlers/one-response`), made with this site's digest key
 * when the submission is stored. An import writes submissions without that
 * hook, keeping the keys the site they came from made with its own digest
 * key, which no key made here can meet: the same person could answer again.
 * So once an import ends, every form that compares what earlier submissions
 * stored has its keys made again, by the sweep a form's change of mode runs.
 *
 * A restore puts back the site's own backup, digest key and all, so the
 * keys it brings are this site's and are left as they are. One per browser
 * keeps no value a key could be made from again (the browser's token is
 * never stored), so those keys stay as they came, and one per browser starts
 * afresh for the submissions an import brought.
 *
 * @module archive/rebuild
 */
import type { PluginContext, PluginDataImported } from "@nextlyhq/plugin-sdk";

import { rebuildResponseKeys } from "../handlers/one-response-rebuild";

/** The forms and submissions collections, by the slugs the plugin declares. */
export interface FormsSlugs {
  readonly forms: string;
  readonly submissions: string;
}

/**
 * No deadline: the run's end waits for its rebuild, and a form left part-way
 * would carry no mark for the job runner to finish it by.
 */
const NO_DEADLINE = new Date(8.64e15);

/** Make the response keys again, unless the run restored this site's own backup. */
export async function rebuildForms(
  ctx: PluginContext,
  imported: PluginDataImported,
  slugs: FormsSlugs
): Promise<void> {
  if (imported.kind === "restore") return;
  await rebuildResponseKeys(
    {
      collections: ctx.services.collections,
      digests: () => ctx.security.digests,
      // As this site names them: an app may rename either.
      formsSlug: ctx.self.collections[slugs.forms] ?? slugs.forms,
      submissionsSlug:
        ctx.self.collections[slugs.submissions] ?? slugs.submissions,
    },
    NO_DEADLINE,
    { everyForm: true }
  );
}
