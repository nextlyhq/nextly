---
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/builder": patch
"@nextlyhq/eslint-config": patch
"@nextlyhq/eslint-plugin": patch
"@nextlyhq/mcp": patch
"@nextlyhq/module-specifiers": patch
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/plugin-form-builder": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/plugin-page-builder": patch
"@nextlyhq/plugin-sdk": patch
"@nextlyhq/plugin-seo": patch
"@nextlyhq/prettier-config": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/telemetry": patch
"@nextlyhq/tsconfig": patch
"@nextlyhq/ui": patch
"create-nextly-app": patch
"nextly": patch
---

The Forms builder's field list draws each field with the same row as the Schema Builder.

- Each row shows the type box with its short mark, the label, and the type and name under it. The types only a form offers have marks of their own: "FILE", "TEL", "URL", "TIME", "HID" and "OK" (consent).
- Forms keeps its own badges, as pills: Required, a width below full ("50%", which a screen reader hears as "half width"), a condition ("Shown if…" or "Hidden if…") and a default value. It also keeps its own actions: Move up and Move down, Duplicate and Delete. A width changed in the settings shows on the row at once.
- New in `@nextlyhq/plugin-sdk/admin`, `@experimental` until every built-in field list uses them:
  - `FieldListRow`, the row;
  - `FieldListBadge` and `FieldTypeMark`, its badge and type box alone;
  - `widthBadge`, the width badge for a field below full width;
  - the types `FieldListRowBadge`, `FieldListRowProps` and `WidthBadge`.

  A plugin's own field list can draw with them and read like every other.
