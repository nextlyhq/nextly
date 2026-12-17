import type { PluginArchiveTable } from "@nextlyhq/plugin-sdk";

/**
 * How the `ai__keys` table goes into an archive: it doesn't. A saved key is
 * this site's alone, so no export, backup or copy to another site carries
 * it, and a restored or copied site asks for its keys again.
 *
 * Two boundaries, each enough alone: every column is labelled `runtime`
 * without `keptInBackups`, which core's label filter keeps out of exports
 * and backups alike (`secret` would ride in the site's own backup); and the
 * table's `export` reads no row and its `import` writes none, so a row
 * never reaches the filter or comes back from an archive.
 */
export const keysArchiveTable: PluginArchiveTable = {
  labels: {
    id: "runtime",
    provider: "runtime",
    sealedKey: "runtime",
    lastFour: "runtime",
    setBy: "runtime",
    setAt: "runtime",
  },
  export: () => Promise.resolve({ rows: [], cursor: null }),
  import: () => Promise.resolve(),
};
