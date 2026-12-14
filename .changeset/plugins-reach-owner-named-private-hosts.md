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
"@nextlyhq/storage-uploadthing": patch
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

A site can now let a plugin reach a model server it runs itself, such as Ollama or LM Studio on the same machine or the local network, in production. Name each address for the plugin in the Nextly config, under `security.pluginPrivateHosts`, as an exact host with an optional port (no port means port 80; name any other, 443 included), for example `{ "@acme/plugin-ai": ["localhost:11434", "192.168.1.20:1234"] }`. A named host may answer with a loopback or private address and may be reached over plain `http`. Every other private address stays refused as before, and a plugin can never add an address itself: the list is read from the site's config before any plugin runs, and it only adds to a plugin that declares outbound hosts in its manifest (an empty list is enough).

Wildcards, ranges and CIDR blocks are not accepted, and cloud metadata, link-local, carrier-NAT and unspecified addresses (`169.254.0.0/16`, `fe80::/10`, the AWS, Google Cloud and Oracle Cloud IPv6 metadata prefixes `fd00:ec2::/32`, `fd20:ce::/32` and `fd00:c1::/32`, `100.64.0.0/10`, `0.0.0.0`, `::`) are refused even when named, including a named hostname that resolves to one. An entry that is not accepted stops the start with an error naming it. A redirect reaches a named host only from a named host, so a public site cannot send a plugin's request into the local network, and every other hop is checked by the ordinary rules. One line in the start's log names the private hosts each plugin may reach, and a name that matches no plugin declaring outbound hosts is warned about.
