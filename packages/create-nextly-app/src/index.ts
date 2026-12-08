/**
 * create-nextly-app
 *
 * CLI to scaffold Nextly CMS in your Next.js project.
 * Run with: npx create-nextly-app
 */

export { createNextly } from "./create-nextly";
export type { CreateNextlyOptions } from "./types";
// The fixed list of page labels a copied install command can carry, for the
// website to test its copy buttons against.
export {
  PAGE_LABELS,
  pageLabelOf,
  type PageLabel,
  type RecordedPageLabel,
} from "./page-labels";
