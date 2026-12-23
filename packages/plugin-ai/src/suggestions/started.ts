import type { PluginContext } from "@nextlyhq/plugin-sdk";

import type { AIRuntime } from "../runtime";

/**
 * What suggestions and drafts reach once the plugin has started: its
 * database and its dialect, its activity log and its jobs, and the site's
 * languages.
 * Handed over at the start, since a run's steps are given the runtime, not
 * the plugin's context.
 */
export interface SuggestionSite {
  readonly db: PluginContext["db"];
  readonly dialect: PluginContext["dialect"];
  readonly audit: PluginContext["audit"];
  readonly jobs: Pick<PluginContext["services"]["jobs"], "queue">;
  readonly logger: PluginContext["logger"];
  /**
   * The languages an entry may be read in, as a read names them: each the
   * site configures, or only the default read (null) on a site with none.
   */
  readonly languages: () => readonly (string | null)[];
  /** The site's field groups as declared, each with its `slug` and `fields`. */
  readonly fieldGroups: () => readonly unknown[];
}

const started = new WeakMap<AIRuntime, SuggestionSite>();

/** Keeps what suggestions reach, when `runtime`'s plugin starts. */
export function startSuggestions(runtime: AIRuntime, ctx: PluginContext): void {
  started.set(runtime, {
    db: ctx.db,
    dialect: ctx.dialect,
    audit: ctx.audit,
    jobs: { queue: args => ctx.services.jobs.queue(args) },
    logger: ctx.logger,
    languages: () => siteLanguagesOf(ctx.config.localization),
    fieldGroups: () => ctx.config.fieldGroups ?? [],
  });
}

/**
 * The language codes a site's localization configures, as written (a code,
 * or an object naming one), or the default read alone where it configures
 * none.
 */
function siteLanguagesOf(localization: unknown): (string | null)[] {
  const locales =
    typeof localization === "object" && localization !== null
      ? (localization as { locales?: unknown }).locales
      : undefined;
  const codes = (Array.isArray(locales) ? locales : []).flatMap(
    (locale: unknown) => {
      if (typeof locale === "string") return [locale];
      const code =
        typeof locale === "object" && locale !== null
          ? (locale as { code?: unknown }).code
          : undefined;
      return typeof code === "string" ? [code] : [];
    }
  );
  return codes.length > 0 ? codes : [null];
}

/**
 * What suggestions reach for `runtime`, or nothing before its plugin
 * started: a runtime whose plugin never starts (a unit test running the
 * pipeline over a site of its own) has nowhere to keep a suggestion.
 */
export function suggestionsOf(runtime: AIRuntime): SuggestionSite | undefined {
  return started.get(runtime);
}
