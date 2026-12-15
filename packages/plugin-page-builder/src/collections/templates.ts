/**
 * The plugin-owned `templates` collection: the designs a collection's entries
 * are drawn with (its default template and any named alternates an entry may
 * pick), and the own designs single entries are drawn with instead.
 *
 * A template is a builder document of kind `template`, stored as an entry like
 * a page, so it has drafts, publishing, history, the soft lock and recovery
 * without any of them being written again. Each names the collection whose
 * entries it renders, by slug. A collection created at runtime in the Schema
 * Builder reaches one the same way a collection declared in code does, which
 * a template declared in a collection's code configuration could not.
 *
 * A collection created at runtime is served at the address its template
 * stores (`address`), set in the admin by someone allowed to change routing;
 * see `templates/template-routing`.
 *
 * @module collections/templates
 */
import { defineCollection, text, type CollectionConfig } from "nextly/config";

import { blocks } from "../fields/blocksHelper";
import {
  PICK_ENTRY_COLLECTION_FIELD,
  PICK_ENTRY_FIELD,
  PICK_ENTRY_ID_FIELD,
  PICK_TEMPLATE_FIELD,
  TEMPLATE_PICKS_SLUG,
} from "../templates/template-picks-contract";
import {
  TEMPLATE_ALTERNATE_OF_FIELD,
  TEMPLATE_COLLECTION_FIELD,
  TEMPLATE_ENTRY_COLLECTION_FIELD,
  TEMPLATE_ENTRY_FIELD,
  TEMPLATE_ENTRY_ID_FIELD,
  TEMPLATE_FORKED_FROM_FIELD,
} from "../templates/template-preview-contract";
import {
  mayManageTemplateRouting,
  TEMPLATE_ADDRESS_FIELD,
} from "../templates/template-routing";

/** The slug templates are stored under, before any rename a host applies. */
export const TEMPLATES_SLUG = "templates";

/**
 * The field naming the collection a template renders, declared in the
 * preview contract so the editor's bundle reads the same name without this
 * module's runtime imports, and re-exported here beside the collection.
 */
export { TEMPLATE_COLLECTION_FIELD };

/**
 * The field an alternate template names its collection in, declared in the
 * preview contract beside `collection` and re-exported here.
 */
export { TEMPLATE_ALTERNATE_OF_FIELD };

/** Where an entry's pick of an alternate is kept; see `template-picks-contract`. */
export { TEMPLATE_PICKS_SLUG };

/** The blocks field holding the template's design. */
export const TEMPLATE_CONTENT_FIELD = "content";

/**
 * The fields of an entry's own design: a template that serves one entry
 * rather than its collection, forked from the collection's template. Its
 * `collection` is empty, so everything that finds a collection's template
 * by that field finds the base template and never an own design.
 *
 * `entry` is the key of the entry it serves (see {@link entryDesignKey}),
 * unique, so an entry has one own design whatever writes race for it.
 * `entryCollection` and `entryId` name the entry plainly, the first indexed
 * so a collection's own designs are one query. `forkedFrom` is the base
 * template it was copied from, emptied when that template is deleted.
 */
export { TEMPLATE_ENTRY_FIELD };
export { TEMPLATE_ENTRY_COLLECTION_FIELD };
export { TEMPLATE_ENTRY_ID_FIELD };
export { TEMPLATE_FORKED_FROM_FIELD };

/**
 * The key an entry's own design is held under: its collection and id, each
 * encoded, so no collection and id pair spells another's.
 */
export function entryDesignKey(collection: string, id: string): string {
  return `${encodeURIComponent(collection)}/${encodeURIComponent(id)}`;
}

/**
 * The control the template form draws the address with: editable by someone
 * allowed to change routing, read-only to anyone else.
 */
export const TEMPLATE_ADDRESS_FIELD_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#TemplateAddressField";

/**
 * The control the template form draws its collection with: the collection's
 * name, read-only once the template exists, and a choice of collections by
 * name while it is being made.
 */
