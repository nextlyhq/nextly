/**
 * The development note that says, once at start-up, which plugins' items the
 * person's menu moved to Help: the menu draws the first two, in plugin order,
 * and the rest are offered in the rail's Help menu and the command palette.
 * The note names exactly the items the admin moves, so it orders them as the
 * admin does (the host's order, then the plugin's, then as registered) and
 * counts only the items the admin draws at all.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Logger } from "../shared/types";

import { reportUserMenuOverflow } from "./header-item";
import type { PluginDefinition } from "./plugin-context";

/** A plugin that places a well-formed item in the person's menu. */
function menuPlugin(
  name: string,
  label: string,
  extra: Record<string, unknown> = {}
): PluginDefinition {
  return {
    name,
    version: "1.0.0",
    nextly: "*",
    contributes: {
      admin: {
        header: { place: "menu", item: { label, icon: "Puzzle", to: "/x" } },
      },
    },
    ...extra,
  } as unknown as PluginDefinition;
}

const warn = vi.fn();
const logger = { warn } as unknown as Logger;

afterEach(() => {
  warn.mockReset();
  vi.unstubAllEnvs();
});

describe("the note on plugins' items moved from the person's menu to Help", () => {
  it("names, once, every item past the first two, in plugin order", () => {
    vi.stubEnv("NODE_ENV", "development");
    reportUserMenuOverflow(
      [
        menuPlugin("@acme/a", "Support desk"),
        menuPlugin("@acme/b", "Status page"),
        menuPlugin("@acme/c", "Back up now"),
        menuPlugin("@acme/d", "Sync now"),
      ],
      undefined,
      logger
    );
    expect(warn).toHaveBeenCalledTimes(1);
    const [message, context] = warn.mock.calls[0];
    expect(message).toContain('"Back up now" (@acme/c), "Sync now" (@acme/d)');
    expect(message).not.toContain("Support desk");
    expect(message).not.toContain("Status page");
    expect(context).toEqual({ kind: "plugin-user-menu-items-moved-to-help" });
  });

  it("says nothing while two or fewer are placed", () => {
    vi.stubEnv("NODE_ENV", "development");
    reportUserMenuOverflow(
      [menuPlugin("@acme/a", "One"), menuPlugin("@acme/b", "Two")],
      undefined,
      logger
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("orders by the host's order, then the plugin's, then as registered", () => {
    vi.stubEnv("NODE_ENV", "development");
    reportUserMenuOverflow(
      [
        menuPlugin("@acme/a", "First registered"),
        menuPlugin("@acme/b", "Plugin order 5", { admin: { order: 5 } }),
        menuPlugin("@acme/c", "Host order 1"),
      ],
      { "acme-c": { order: 1 } },
      logger
    );
    expect(String(warn.mock.calls[0][0])).toContain(
      '"First registered" (@acme/a)'
    );
    expect(String(warn.mock.calls[0][0])).not.toContain("Host order 1");
  });

  it("counts only items the admin draws: enabled and well formed", () => {
    vi.stubEnv("NODE_ENV", "development");
    const malformed = {
      ...menuPlugin("@acme/bad", "Bad"),
      contributes: {
        admin: { header: { place: "menu", item: { label: "Bad" } } },
      },
    } as unknown as PluginDefinition;
    reportUserMenuOverflow(
      [
        menuPlugin("@acme/a", "One"),
        menuPlugin("@acme/off", "Off", { enabled: false }),
        malformed,
        menuPlugin("@acme/b", "Two"),
      ],
      undefined,
      logger
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("is silent outside development", () => {
    vi.stubEnv("NODE_ENV", "production");
    reportUserMenuOverflow(
      [
        menuPlugin("@acme/a", "One"),
        menuPlugin("@acme/b", "Two"),
        menuPlugin("@acme/c", "Three"),
      ],
      undefined,
      logger
    );
    expect(warn).not.toHaveBeenCalled();
  });
});
