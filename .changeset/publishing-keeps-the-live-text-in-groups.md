---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/plugin-ai": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/builder": patch
"@nextlyhq/module-specifiers": patch
---

Publishing a pending change of a shared field no longer empties the live text inside groups and repeaters.

**What could be lost, since 0.0.2-alpha.82:**

- In a live entry: the translated values inside its groups and repeaters. That includes an SEO block: its title, its description and its settings, `noindex` among them, so a page hidden from search engines may have become visible to them.
- In a live entry or a Single: the translated values of a group or a repeater that sits inside a field group.

Sites with one language, and sites that set up no languages, are affected too. In these cases, titles and other fields outside groups and repeaters kept their values. A Single could lose those as well, in another way: see the note about saving a Single.

**When:** a change of a shared field, such as a layout, an author or a relationship, was saved as a pending change, and then

- only "Shared fields" were published;
- or the save had sent that one field alone, as code, a plugin, an import or the API may, and it was then published with the status alone, from the list, by a release, or by choosing languages;
- or a header or footer was saved and then published while editing it in place on a page. The built-in header and footer hold no such values, so this concerns only sites that added a group or repeater to them;
- or the change had been saved in a second language and was published together with the shared fields. That emptied the default language's values.

For an entry, saving and then publishing in the editor with "Publish" or "Publish changes" kept every value. For a Single it could empty them: see the note about saving a Single.

**How to find and restore lost values:** update first, then restore. Look for entries and Singles whose group or repeater texts are empty. In their history, the version saved before that publish still holds them. Restore that version, or copy the values from it, then publish. Where the history no longer goes back that far, the values have to be entered again.

**Publishes that were refused and now work:**

- Publishing from the list, by somebody who may only publish, or by any write that names the status alone, was refused with "must be a list" where an entry has a repeater.
- The first publish of an entry was refused over a required text inside a group or repeater, although it was filled in, when languages were chosen or a release published it.
