# @nextlyhq/plugin-ai

AI for a Nextly site: the providers it may call, which model serves each role,
and the permissions that say who may use AI. Added with one entry in the Nextly
config's `plugins`; a site without it has no AI at all.

**Status:** experimental. Published to npm with the Nextly release, and
`@experimental` throughout: its exports may change between alpha releases.

## Install

```bash
pnpm add @nextlyhq/plugin-ai
```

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
        writer: { provider: "openai", model: "gpt-5" },
      },
    }),
  ],
});
```

Then run `nextly migrate`: the package's tables arrive with it.

## Providers

OpenAI, Anthropic, Google, Mistral, Azure OpenAI (by `resourceName` or
`baseURL`), Amazon Bedrock (by `region` or `baseURL`), Vercel AI Gateway, and
any service speaking OpenAI's API at an address you give
(`openai-compatible`: Ollama, LM Studio, OpenRouter and others).

Several providers can serve one site, each role (`fast`, `writer`, `vision`,
`embedding`, `image`) mapped to one provider's model. Requests go only to the
providers listed: the package declares their hosts as its outbound hosts, and
every request goes through Nextly's plugin transport, which reaches no other
host, follows a redirect only to one of them, and refuses an address inside
your network; a refused request fails naming the provider and its address.
Give an address by its host name, not an IP address, with no user name,
password or query in it. A cloud provider's `baseURL` must be `https`.

A model you run yourself (Ollama, LM Studio) works while the site runs in
development: give it as `http://localhost:<port>/v1`. In production it's an
address inside your network, so it's refused until you name that host and port
for `@nextlyhq/plugin-ai` under `security.pluginPrivateHosts` in your config
(see Nextly's plugin security docs). Bedrock regions outside
AWS's standard partition, such as `cn-north-1`, aren't supported.

In this version a plugin's AI task can't run yet: its run is refused, saying
the task pipeline isn't in place, and no model is asked.

## Keys

Each provider's key is read from its usual environment variable
(`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`,
`MISTRAL_API_KEY`, `AZURE_API_KEY`, `AI_GATEWAY_API_KEY`; for Bedrock,
`AWS_BEARER_TOKEN_BEDROCK` or `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and
`AWS_SESSION_TOKEN`, with `AWS_REGION` when a `baseURL` is given without a
`region`), or from the one its `apiKeyEnv` names, which can't be one of the
site's own secrets. A key is never written in the config. A variable that is
unset or empty refuses the run before any request, rather than the provider
looking for a key anywhere else.

## Permissions

The package registers three permissions: "Use AI" (`use-ai`), "Run bulk AI
jobs" (`run-bulk-ai-jobs`) and "Manage AI settings" (`manage-ai-settings`). A
site without the package has none of them. Removing the package keeps its
tables and rows.

## Turning AI off

`NEXTLY_AI=off` where the site is deployed, or `ai: "off"` in the Nextly
config, turns AI off for the site. The site still starts, and this package
stays quiet: none of its start-up or request code runs, it makes no request,
and its settings and tables are kept for when AI is turned back on.

## Related packages

- [`nextly`](../nextly) — the core whose AI contract this package answers
- [`@nextlyhq/plugin-sdk`](../plugin-sdk) — the SDK plugins declare AI tasks with

## License

MIT © Nextly
