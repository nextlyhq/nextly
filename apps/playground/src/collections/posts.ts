import { blocks } from "@nextlyhq/plugin-page-builder";
import {
  defineCollection,
  text,
  textarea,
  richText,
  code,
  json,
  date,
  upload,
  relationship,
  select,
  option,
  previewUrlFromTemplate,
} from "nextly/config";

// Demo Posts collection for the contributor playground. Exercises the
// most common field shapes (text, slug, rich-text, relationships,
// upload, date) so a contributor clicking around the admin sees
// those surfaces working without us having to register a plugin.
//
// `title` and `slug` are defined explicitly so they replace Nextly's
// auto-injected reserved columns. `id`, `createdAt`, `updatedAt` are
// always auto-injected — never declare them yourself. Draft/Published
// is wired via the built-in `status: true` flag (matches the blog
// template's post-#317 shape) instead of a user-defined select.
export const Posts = defineCollection({
  slug: "posts",
  labels: { singular: "Post", plural: "Posts" },
  fields: [
    text({ name: "title", required: true }),
    text({ name: "slug", required: true, unique: true }),
    textarea({ name: "excerpt" }),
    // Kept so `db:sync` stays additive-only (the dev DB already has these columns).
    text({ name: "metaTitle" }),
    text({ name: "metaDescription" }),
    // Editor choice (Elementor-style): pick how to author the body. The matching editor
    // field appears below; the front-end renders whichever was chosen.
    select({
      name: "editorMode",
      label: "Editor",
      defaultValue: "standard",
      options: [
        option("Standard editor", "standard"),
        option("Page Builder", "page-builder"),
      ],
      admin: { description: "Choose how to build this post's body." },
    }),
    // Standard editor — shown only in "standard" mode.
    richText({
      name: "content",
      admin: { condition: { field: "editorMode", equals: "standard" } },
    }),
    // Source-shaped fields, so the harness exercises the surfaces that read a
    // value as LINES rather than as prose: the CodeMirror editor, the read-only
    // display, and the version comparison, which picks its grammar from the
    // declared language.
    code({
      name: "customScript",
      admin: {
        language: "typescript",
        description: "Runs when this post is rendered.",
      },
    }),
    json({
      name: "settings",
      admin: { description: "Arbitrary per-post configuration." },
    }),
    // A contributed field type declared code-first. `blocks` lives in the
    // page-builder plugin, so this is also the harness's proof that a plugin
    // type is authorable from a real app: the field configs are typed against
    // a closed union, and a contributed one is admitted only through its own
    // marked factory.
    blocks({
      name: "sections",
      // The core blocks and the site's placed components: `core/*` is exact
      // and names no component, whose type is the engine's own.
      blocks: { allow: ["core/*", "nextly/component-instance"] },
      admin: { condition: { field: "editorMode", equals: "page-builder" } },
    }),
    relationship({
      name: "categories",
      relationTo: "categories",
      hasMany: true,
    }),
    relationship({
      name: "tags",
      relationTo: "tags",
      hasMany: true,
    }),
    upload({ name: "featuredImage", relationTo: "media" }),
    date({ name: "publishedAt" }),
  ],
  // Built-in Draft / Published lifecycle. Surfaces Save Draft / Publish
  // buttons in the entry editor and Bulk Publish / Unpublish actions in
  // the entry-table bulk-action bar.
  status: true,
  // Anyone may read a post, as anyone may read a block page: each published
  // post is served at `/blog/<slug>` to visitors, whom the Public role judges,
  // and boot grants that role a collection's read only where its rule answers
  // `true`. A visitor's read is held to published content, so the rule needs
  // no condition on the post's state. An owner may still take the read away
  // on the Public role, and the post's page then answers not found.
  access: { read: () => true },
  // Drafts and autosave, ON, so the dev harness exercises the working-draft
  // split and the recovery-point path rather than only the simple lifecycle.
  //
  // `status: true` alone resolves to `{ drafts: false }`, which disables
  // autosave at the policy gate -- so without this the editor records nothing
  // and the endpoint answers forbidden. No collection here or in any template
  // set it, which is why nothing had ever exercised that path.
  versions: { drafts: true },
  admin: {
    useAsTitle: "title",
    // A post's fields come first: its Page Builder field is one of two ways
    // to write the body, chosen per post, so a post opens in the form rather
    // than in the page editor, where an entry with such a field otherwise
    // opens wherever the field sits.
    opensIn: "form",
    // Where a post previews: the address its `(frontend)/[[...slug]]` route
    // serves it at, so the editor's Preview, beside the form or in a tab,
    // shows the post as its template draws it. That route draws published
    // posts only: its draft gate speaks for pages, so a post never published
    // previews as not found, and a published post's unpublished edits are
    // not in its preview.
    preview: { url: previewUrlFromTemplate("/blog/{slug}") },
  },
});
