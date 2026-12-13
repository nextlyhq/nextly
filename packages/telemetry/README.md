# @nextlyhq/telemetry

Internal telemetry client used by the Nextly CLIs.

> Internal package. Not published to npm. Bundled into consumers by tsdown.

## What this is

A small client that posts usage events, under a random ID, from `create-nextly-app` and the `nextly` CLI. `src/usage/` holds the usage catalog: every event and property the installer, the CLI and a running site may send, and the rules for when each stays off. The installer has sent through it since 0.0.2-alpha.86. The `nextly` CLI, in releases up to now, sends through the earlier client those releases carry at the package root.

What is sent, what is never sent, and every way to turn it off are stated once, at [`nextlyhq.com/docs/telemetry`](https://nextlyhq.com/docs/telemetry) (`docs/telemetry.mdx`). Its "Still to come" lists are generated from the usage catalog and checked against it in CI by `pnpm check:telemetry-docs`; the part on what releases up to now send is written by hand. The root README and the `create-nextly-app` README carry a short version of the same words, and the `nextly` CLI's notice in `packages/nextly/src/cli/usage-data/notice.ts` repeats the page's never-sent sentence.

## Used by

- `nextly`
- `create-nextly-app`

## Development

See the [root README](../../README.md) and [CONTRIBUTING.md](../../CONTRIBUTING.md).
