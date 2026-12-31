/**
 * The redirects an import asks for: those refused, and where the rest are
 * placed.
 */

import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";

import { keptFrom, originBeside } from "../../redirects/served";
import { putRedirect } from "../../redirects/store";

import type { AskedRedirect, PlannedRedirect } from "./model";

/**
 * The redirects the redirect rules would refuse, each with why: tried in
 * turn on a transaction that is then undone, so trying changes nothing.
 */
export async function refusedRedirects(
  ctx: PluginContext,
  redirects: readonly PlannedRedirect[]
): Promise<Map<PlannedRedirect, string>> {
  const refused = new Map<PlannedRedirect, string>();
  if (redirects.length === 0) return refused;
  // Thrown to undo the transaction, and recognised as that alone.
  const undo = NextlyError.conflict({
    reason: "state",
    logContext: { reason: "seo-import-redirects-tried" },
  });
  try {
    await ctx.services.collections.withTransaction(async transaction => {
      for (const redirect of redirects) {
        const outcome = await putRedirect(ctx, transaction, {
          locale: redirect.locale,
          source: redirect.source,
          target: redirect.target,
          permanent: redirect.permanent,
          origin: "import",
        });
        if ("refused" in outcome) refused.set(redirect, outcome.refused);
      }
      throw undo;
    });
  } catch (error) {
    if (error !== undo) throw error;
  }
  return refused;
}

/** The origin a path from the root is read on where the site names none. */
export const SITE_ORIGIN = "https://site.invalid";

/**
 * Each redirect placed in the language its From address is in, both its
 * addresses kept as the redirect rules keep them, without the language's
 * own prefix or domain: read as a visitor's address on the site, the way
 * the redirects screen's import reads them. One sending a visitor to
 * another language is left out and said so.
 */
export async function placeRedirects(
  ctx: PluginContext,
  asked: readonly AskedRedirect[],
  origin: string,
  defaultLanguage: string
): Promise<{ redirects: PlannedRedirect[]; warnings: string[] }> {
  const redirects: PlannedRedirect[] = [];
  const warnings: string[] = [];
  for (const redirect of asked) {
    // An address in full on one of the site's language domains is read in
    // that language; one on another site (the old one) by its path.
    const written = redirect.address ?? redirect.source;
    const onDomain = await keptFrom(ctx, written, origin);
    const from =
      onDomain.locale !== undefined
        ? onDomain
        : await keptFrom(ctx, redirect.source, origin);
    const beside = onDomain.locale !== undefined ? written : redirect.source;
    const to = await keptFrom(
      ctx,
      redirect.target,
      originBeside(beside, origin)
    );
    if (
      from.locale !== undefined &&
      to.locale !== undefined &&
      to.locale !== from.locale
    ) {
      warnings.push(
        `The redirect from ${redirect.source} is left out: it sends a visitor to another language.`
      );
      continue;
    }
    redirects.push({
      locale: from.locale ?? defaultLanguage,
      source: from.path,
      target: to.locale === undefined ? redirect.target : to.path,
      permanent: redirect.permanent,
    });
  }
  return { redirects, warnings };
}

/** A refusal for the whole import, about the redirect that refused it. */
export function redirectRefusal(
  redirect: PlannedRedirect,
  why: string
): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message: `The redirect from ${redirect.source} can't be added: ${why} Nothing was imported.`,
  });
}
