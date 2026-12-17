# @nextlyhq/telemetry

Internal usage-data client used by the Nextly installer, the `nextly` CLI and Nextly sites.

> Internal package. Not published to npm. Bundled into consumers by tsdown.

## What this is

A small client that posts usage events from `create-nextly-app`, the `nextly` CLI and a running Nextly site, each under a random ID. `src/usage/` holds the usage catalog: every event and property the installer, the CLI and a running site may send, and the rules for when each stays off. The installer has sent through it since 0.0.2-alpha.86, and the CLI and sites since 0.0.2-alpha.88. Earlier releases of the CLI, and the installer before 0.0.2-alpha.86, sent through an earlier client that is no longer in this package; its code is at the `v0.0.2-alpha.87` tag.

What is sent, what is never sent, and every way to turn it off are stated once, at [`nextlyhq.com/docs/telemetry`](https://nextlyhq.com/docs/telemetry) (`docs/telemetry.mdx`). Its generated parts (the events and their properties, the agent names, the CI, deploy-build and test-runner variables, the instructions sent to PostHog and the version numbers) are rendered from the usage catalog and checked against it in CI by `pnpm check:telemetry-docs`; the rest of the page, including what earlier releases sent, is written by hand. The root README and the `create-nextly-app` README carry a short version of the same words, and the `nextly` CLI's notice in `packages/nextly/src/cli/usage-data/notice.ts` repeats the page's never-sent sentence.

## Used by

- `nextly`
- `create-nextly-app`

## Development

See the [root README](../../README.md) and [CONTRIBUTING.md](../../CONTRIBUTING.md).
