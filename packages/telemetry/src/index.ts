// @nextlyhq/telemetry: the usage-data catalog, the off rules for the tools
// and for sites, agent detection, the machine's own setting and the sessions
// that send. Used by `create-nextly-app`, the `nextly` CLI and a running site.

export type { ClassifyScope, ErrorCode } from "./classify-error.js";
export { classifyError } from "./classify-error.js";

/**
 * The usage-data catalog, guards, agent detection and sender that the
 * installer, the CLI and sites send through.
 *
 * @experimental
 */
export * from "./usage/index.js";
