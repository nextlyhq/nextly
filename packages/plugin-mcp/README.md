# @nextlyhq/plugin-mcp

A [Model Context Protocol](https://modelcontextprotocol.io) endpoint for AI agents, for
[Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.
> This package is experimental: its tools, inputs and answers may change between alpha releases.

An experimental MCP plugin, off by default: an agent with an API key can read what its key may
read and where documents stand in review, and can submit a document for review. No tool
approves, publishes or changes content. A person reviews what an agent submits.

The endpoint serves five tools: `get_initial_context`, `get_workflow`, `get_review_state`,
`list_waiting_for_review` and `submit_for_review`. It offers no resources and no prompts.

A coding tool on your own machine gets nine tools through `nextly mcp`, as you. Seven only read:
`find_entries`, `get_entry` and `describe_collection` for content, `list_media` for the media
library, and `get_workflow`, `get_review_state` and `list_waiting_for_review` for review. Two save
drafts, `create_draft` and `update_draft`: nothing they do is live until a person publishes it, or a
release that is planned already does. In a project with the Page Builder there are six more, which
build draft pages: `list_blocks`, `get_block_schema`, `get_page`, `get_site_context`, `validate_page`
and `update_page`. See [`nextly mcp`](https://nextlyhq.com/docs/cli/mcp).

## Install

```bash
npm install --save-exact @nextlyhq/plugin-mcp@alpha @nextlyhq/plugin-sdk@alpha
```

Use the same version as your other Nextly packages. `@nextlyhq/plugin-sdk` is an optional peer
dependency that the endpoint needs and a new Nextly project does not have. A project that installs
this package only for a coding tool's `nextly mcp`, which loads its `./stdio` export, needs neither
the SDK nor the plugin in its config.

## Usage

Turn it on in your Nextly config:

```ts
import { mcpPlugin } from "@nextlyhq/plugin-mcp";
import { defineConfig } from "nextly/config";

export default defineConfig({
  plugins: [mcpPlugin({ enabled: true })],
});
```

A scaffolded project then answers at `https://<your-host>/admin/api/mcp`. Pass `path` to move it
within the Nextly route. Connect an agent with an API key:

```bash
export NEXTLY_API_KEY=...   # never paste the key into the command itself

curl https://cms.example.com/admin/api/mcp \
  -H "Authorization: Bearer $NEXTLY_API_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
```

The answer names the server and says it offers tools.

## Before you use it

- **Off by default.** While `enabled` is `false` the plugin adds no route at all. Turned on, it
  answers any client that reaches it with a valid credential, so turning it on is your decision.
- **An agent is bounded by its key.** The endpoint is authenticated like every other Nextly
  route: a signed-in session or an API key. A key is judged on the grants stamped on the key,
  not on the roles of whoever made it. A request with no credential gets `401`.
- **Hostnames.** A request addressed to a hostname you have not published gets `403`. This is
  the DNS-rebinding defence the protocol asks for. By default the endpoint answers on the
  hostname of `NEXT_PUBLIC_APP_URL`. Without it, it answers on the hostnames in
  `NEXTLY_ALLOWED_ORIGINS` and Vercel's own addresses for the deployment, and failing those on
  `localhost` only. Name them yourself with `allowedHosts`:

  ```ts
  mcpPlugin({
    enabled: true,
    allowedHosts: ["cms.example.com", "cms.staging.example.com"],
  });
  ```

  Each entry is reduced to its hostname, so `https://cms.example.com` and `cms.example.com:3000`
  are the same entry. IPv6 needs brackets: `[::1]`. `allowedHosts` replaces the default, so
  `localhost` is not kept, and a list that resolves to nothing refuses every request.

- **Protocol revisions.** The endpoint serves `2026-07-28`, `2025-11-25` and `2025-06-18`, with
  no session between requests. A `2026-07-28` client starts with `server/discover`; a 2025
  client with `initialize`, and one offering an older revision is offered `2025-11-25`. After
  `initialize`, a request without the `MCP-Protocol-Version` header gets `400`. `GET` and
  `DELETE` get `405`.
- **Limits.** A request body may be up to 4 MiB; a larger one gets `413`. One tool call's
  arguments may hold up to 10,000 array elements and object members, counted together at every
  depth. One credential may make 300 reads and 300 changes a minute, counted apart from the site's
  REST limit; past that a call answers `RATE_LIMITED`, with `Retry-After`. A person signed in with
  no key may send 1,200 `POST` requests a minute, refused ones included; past that a request answers
  `429`. `GET` and `DELETE` count against the site's REST limit.
- **AI apps signing in: not served yet.** The package holds parts of the OAuth sign-in to come: how
  an app is identified, apps added by hand, the record of connections, blocking an app, and the
  authorization server. A site gets none of it before sign-in is served, so the plugin adds no
  table and no migration to your database, and no address beside the endpoint. The MCP docs say how
  it will work, with the two route files (`@nextlyhq/plugin-mcp/next`) sign-in will need.

## Documentation

- [MCP plugin](https://nextlyhq.com/docs/plugins/mcp): each tool's input and answer, and what an
  agent cannot do
- [API keys](https://nextlyhq.com/docs/api-reference/rest-api#api-key-server-to-server)

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/plugin-sdk`](https://www.npmjs.com/package/@nextlyhq/plugin-sdk): the SDK this
  plugin is built on

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
