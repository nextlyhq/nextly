/**
 * A development start says, once, which collections and Singles the code
 * still groups with the deprecated `admin.sidebarGroup`, and names each one
 * whose `group` names a different group: through the start's own tasks
 * (`runPostInitTasks`), reading the configuration and the site's custom
 * groups from the services it registered. A production start says nothing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const services = vi.hoisted(() => ({ map: new Map<string, unknown>() }));
vi.mock("../../di/service-access", () => ({
  getService: (name: string) => {
    if (!services.map.has(name)) throw new Error(`${name} is not registered`);
    return services.map.get(name);
  },
}));

import { runPostInitTasks } from "../post-init-tasks";

/** Registers the services the notes read, and returns the logger's warnings. */
function startWith(): string[] {
  const warnings: string[] = [];
  services.map.set("config", {
    collections: [
      { slug: "posts", admin: { group: "Marketing", sidebarGroup: "blog" } },
      { slug: "pages", admin: { group: "Site" } },
    ],
    singles: [{ slug: "footer", admin: { sidebarGroup: "blog" } }],
  });
  services.map.set("generalSettingsService", {
    getSettings: async () => ({}),
    getCustomSidebarGroups: () => [{ slug: "blog", name: "Blog & News" }],
  });
  services.map.set("logger", {
    warn: (message: string) => warnings.push(message),
    info: () => {},
  });
  return warnings;
}

describe("the start's notes on the Content menu group", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    services.map.clear();
  });

  it("says once at a development start which items still set sidebarGroup, and names a conflict", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const warnings = startWith();

    await runPostInitTasks();

    const notes = warnings.filter(message => message.includes("sidebarGroup"));
    expect(notes).toHaveLength(2);
    expect(
      notes.filter(message => message.includes("is deprecated in favor of"))
    ).toEqual([expect.stringContaining('collection "posts", Single "footer"')]);
    expect(notes[1]).toContain(
      'The collection "posts" sets admin.group "Marketing" and admin.sidebarGroup "blog"'
    );
  });

  it("says nothing at a production start", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const warnings = startWith();

    await runPostInitTasks();

    expect(
      warnings.filter(message => message.includes("sidebarGroup"))
    ).toEqual([]);
  });
});
