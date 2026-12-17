/**
 * The progress the SDK reports for a plugin's setup: what its setup route
 * answers, worked out from the plugin's own steps.
 */
import { describe, expect, it } from "vitest";

import { definePlugin, pluginSetupProgress, respondDoc } from "./index";
import type { PluginSetupProgress } from "./index";

/** A fixture plugin's setup checklist, as its own route would read it. */
const CHECKLIST = [
  { id: "site", done: true },
  { id: "patterns", done: true },
  { id: "shareImage", done: false },
  { id: "brand", done: false },
];

describe("a plugin's setup progress", () => {
  it("counts the steps done and the steps there are", () => {
    expect(pluginSetupProgress(CHECKLIST)).toEqual({ done: 2, total: 4 });
  });

  it("is done when every step is, and empty with no steps", () => {
    expect(
      pluginSetupProgress(CHECKLIST.map(step => ({ ...step, done: true })))
    ).toEqual({ done: 4, total: 4 });
    expect(pluginSetupProgress([])).toEqual({ done: 0, total: 0 });
  });

  it("counts only a step marked done as done", () => {
    // Read from stored state, a step whose mark is not `true` is not done.
    const steps = [{ done: true }, { done: "yes" as unknown as boolean }];
    expect(pluginSetupProgress(steps)).toEqual({ done: 1, total: 2 });
  });

  it("answers from a fixture plugin's setup route, which its definition names", async () => {
    const plugin = definePlugin({
      name: "@acme/x",
      version: "1.0.0",
      nextly: "*",
      admin: {
        setup: {
          page: "/admin/plugins/acme-x/overview",
          progress: "/setup-progress",
        },
      },
      contributes: {
        admin: {
          pages: [{ path: "overview", component: "@acme/x/admin#Overview" }],
        },
        routes: [
          {
            method: "GET",
            path: "/setup-progress",
            handler: () => respondDoc(pluginSetupProgress(CHECKLIST)),
          },
        ],
      },
    });
    const route = plugin.contributes?.routes?.find(
      declared => declared.path === plugin.admin?.setup?.progress
    );
    const response = await route?.handler(
      new Request("http://localhost/setup-progress"),
      {} as never
    );
    const body = (await response?.json()) as PluginSetupProgress;
    expect(body).toEqual({ done: 2, total: 4 });
  });
});
