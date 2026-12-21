/**
 * The shapes an import is planned and applied in: the engine it runs on, what
 * it is asked, the pages and redirects it plans, and the places it writes.
 */

import type {
  ParticipantTransaction,
  PluginContext,
} from "@nextlyhq/plugin-sdk";

import type { ProblemChecks } from "../../problems/check";
import type { ReadRules } from "../../resolver/provider";
import type { ImportActor } from "../actor";
import type {
  DryRunBody,
  ImportSource,
  ImportTarget,
  VersionForm,
} from "../contract";
import type { LeftOut, VersionWrite } from "../versions";

export type Transaction = ParticipantTransaction["transaction"];

/** What the import needs from the plugin. */
export interface ImportSetup {
  /**
   * The content types the plugin adds SEO to, by key: each collection's
   * slug, and `single:<slug>` for each Single.
   */
  targets: readonly string[];
  readRules: ReadRules;
  /** The problem list's checks, run again for each changed page. */
  checks: ProblemChecks;
  /** Whether changing a type's SEO takes a permission of its own. */
  pagePermissions: boolean;
}

/** Where each place's value is kept in the plugin's `seo` group. */
export const STORED: Readonly<
  Record<Exclude<ImportTarget, "shown" | "skip">, string>
> = {
  title: "metaTitle",
  description: "metaDescription",
  image: "ogImage",
  socialTitle: "socialTitle",
  socialDescription: "socialDescription",
  canonical: "canonical",
  hidden: "noindex",
};

/** Where the group keeps that a page first appeared on another site. */
export const CANONICAL_ELSEWHERE = "canonicalElsewhere";

/** The text places, in the order a page's values are decided. */
export const TEXT_PLACES = [
  "title",
  "description",
  "socialTitle",
  "socialDescription",
  "canonical",
] as const;

/** One version of a page, and its change. */
export interface PlannedPage {
  type: string;
  id: string;
  label: string;
  rev?: string;
  /** The version's own key: its page, its language and its form. */
  key: string;
  /** The language it is in, where its type is translated. */
  locale?: string;
  /** That language's name. */
  language?: string;
  form: VersionForm;
  /** How its write reaches it (`import/versions`). */
  write: VersionWrite;
  /** Whether it is written on the import's one transaction. */
  inTransaction: boolean;
  /** Why the import leaves it as it is, where it must (`import/versions`). */
  leftOut?: LeftOut;
  /** The values written into its `seo` group. */
  writes: Record<string, unknown>;
  /** Its `seo` group as stored, read as the site, which the writes go over. */
  seo: Record<string, unknown>;
  /** The places it changes. */
  places: ImportTarget[];
  /** The places whose value is the same as the page's automatic one. */
  same: ImportTarget[];
  /** The places a person already filled, which keep their value. */
  kept: ImportTarget[];
  /**
   * The places whose value never reached the page, since its route's code
   * sets that value itself: left out unless the import includes them.
   */
  neverServed: ImportTarget[];
  /** The title and description the source holds for the page, as imported. */
  values: ReportedValues;
}

/** The title and description a source holds for a page, as imported. */
export type ReportedValues = Partial<Record<"title" | "description", string>>;

/** One redirect the import adds. */
export interface PlannedRedirect {
  /** The language it is kept in. */
  locale: string;
  /** Its addresses as kept: without the language's own prefix or domain. */
  source: string;
  target: string;
  permanent: boolean;
}

/** A redirect a record asks for, before it is placed in a language. */
export type AskedRedirect = Omit<PlannedRedirect, "locale"> & {
  /** The From address in full, as the source wrote it, where it did. */
  address?: string;
};

/** What an import runs with: the site, who it is made as, and the plugin's setup. */
export interface ImportEngine {
  ctx: PluginContext;
  actor: ImportActor;
  setup: ImportSetup;
}

/** What an import is asked for. */
export interface PlanImportArgs {
  /** Where the values come from: a field group by name, or an export file. */
  source: ImportSource;
  /**
   * The content types to import into, by key (a collection's slug, or
   * `single:<slug>`); every type SEO is added to that the actor may read
   * where none are named.
   */
  types?: readonly string[];
  /**
   * Where each of a field group's fields goes. Where none is given, the
   * source's own `map`, else where each field's name says it goes.
   */
  mapping?: Readonly<Record<string, ImportTarget>>;
  /**
   * The language a file is read in, and redirects are kept in where their
   * address names none: the site's default one. The values themselves go
   * into every language each page is translated into (`import/versions`).
   */
  locale?: string;
  /**
   * Whether values a page's own code overrides, which never reached it, are
   * imported anyway. Left out by default: importing one would change what
   * the page shows.
   */
  includeNeverServed?: boolean;
}

/** An import worked out, ready for `applyImport`. */
export interface ImportPlan {
  /** What a dry run shows, its per-page report and its digest included. */
  body: DryRunBody;
  /** The versions it changes, each with its writes. */
  pages: PlannedPage[];
  redirects: PlannedRedirect[];
  /** The default language: a file is read in it, and redirects kept in it. */
  locale: string;
  /** What it was worked out with, which its apply writes with. */
  engine: ImportEngine;
  /** What it was asked for. */
  args: PlanImportArgs;
}