export const TEMPLATE_COLLECTION_FIELD_COMPONENT =
  "@nextlyhq/plugin-page-builder/admin#TemplateCollectionField";

export function templatesCollection(): CollectionConfig {
  return defineCollection({
    slug: TEMPLATES_SLUG,
    labels: { singular: "Collection template", plural: "Collection templates" },
    fields: [
      // Bounded on every write path, so a long title is refused alike on every
      // dialect rather than fitting one database's column and not another's.
      text({ name: "title", required: true, maxLength: 255 }),
      text({
        name: TEMPLATE_COLLECTION_FIELD,
        // Kept once for every language, as each names one collection,
        // entry or address whatever the language read in.
        localized: false,
        label: "Collection",
        // Not required of the field, since an entry's own design leaves it
        // empty (stored as no value, which the unique index lets many rows
        // share); the guard requires it of every base template.
        // The guard that holds under concurrent writes, on every dialect,
        // whichever path the write takes and whatever a hook does after the
        // plugin's: the database refuses a second template for a collection.
        unique: true,
        admin: {
          // Drawn by its name ("Posts") rather than its slug.
          component: TEMPLATE_COLLECTION_FIELD_COMPONENT,
          // A collection's template only: an entry's own design names no
          // collection, and its panel says whose entry it serves.
          condition: { field: TEMPLATE_ENTRY_FIELD, equals: "" },
          description:
            "The collection whose entries this template draws. A collection has one default template, and it cannot be changed once the template exists.",
        },
      }),
      // An alternate template's collection: one of the collection's further
      // named templates, which an entry picks in its form instead of the
      // default. Not unique, since a collection may have many; indexed, so a
      // collection's templates are one query. An alternate leaves
      // `collection` empty, so that field's unique index holds exactly one
      // default per collection, and an existing template is its
      // collection's default with nothing rewritten. Set when the alternate
      // is made, and never changed: the form shows it through the collection
      // control, so it is not drawn on its own.
      text({
        name: TEMPLATE_ALTERNATE_OF_FIELD,
        localized: false,
        label: "Alternate of",
        index: true,
        admin: { hidden: true },
      }),
      // The four fields below are the plugin's own bookkeeping, written as the
      // system when an own design is made and when its template is deleted,
      // and never by an author. So the form does not draw them: `hidden` is
      // the form's alone, and every write path, the guard and the reads keep
      // them as before. An own design's panel shows them, read-only, under
      // "Own design".
      text({
        name: TEMPLATE_ENTRY_FIELD,
        localized: false,
        label: "Entry",
        // One own design per entry, held by the database on every dialect,
        // whichever path the write takes.
        unique: true,
        admin: {
          hidden: true,
          description:
            "The entry this design serves, when it is an entry's own design rather than its collection's template. Set when it is made, and never changed.",
        },
      }),
      text({
        name: TEMPLATE_ENTRY_COLLECTION_FIELD,
        localized: false,
        label: "Entry's collection",
        index: true,
        admin: { hidden: true },
      }),
      text({
        name: TEMPLATE_ENTRY_ID_FIELD,
        localized: false,
        label: "Entry id",
        admin: { hidden: true },
      }),
      // Indexed: deleting a template finds the designs copied from it by it.
      text({
        name: TEMPLATE_FORKED_FROM_FIELD,
        localized: false,
        label: "Copied from",
        index: true,
        admin: { hidden: true },
      }),
      text({
        name: TEMPLATE_ADDRESS_FIELD,
        localized: false,
        label: "Address",
        // One collection per address on every dialect and under concurrent
        // writes; the guard names the collection holding one before the
        // database is asked. Many templates store none (null).
        unique: true,
        // Bounded on every write path, as the title is, to what the column
        // holds on every dialect.
        maxLength: 255,
        // Setting or changing it moves every entry's live address, so it is
        // its own permission, apart from updating templates: anyone else's
        // value is taken out of the write and the stored one kept.
        access: {
          create: mayManageTemplateRouting,
          update: mayManageTemplateRouting,
        },
        admin: {
          component: TEMPLATE_ADDRESS_FIELD_COMPONENT,
          // A collection's template only: an entry's own design is drawn at
          // its entry's address and has none of its own.
          condition: { field: TEMPLATE_ENTRY_FIELD, equals: "" },
          // An alternate is drawn at its collection's address, stored on the
          // default; the guard refuses one of its own, and the control says
          // where its entries are served instead.
          placeholder: "/blog",
          description:
            "Where this collection's entries are served: with /blog, the entry hello is served at /blog/hello once the template is published. Changing it moves every entry to the new address and frees the old ones.",
        },
      }),
      blocks({
        name: TEMPLATE_CONTENT_FIELD,
        label: "Collection template",
        blocks: { kinds: ["template"] },
      }),
    ],
    status: true,
    // A published template is what an entry's public page is drawn with, so
    // anyone may read one, as anyone may read a page. A visitor's read is held
    // to published content whatever it asks for, so a draft template stays
    // unseen.
    access: { read: () => true },
    // A save keeps a working draft and publishing is its own act, as for
    // pages: editing a live template changes every entry's page, and that
    // should happen when the author publishes, not on each save.
    versions: { drafts: true },
    admin: {
      useAsTitle: "title",
      // Kept out of the Collections listing and offered from the page
      // builder's own menu instead, beside Patterns, Components and Layouts.
      hidden: true,
      // Which collection each template draws, and where its entries are
      // served.
      defaultColumns: [
        "title",
        TEMPLATE_COLLECTION_FIELD,
        TEMPLATE_ADDRESS_FIELD,
        "status",
      ],
    },
  });
}

