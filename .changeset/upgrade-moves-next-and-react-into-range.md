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

`nextly upgrade` now moves Next.js and React into the range the new release needs. A release declares the Next.js, React and React DOM it runs on, and refuses to start outside them. Until now the upgrade moved only the Nextly packages, so a project could be left on a Next.js the new release refuses, and the next `nextly migrate` failed. The upgrade now reads the chosen release's ranges from the registry. It moves each of `next`, `react` and `react-dom` that is installed outside its range to the newest version inside it, in the same install. It keeps a `^` or `~` the old declaration had, lists the move in `--dry-run`, and puts it back with the rest if the install fails. Running `nextly upgrade` again on a project already at the release moves just those packages. Where the registry can't be read, or a package isn't declared as a registry version in this `package.json`, the upgrade leaves it alone and says which range to install.

A command stopped by a configuration or internal error now says what to change. `nextly migrate` printed only "onMigrate failed: Server configuration error." when a plugin's after-migrate step could not start. That covers a Next.js outside nextly's range, where nothing said which version to install. The same went for any command ending on such an error. The message now gives the error's own explanation and its underlying cause, in the terminal and in `--json`. That text is redacted first: passwords in database addresses, tokens, and values named like secrets are removed, and paths under the home folder are shortened to `~`. Messages sent to visitors and API callers are unchanged.
