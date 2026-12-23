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

New addresses keep the title's own letters. A title in Urdu, Arabic, Chinese or with accents makes an address in its own script (`ہمارے بارے میں` gives `/ہمارے-بارے-میں`, `Café & menu` gives `/café-menu`) instead of `page`, `page-2` or an `entry-…` token, in the admin's entry form, the Page Builder, the `auto-slug` hook and the server alike. Saved addresses never change by themselves.

- **The rule:** composed (NFC) and lowercased where the script has case; the letters, numbers and marks of every script kept; zero-width joiners kept only where Unicode's identifier rules allow; other runs one hyphen; at most 200 characters and 512 bytes per part, cut at a whole character, a `-2` suffix included. `slugify` from `nextly` and `nextly/slugify` now makes this rule by default, and takes `{ letters: "latin" }` for the earlier one and `{ fallback }` for a word to use when nothing is left. `slugify`, `slugWithin`, `SLUG_SEGMENT_MAX_BYTES` and the option types are also published from `@nextlyhq/plugin-sdk/routing` (@experimental) for plugins. New in `nextly/slugify`: `slugPart` (a typed address part), `slugWithSuffix`, `slugWithin`, `foldAddress`, `SLUG_SEGMENT_MAX_GRAPHEMES`, `SLUG_SEGMENT_MAX_BYTES` and `SLUG_SEGMENT_MAX_LENGTH`.
- **Typed addresses:** `slugAsStored` from `nextly` (@experimental) keeps every script's letters too, with `_` and `-`, so an address typed in Urdu or Chinese is stored as typed (lowercased and composed); every address stored under the earlier rule reads back unchanged. The Page Builder's pattern and component identifiers keep the Latin-only rule, as they are not addresses.
- **Saved addresses:** a save that sends an entry's address back unchanged keeps it exactly as stored, capitals and `_` included, and the entry form stops following the title once the entry is first saved (it used to follow until publishing). The entry form makes an address by the collection's own letters (a collection's metadata now states `slugLetters`), and no longer checks the slug against its own `a`-to-`z` pattern: the server's rule is the one check.
- **New collection options (@experimental):** `db.slugLetters: "latin"` keeps the earlier rule (`a` to `z`, `0` to `9`, accents dropped) for a collection's new addresses, and `slugLettersOf(collection)` (from `nextly` and `@nextlyhq/plugin-sdk`) reads it, so a plugin making an address follows the collection's rule. `db.slugFallback` names the address an entry with nothing to make one from gets, numbered when taken (`page`, `page-2`). The Page Builder's pages use `page`.
- **MySQL:** a collection's `slug` column now compares byte for byte (`utf8mb4_bin`), as PostgreSQL and SQLite compare text, so `café` and `cafe`, or `About` and `about`, are two addresses. New tables, translations tables included, are created that way; on an existing database the next schema apply, or the next `nextly migrate:create`, changes the column's collation without touching any stored value.
- **Lookups:** the content route reads an address as asked, then as the rule spells it, so `/About` still reaches `/about` and a decomposed accent reaches the composed address, on every database.
- **One spelling in URLs:** links, canonical tags, preview links, public addresses, redirects and the SEO plugin's sitemap write each address part as stored, percent-encoded as UTF-8, by one function, `addressSegment` and `addressSegments` from `nextly/route-path`, `nextly/runtime` and `@nextlyhq/plugin-sdk/routing` (@experimental). A canonical typed in the SEO tab is written the same way.