/**
 * The plugin-owned `template-picks` collection: which alternate template an
 * entry picked, one row per entry, none meaning the default (see
 * `templates/template-picks-contract`).
 *
 * Written only by the template actions, as the system, after asking whether
 * the person may update the entry, and by the cascades that keep it in step
 * with deletes; never through the wire API. Read as the system too: a pick
 * names entries by id, a draft's among them, so no visitor reads it.
 */
export function templatePicksCollection(): CollectionConfig {
  return defineCollection({
    slug: TEMPLATE_PICKS_SLUG,
    labels: {
      singular: "Collection template pick",
      plural: "Collection template picks",
    },
    fields: [
      // The key of the picking entry (`entryDesignKey`), unique, so an entry
      // has one pick whatever writes race for it, on every dialect.
      text({
        name: PICK_ENTRY_FIELD,
        localized: false,
        label: "Entry",
        required: true,
        unique: true,
      }),
      // Indexed: a collection's picks are one query, for its entry list and
      // for a collection's delete.
      text({
        name: PICK_ENTRY_COLLECTION_FIELD,
        localized: false,
        label: "Entry's collection",
        required: true,
        index: true,
      }),
      text({
        name: PICK_ENTRY_ID_FIELD,
        localized: false,
        label: "Entry id",
        required: true,
      }),
      // Indexed: deleting an alternate finds and counts the entries using
      // it by this field.
      text({
        name: PICK_TEMPLATE_FIELD,
        localized: false,
        label: "Collection template",
        required: true,
        index: true,
      }),
    ],
    access: {
      // Constants rather than bare `false`, as access rules are validated as
      // callables. The plugin's own writes and reads run as the system, which
      // these do not apply to, so they close the wire API and nothing else.
      create: () => false,
      update: () => false,
      delete: () => false,
      read: () => false,
    },
    // No `entry.*` webhook per pick: a pick is bookkeeping of the entry's
    // look, and access rules do not filter webhooks.
    webhooks: false,
    admin: {
      useAsTitle: PICK_ENTRY_FIELD,
      hidden: true,
      description:
        "Which template each entry uses, where it picked one other than its collection's default. Maintained automatically.",
    },
  });
}
