/**
 * Folded blocks pages — an e2e fixture, registered only when
 * `NEXTLY_E2E_FOLDED_BLOCKS=1`, for its own browser run: no usage count
 * reaches a blocks field folded like this, so a site holding it counts every
 * use as a floor.
 *
 * It exists for the browser test of the question "Choose what to publish…"
 * asks before a page's parts go live: every blocks field of the page sits in
 * a named group inside a repeater whose rows start collapsed, so none of them
 * is drawn when the editor opens, and the question must still be asked about
 * all of them. Localized and with drafts, so the dialog offers languages and
 * shared fields. No other playground collection keeps its blocks fields out of
 * sight, and folding one would change what every development run shows.
 */
import { blocks } from "@nextlyhq/plugin-page-builder";
import { defineCollection, group, repeater, text } from "nextly/config";

export const FoldedBlocksPages = defineCollection({
  slug: "folded-blocks-pages",
  labels: { singular: "Folded blocks page", plural: "Folded blocks pages" },
  localized: true,
  status: true,
  fields: [
    text({ name: "title", label: "Title", required: true, localized: true }),
    repeater({
      name: "sections",
      label: "Sections",
      admin: { initCollapsed: true },
      fields: [
        group({
          name: "panel",
          label: "Panel",
          fields: [blocks({ name: "body", label: "Body" })],
        }),
      ],
    }),
  ],
});
