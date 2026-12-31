import { NextlyError } from "@nextlyhq/plugin-sdk";

import type { FolderRegister } from "../plugin-builder";
import type { AIRuntime } from "../runtime";

import { RUN_AUDIT_KINDS } from "./audit";
import { NEVER_SEND_AUDIT_KIND, neverSendRoutes } from "./routes";
import { siteOf, type PipelineSite } from "./site";

/** The site each runtime's plugin started in, read by the pipeline at a run. */
const started = new WeakMap<AIRuntime, PipelineSite>();

/**
 * The run pipeline: the request a task sends, the checks around it and the
 * result it hands on. Adds the never-send list's routes, the activity-log kind
 * a save of it writes and the one a result kept as a draft writes, and at start
 * keeps the site the pipeline reads content, the never-send list and password
 * fields from.
 */
export const registerPipeline: FolderRegister = (builder, runtime) => {
  builder.contribute({
    routes: neverSendRoutes(),
    audit: { kinds: [NEVER_SEND_AUDIT_KIND, ...RUN_AUDIT_KINDS] },
  });
  builder.onInit(ctx => {
    started.set(runtime, siteOf(ctx));
  });
};

/**
 * The site `runtime`'s plugin started in. A run comes only after the start,
 * so this holds; a run before it is refused rather than reading nothing.
 */
export function pipelineSiteOf(runtime: AIRuntime): PipelineSite {
  const site = started.get(runtime);
  if (site === undefined) {
    throw NextlyError.serviceUnavailable({
      publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
      logContext: { reason: "ai-pipeline-not-started" },
    });
  }
  return site;
}
