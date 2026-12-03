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
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/mcp": patch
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

Nextly can now find, before anything is written, the values a target database cannot store exactly. It is what an import's plan will use to move content between PostgreSQL, MySQL and SQLite without changing a value silently.

- **An error** is a value the database would refuse or store as something else:
  - a date outside the column's range: a MySQL `timestamp` holds 1970-01-01 00:00:01 to 2038-01-19 03:14:07 UTC, and a PostgreSQL `timestamp` gives back as written only the years 0100 to 9999;
  - a whole number outside its column's range, which depends on the column's width and on whether it is unsigned;
  - a decimal larger than its column's digits allow, or a negative one in an unsigned column;
  - text longer than its column (MySQL's `varchar(255)` and its 65,535-byte `text`);
  - text with a character the column's MySQL character set does not have;
  - half a surrogate pair standing alone in text, which no database stores;
  - a NUL character on PostgreSQL;
  - JSON the database's own reader refuses: on PostgreSQL, a NUL or half a surrogate pair; on MySQL, half a surrogate pair, or nesting more than 100 arrays or objects deep.
- **A warning** is a value stored with less precision:
  - milliseconds dropped: SQLite cuts a date to whole seconds, and a MySQL `timestamp` rounds to them, or cuts them where the server truncates fractions;
  - decimal places rounded, or a fraction rounded into a MySQL integer column;
  - a decimal with more digits than Nextly reads back.
- The checks follow the column the target database actually has, so a float field that an older table holds as `decimal(10,2)` is checked as that decimal.
- An entry with an error is not applied unless the person chooses to skip such entries. Each skipped entry is listed with its reasons, and every warning on what is applied stays in the result.

Nothing uses these checks yet: `nextly data import` will, when it ships.
