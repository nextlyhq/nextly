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

`nextly sites add <name> <url>`, `nextly sites list` and `nextly sites remove <name>` save the live sites a project works with, by name, in `nextly.sites.json` at the project's root, a file the team commits (@experimental).

- `sites add` first reads the site's discovery document, which checks that the address is a Nextly site whose AI access is on and that it speaks a command protocol version this command line does. It then saves the name, the address and the site's sign-in issuer, and nothing secret: a sign-in stays each person's own, in their system keychain. A name already saved is refused, and `--dry-run` calls no site.
- Where the site's AI access is Off, it says "AI access is off on example.com: an owner turns it on in Settings › AI › Access" and saves nothing.
- `sites list` prints the saved sites (`--json` for one document); `sites remove` removes one, and signs out of nothing.

Each site now publishes a discovery document at `GET /api/command/discovery`, beside its command door and, like the door, 404 while AI access is Off (@experimental). It names the site's Nextly version, the command protocol versions it serves, its sign-in issuer and ways to sign in, each operation its command door offers with its risk level and whether it runs in the background, and the door's limits. It needs no token and holds nothing about any person.

Every call to the command door now names its protocol version in a `Nextly-Protocol-Version` header (@experimental). A site serves its current version and the one before it; a call naming another, or none, is refused with `400 PROTOCOL_VERSION_UNSUPPORTED`, naming the versions served (`data.served`) and whether to upgrade the command line or the site. A call whose body declares more than the door's 1 MiB limit is refused with `413 PAYLOAD_TOO_LARGE` before it is read.

A command built from the operation list can now take some of its input as words after its own (`positional` on an operation's declaration, @experimental), as `sites add <name> <url>` does.
