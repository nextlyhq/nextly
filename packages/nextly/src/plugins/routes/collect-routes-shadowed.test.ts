/**
 * A root route core always answers first is collected, and warned of once: a root route is asked
 * only where the general router declines the path, and a core operation whose path covers the
 * route's (`/collections/:collectionName/entries` covers `/collections/special/entries`) answers
 * every request it would. A route core declines some requests of is not warned of.
 *
 * What separates a correct warning from a plausible broken one: a check of exact paths only,
 * which says nothing of a word core reads as a value; a check of the operation rows alone, which
 * says nothing of the general router's branches that have none (`/roles`); one word asked in a
 * value's place, which says nothing of the words a branch declines (`/webhooks/drain` declines a
 * PATCH); and a warning repeated each time the routes are collected.
 *
 * A root route at an address core's health check holds, on the site's public API alone, is
 * reached, and warned of as one the document cannot list.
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

function plugin(
  path: string,
  method: "GET" | "PATCH" = "GET"
): PluginDefinition {
  return {
    name: "acme",
    version: "1.0.0",
    nextly: ">=0.0.1",
    contributes: {
      routes: [{ method, path, mount: "root", public: true, handler }],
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
    // `/roles` has no operation rows: the router's own roles branch answers it.
    collectPluginRoutes([plugin("/roles")]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls[0])).toContain(
      "GET /roles, which core answers first"
    );
  });

  it("is not warned of where a value takes words the router's branch declines", () => {
    // `/webhooks/drain` and `/webhooks/event-types` decline a PATCH, which this route then takes.
    collectPluginRoutes([plugin("/webhooks/:id", "PATCH")]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("is warned of as one the document cannot list where core holds its address on another mount", () => {
    collectPluginRoutes([plugin("/health")]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatchObject({
      kind: "plugin-route-unlisted",
    });
    expect(JSON.stringify(warn.mock.calls[0])).toContain(
      "GET /health, which the REST API's document cannot list"
    );
  });

  it("is not warned of where core declines some of its requests", () => {
    collectPluginRoutes([plugin("/collections/:x/stats")]);
    expect(warn).not.toHaveBeenCalled();
  });
});
