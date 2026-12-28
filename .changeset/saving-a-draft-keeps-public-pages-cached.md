---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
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
"@nextlyhq/plugin-ai": patch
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

Saving a draft no longer makes the next visitor wait for public pages to be built again.

**Who is affected:** an app that caches a read which returns drafts too (a list for its own team, say) and tags it only with `nextlyTags("posts")`. That read no longer refreshes when a draft is saved. Reads that return only published entries need no change.

**What to add:** a tag of the collection's own for that read, which every save still expires:

```ts
// the collection's config
revalidate: { tags: ["posts-with-drafts"] },

// the read
tags: [...nextlyTags("posts"), "posts-with-drafts"],
```

Before, every save expired the collection's tag, so each page carrying it was thrown away, though a draft changes nothing a visitor can see. Now a save of an entry that no visitor can read, before it or after it, expires only the entry's own id and address tags and the collection's `revalidate.tags`. Publishing, unpublishing, and saving or deleting a published entry expire the collection's tag as before. So does a save of an entry published in any of its languages, one a due release already shows, one with a status Nextly doesn't know, and any save in a collection without drafts.
