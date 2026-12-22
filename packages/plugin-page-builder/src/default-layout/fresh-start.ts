/**
 * A site that never had header & footer sets starts with its own header and
 * footer: the starter header and footer are made and become the site's
 * default header and footer, and the carry-over is recorded as done, with no
 * set made and none to carry over.
 *
 * ## When
 *
 * On a pass where the carry-over never started and nothing names a set: no
 * set's row, no default set in the settings, no page on a set
 * (`namesAnySet`). That is a fresh site, and also the plugin installed on a
 * site that already has content: neither has a set to move, so neither is
 * given one only to have it carried over and removed, and no page's history
 * gains a carry-over entry. A site that holds sets takes the carry-over
 * (`sets-pass`).
 *
 * ## The starter, once
 *
 * As the set seed makes it (`ensure-default`): the starter's two components,
 * then its record, whose row is the claim between two processes starting at
 * once. The run whose claim lands made the site's one starter; the other
 * removes its components and uses the starter recorded. A starter already
 * recorded is never made again, so a site that deleted its starter on purpose
 * does not get it back. The record names no set.
 *
 * ## The site's default header and footer
 *
 * Each part the site has not chosen itself takes the recorded starter's
 * component, written from the version read and again on a stale refusal.
 * A part the site chose is kept. A run that stopped after its claim leaves the
 * record and the components; the next pass writes the defaults from them, so
 * nothing is made twice.
 *
 * A failure before the claim removes the components this run made. A failure
 * after it keeps the record and the components, and rethrows: once claimed,
 * another run may already have made them the site's defaults, so removing
 * them could leave the settings naming components that are gone. The next
 * pass writes the defaults from the record. The record of the carry-over is
 * written last, so a pass that stops anywhere before it runs again.
 *
 * A site that draws its header and footer in code gets no starter: only the
 * record of the carry-over.
 *
 * @module default-layout/fresh-start
 */
import { PAGE_PARTS, sitePartDefaults } from "@nextlyhq/blocks-engine";

import { retryOnStale } from "../stale-retry";

import { carriedRecord, type CarryOverParts } from "./carry-over";
import type { EnsureDefaultDeps } from "./ensure-default";
import { SITE_PART_FIELDS } from "./part-fields";
import type { StarterComponents } from "./starter-record";
import {
  createStarterComponents,
  removeStarterComponents,
  type StarterParts,
} from "./starter-seed";
import { readLayoutSettings, writeLayoutSettings } from "./store";

/** Start the site with its own header and footer, by the rule above. */
export async function startWithOwnParts(
  deps: EnsureDefaultDeps & { readonly carryOver: CarryOverParts }
): Promise<void> {
  const { starter, carryOver } = deps;
  const made =
    starter === undefined ? null : await startWithStarter(deps, starter);
  const now = deps.now ?? (() => new Date());
  await carryOver.mark.write(carriedRecord(now()));
  carryOver.retirement.carried = true;
  if (made !== null) {
    carryOver.info(
      "[page-builder] a starter header and footer were created and made the site's default header and footer",
      { starterHeader: made.header.id, starterFooter: made.footer.id }
    );
  }
}

/**
 * The starter made (or found recorded) and made the site's default. Answers
 * the components this run made, or null where it made none.
 */
async function startWithStarter(
  deps: EnsureDefaultDeps,
  starter: StarterParts
): Promise<StarterComponents | null> {
  const recorded = await starter.record.read();
  if (recorded === "made") return null;
  if (recorded !== null) {
    await writeStarterDefaults(deps, recorded);
    return null;
  }
  const made = await createStarterComponents({ ...deps, starter });
  const ids = [made.header.id, made.footer.id];
  const record = { ...made, set: null };
  let claimed: boolean;
  try {
    claimed = await starter.record.claim(record);
  } catch (error) {
    await removeStarterComponents({ ...deps, starter }, ids);
    throw error;
  }
  if (!claimed) {
    // Another process made the site's starter first: its components are the
    // ones to keep, and its record says which.
    await removeStarterComponents({ ...deps, starter }, ids);
    const theirs = await starter.record.read();
    if (theirs !== null && theirs !== "made") {
      await writeStarterDefaults(deps, theirs);
    }
    return null;
  }
  // Not undone on failure: see the module docblock.
  await writeStarterDefaults(deps, made);
  return made;
}

/** Each part the site has not chosen, set to the starter's component. */
async function writeStarterDefaults(
  deps: EnsureDefaultDeps,
  made: StarterComponents
): Promise<void> {
  await retryOnStale(
    () => readLayoutSettings(deps.nextly, deps.slugs),
    async settings => {
      const own = sitePartDefaults(settings.parts, null);
      const data: Record<string, string | boolean> = {};
      for (const part of PAGE_PARTS) {
        if (own[part] !== null) continue;
        const fields = SITE_PART_FIELDS[part];
        data[fields.component] = made[part].id;
        data[fields.none] = false;
      }
      if (Object.keys(data).length === 0) return;
      await writeLayoutSettings(deps.nextly, deps.slugs, settings, data);
    }
  );
}
