# @nextlyhq/plugin-ai

The AI providers, model roles and AI permissions for a site, for
[Nextly](https://nextlyhq.com).

> [!IMPORTANT]
> Nextly is in alpha. APIs may change before 1.0. Pin exact versions in production.
> This package is experimental: its options and exports may change between alpha releases.

A Nextly site has no AI until you add this package. It holds the providers your site may call,
which model serves each kind of work, and the permissions that decide who may use AI. It adds no
AI feature by itself: plugins that offer one declare AI tasks, and this package makes the calls,
so your keys and your spending stay in one place.

## Install

```bash
nextly plugins add @nextlyhq/plugin-ai
```

This adds `ai()` to your config with no provider yet: the site starts, and AI stays off until you
name a provider as below. `--option provider=openai` names one as you add it, writing
`ai({ provider: "openai" })`, short for `ai({ providers: [{ kind: "openai" }] })`; it takes
`openai`, `anthropic`, `google`, `mistral` or `gateway`. To install by hand instead:

```bash
npm install --save-exact @nextlyhq/plugin-ai@alpha @nextlyhq/plugin-sdk@alpha
```

Use the same version as your other Nextly packages. `@nextlyhq/plugin-sdk` is a peer dependency
that a new Nextly project does not have.

## Usage

Add it to `plugins` in your Nextly config:

```ts
import { ai } from "@nextlyhq/plugin-ai";
import { defineConfig } from "nextly/config";

export default defineConfig({
  plugins: [
    ai({
      providers: [
        { kind: "openai" },
        {
          kind: "openai-compatible",
          id: "ollama",
          baseURL: "http://localhost:11434/v1",
        },
      ],
      roles: {
        fast: { provider: "ollama", model: "llama3.2" },
        writer: { provider: "openai", model: "gpt-6.2-sol" },
      },
    }),
  ],
});
```

Then run `nextly migrate` to create the package's tables. The OpenAI key is read from
`OPENAI_API_KEY` on the server.

Providers: OpenAI, Anthropic, Google, Mistral, Azure OpenAI, Amazon Bedrock, Vercel AI Gateway,
and any service that speaks OpenAI's API (`openai-compatible`: Ollama, LM Studio, OpenRouter and
others). A task asks for a role (`fast`, `writer`, `vision`, `embedding` or `image`), never a
model, and each role names one provider's model.

## Before you use it

- **Keys stay out of the config.** A key comes from the provider's usual environment variable,
  or one you name with `apiKeyEnv`. A key can instead be saved through the AI settings routes,
  encrypted under `NEXTLY_SECRET`; `storedKeys: false` turns saving off. No route returns a saved
  key, only its last four characters.
- **Requests go only to the providers you list**, through Nextly's plugin transport, which
  refuses an address inside your network. A model you run yourself works at
  `http://localhost:<port>/v1` in development; in production, name its host and port under
  `security.pluginPrivateHosts`. A cloud provider's `baseURL` must be `https`.
- **No fallback by default.** A role can name a `fallback` on another provider, which then also
  receives your content.
- **Permissions.** The package adds "Use AI", "Run bulk AI jobs" and "Manage AI settings". At
  first, Admin, Editor and Author may use AI, and only Admin holds the other two.
- **Settings are API routes.** In this release the AI settings are routes under
  `/admin/api/plugins/@nextlyhq/plugin-ai`, each asking for "Manage AI settings". There is no
  admin screen for them.
- **What this release cannot do:** stream a task's text, save a result as a suggestion or a
  draft, send an image to a model, or read fields of the `users` collection. Models get no
  tools. Bedrock regions outside AWS's standard partition, such as `cn-north-1`, aren't
  supported.
- **Turning AI off.** `NEXTLY_AI=off` where the site runs, or `ai: "off"` in the config, turns AI
  off. The site still starts, the package makes no request, and its settings and tables are kept.
- **Removing the package** keeps its tables and rows.

## Documentation

- [AI](https://nextlyhq.com/docs/ai): providers, roles, keys, settings routes and permissions
- [How an AI run works](https://nextlyhq.com/docs/ai/runs): what a model is sent and never sent,
  time limits and errors
- [AI tasks](https://nextlyhq.com/docs/plugins/ai-tasks): declaring an AI feature in a plugin

## Related packages

- [`nextly`](https://www.npmjs.com/package/nextly): the CMS core
- [`@nextlyhq/plugin-sdk`](https://www.npmjs.com/package/@nextlyhq/plugin-sdk): the SDK plugins
  declare AI tasks with

## License

[MIT](https://github.com/nextlyhq/nextly/blob/main/LICENSE.md). Part of
[Nextly](https://github.com/nextlyhq/nextly): [Discussions](https://github.com/nextlyhq/nextly/discussions) ·
[Contributing](https://github.com/nextlyhq/nextly/blob/main/CONTRIBUTING.md)
