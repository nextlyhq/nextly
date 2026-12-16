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
        writer: { provider: "openai", model: "gpt-6.2-sol" },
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

Several providers can serve one site. A task asks for a role (`fast`,
`writer`, `vision`, `embedding`, `image`), never a model, and each role is
mapped to one provider's model: in the config's `roles`, which wins and is
shown as "set in config", or in the AI settings. Setting a provider up
proposes a model for each role from a dated list the package ships, read from
each provider's own documentation (`src/roles/model-list.ts`); a model the
list knows can't do a role's work is refused with the reason, and one it
doesn't know is allowed and shown as untested. A role may name a `fallback`
on another provider, asked only when the first can't be reached or fails in a
way worth retrying (408, 409, 429 or 5xx), never when it refuses the key or
the request; there is none by default.

Requests go only to the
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

## Runs

Every run of an AI task goes through one pipeline: the task's instructions in
one part of the request and the site's content, as data, in another; only the
fields the task declares, never passwords, keys, tokens, people's email
addresses, form submissions or fields on the site's never-send list
(`GET`/`PUT /never-send`); no tools; a time limit on each try with at most
two retries, inside one deadline for the whole call; and the answer handed
back for Nextly to check against the task's shape. A task's run needs the
same version of `nextly`, which describes the task with each run. Streaming a
task's text isn't available yet. See the AI docs' "How an AI run works".

## Keys

A provider's key comes from the server first: its usual environment variable
(`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`,
`MISTRAL_API_KEY`, `AZURE_API_KEY`, `AI_GATEWAY_API_KEY`; for Bedrock,
`AWS_BEARER_TOKEN_BEDROCK` or `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and
`AWS_SESSION_TOKEN`, with `AWS_REGION` when a `baseURL` is given without a
`region`), or the one its `apiKeyEnv` names, which can't be one of the site's
own secrets. A key is never written in the config.

A key can instead be saved in the AI settings, encrypted under the site's
secret, `NEXTLY_SECRET`: saving is refused without it, and `storedKeys: false`
in `ai(...)` turns saving off: a key sent to be saved from the AI settings or
the API is refused (a command-line way to save one, when it comes, goes
through the same service and the same rules). The server's key wins over a
saved one. A saved key is never returned
by any route or error, only where it comes from and its last four
characters; it is never logged, never in an export, backup or copy to another
site, and never handed to a task or another plugin. A saved key is bound
to its provider's id, kind and address, so it opens for no other provider;
if `NEXTLY_SECRET` changes, or the config points the provider elsewhere, a
saved key can't be read and has to be entered again. Saving,
replacing and removing a key are in the activity log, without the key.

The AI settings routes, each asking for "Manage AI settings", answer under
`/admin/api/plugins/@nextlyhq/plugin-ai`: `GET /settings`,
`PUT`/`DELETE /keys/:provider` (`DELETE` also removes a key left by a
provider the config no longer lists, which `GET /settings` lists as
`unusedKeys`), `PUT`/`DELETE /roles/:role` and `GET`/`PUT /never-send`.

A provider whose key is nowhere refuses the run before any request, rather
than the provider looking for a key anywhere else.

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
