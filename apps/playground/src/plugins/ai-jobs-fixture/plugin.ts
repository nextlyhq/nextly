/**
 * A fixture plugin for the e2e suite: one admin page, at
 * `/admin/plugins/ai-jobs-fixture/images`, that draws what `@nextlyhq/plugin-ai`
 * offers a feature for an AI task over many entries, as a feature's own screen
 * would (e2e/tests/ai-bulk-jobs.spec.ts). It declares no task: the spec answers
 * the package's routes itself, so each state can be drawn and no model is asked.
 *
 * A test page, never a product one: registered only where the browser suite
 * runs its fixtures (`NEXTLY_E2E_STYLE_FIXTURE`). No tables, jobs, hooks or
 * menu entry.
 */
import { definePlugin } from "@nextlyhq/plugin-sdk";

import {
  AI_JOBS_PAGE,
  AI_JOBS_PAGE_COMPONENT,
  AI_JOBS_PLUGIN,
} from "./constants";

export const aiJobsFixturePlugin = definePlugin({
  name: AI_JOBS_PLUGIN,
  version: "0.0.0",
  nextly: "*",
  contributes: {
    admin: {
      pages: [{ path: AI_JOBS_PAGE, component: AI_JOBS_PAGE_COMPONENT }],
    },
  },
});
