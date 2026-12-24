/**
 * A root route core always answers first is collected, and warned of once: a root route is asked
 * only where the general router declines the path, and a core operation whose path covers the
 * route's (`/collections/:collectionName/entries` covers `/collections/special/entries`) answers
 * every request it would. A route core declines some requests of is not warned of.
 *
 * What separates a correct warning from a plausible broken one: a check of exact paths only,
 * which says nothing of a word core reads as a value; a check of the operation rows alone, which
 * says nothing of the general router's branches that have none (`/roles`); and a warning repeated
 * each time the routes are collected.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../../observability/logger", () => ({
  getNextlyLogger: () => ({
    warn,
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import type { PluginDefinition } from "../plugin-context";

import { collectPluginRoutes } from "./collect-routes";

const handler = () => new Response("ok");

function plugin(path: string): PluginDefinition {
  return {
    name: "acme",
    version: "1.0.0",
    nextly: ">=0.0.1",
    contributes: {
      routes: [{ method: "GET", path, mount: "root", public: true, handler }],
    },
  } as PluginDefinition;
}

afterEach(() => {
  warn.mockClear();
});

describe("a root route core answers first", () => {
  it("is warned of once, however often the routes are collected", () => {
    collectPluginRoutes([plugin("/collections/special/entries")]);
    collectPluginRoutes([plugin("/collections/special/entries")]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls[0])).toContain(
      "GET /collections/special/entries"
    );
  });

  it("is warned of where the general router answers it from a branch the operations do not list", () => {
    // `/roles` has no operation rows: the router's own roles branch answers every role's id.
    collectPluginRoutes([plugin("/roles/:roleId")]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls[0])).toContain(
      "GET /roles/:roleId, which core answers first"
    );
  });

  it("is not warned of where core declines some of its requests", () => {
    collectPluginRoutes([plugin("/collections/:x/stats")]);
    expect(warn).not.toHaveBeenCalled();
  });
});
