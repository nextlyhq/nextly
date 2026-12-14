---
"nextly": patch
"create-nextly-app": patch
"@nextlyhq/admin": patch
"@nextlyhq/admin-css": patch
"@nextlyhq/blocks-engine": patch
"@nextlyhq/blocks-react": patch
"@nextlyhq/plugin-mcp": patch
"@nextlyhq/ui": patch
"@nextlyhq/adapter-drizzle": patch
"@nextlyhq/adapter-postgres": patch
"@nextlyhq/adapter-mysql": patch
"@nextlyhq/adapter-sqlite": patch
"@nextlyhq/storage-s3": patch
"@nextlyhq/storage-uploadthing": patch
"@nextlyhq/storage-vercel-blob": patch
"@nextlyhq/plugin-form-builder": patch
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
"@nextlyhq/plugin-accounts": patch
"@nextlyhq/plugin-commerce": patch
"@nextlyhq/mcp": patch
---

`npx create-nextly-app` on a terminal now asks its questions in four sections and shows every answer on one review screen before anything is made.

- The questions, each pre-answered so Enter makes a working project: the project name (`my-nextly-site`), how to start (Website, Blank or Plugin), where the site will run, the database and, for PostgreSQL or MySQL, the connection string, the features, the languages when "More than one language" is ticked, where uploaded images are kept, and the coding tools with their permission rules. A Plugin skips the site's questions. Answers given by flags or a preset are not asked again.
- Enter continues, Esc goes back and Tab skips to the review, on every question, the folder-not-empty question and the connection test's choices included. The languages list holds every two-letter language and narrows as you type: Enter ticks the highlighted match, Space ticks or unticks it, and English is the main language, with at least one more asked for.
- The connection string starts on a local address for the project, is masked as you type (user, password and query), and is tested before the next question. A dry run never offers to create a missing database.
- The review shows every answer with "Change", what was detected (the package manager you ran it with, and git, which is planned only outside an existing repository and says it is set up in a later release), and warnings for combinations that will break, such as SQLite on Vercel. "Change" asks that question again, then each question it affects. The review fits the terminal, scrolling and shortening lines rather than wrapping them.
- "Save as preset" saves every answer but the project name, never a connection string, to your Nextly settings folder, and says how to reuse it: `npx create-nextly-app --preset <name>`. The package manager and git are saved only when you chose them, so a teammate's machine detects its own.
- The default project folder is now `my-nextly-site`, for the name question and for `--yes`; it was `my-nextly-app`.
- SQLite is now described as "great on your own machine and on a single server; on Vercel, choose PostgreSQL".
- `--yes`, runs without a terminal, `--json` and adding Nextly to an existing Next.js app ask exactly as before. Creating the project is unchanged: a Website start is still made as a Blank project for now, and features, languages, image storage, git and permission rules chosen here are recorded in the plan, not yet set up.
