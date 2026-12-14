/**
 * The catalogue of Nextly's own plugins, Official and Labs, as this release
 * ships it: one data file (`catalogue.json`) that the CLI and the admin read
 * to name and describe them, offline and without asking the registry.
 *
 * The file is made, never written by hand: `pnpm plugins:catalogue write`
 * builds it from the catalogue's source list (`sources.json`, which says
 * which packages are in it and the short name each is added by) and from each
 * package's own package.json (its one-line description and its declaration).
 * CI and the release's preflight run `pnpm plugins:catalogue check`, which
 * refuses a file that differs from those, so the catalogue cannot drift from
 * the plugins it describes.
 *
 * The file has a format number of its own and holds one object per plugin, so
 * fields can be added (a Labs plugin's owner and next review, for example)
 * without changing what the others mean. A plugin's tier is not stored: it is
 * read from the package name, as it is for every other package.
 *
 * @experimental The catalogue and its format may change before plugin
 *   installs are stable.
 *
 * @module plugins/catalogue/catalogue
 */
import { NextlyError } from "../../errors/nextly-error";
import {
  readPluginPackageDeclaration,
  type PluginPackageDeclarationReading,
} from "../declaration/read";

import catalogueFile from "./catalogue.json";
import { pluginTierOf, type PluginTier } from "./tier";

/** One plugin as the data file holds it. */
interface CatalogueRecord {
  package: string;
  shortName: string;
  description: string;
  /** The package's declaration, copied from its package.json when it has one. */
  nextly?: unknown;
}

/** The data file as `pnpm plugins:catalogue write` makes it. */
interface CatalogueFile {
  format: number;
  plugins: CatalogueRecord[];
}

/** @experimental One of Nextly's own plugins, as the catalogue describes it. */
export interface PluginCatalogueEntry {
  /** The npm package that is installed. */
  readonly package: string;
  /** The name it is added by: `nextly plugins add <shortName>`. */
  readonly shortName: string;
  /** Official or Labs, from the package name. */
  readonly tier: PluginTier;
  /** The package's one-line description. */
  readonly description: string;
  /**
   * The name people see for it: its declaration's display name, or its
   * package name when it gives none.
   */
  readonly displayName: string;
  /**
   * The package's declaration, read as `nextly plugins add` reads any
   * package's: `none` until the package declares what it needs.
   */
  readonly declaration: PluginPackageDeclarationReading;
}

/** The catalogue file format this Nextly reads. */
const PLUGIN_CATALOGUE_FORMAT = 1;

/**
 * @experimental The plugins a catalogue file holds, in its order. A file in
 * another format is refused rather than read as this one, since a new format
 * number means its fields mean something else.
 */
export function readPluginCatalogue(
  file: CatalogueFile
): readonly PluginCatalogueEntry[] {
  if (file.format !== PLUGIN_CATALOGUE_FORMAT) {
    throw NextlyError.internal({
      logContext: {
        what: "plugin catalogue",
        format: file.format,
        reads: PLUGIN_CATALOGUE_FORMAT,
      },
    });
  }
  return Object.freeze(
    file.plugins.map(record => {
      const declaration = readPluginPackageDeclaration({
        nextly: record.nextly,
      });
      // Only a declaration that reads may name the plugin; one that doesn't
      // read, or none at all, leaves it its package name.
      const displayName =
        declaration.kind === "declared"
          ? (declaration.declaration.displayName ?? record.package)
          : record.package;
      return Object.freeze({
        package: record.package,
        shortName: record.shortName,
        tier: pluginTierOf(record.package),
        description: record.description,
        displayName,
        declaration,
      });
    })
  );
}

// Typed by assignment rather than a cast, so a data file whose shape this
// module does not read fails the type check instead of being trusted.
const shipped: CatalogueFile = catalogueFile;

/** @experimental Nextly's own plugins, in the order the catalogue lists them. */
export const PLUGIN_CATALOGUE: readonly PluginCatalogueEntry[] =
  readPluginCatalogue(shipped);
