/**
 * The exported `nextly` object reaches each notices call through its own
 * hand-listed `notices` delegate, so a call added to the namespace is missing
 * from `import { nextly } from "nextly"` until it is delegated too. This holds
 * the delegate to every call the namespace makes.
 */
import { afterEach, describe, expect, it } from "vitest";

import { container } from "../../di/container";
import { createNoticesNamespace } from "../namespaces/notices";
import { nextly } from "../nextly";

describe("the exported nextly.notices delegate", () => {
  it("offers every call the notices namespace has, nested ones included", () => {
    /** Every call's path, `settings.get` for one in a group. */
    const callsOf = (value: object, prefix = ""): string[] =>
      Object.entries(value).flatMap(([name, entry]) =>
        typeof entry === "function"
          ? [`${prefix}${name}`]
          : typeof entry === "object" && entry !== null
            ? callsOf(entry, `${prefix}${name}.`)
            : []
      );
    const calls = callsOf(createNoticesNamespace());
    // The namespace was read, groups included: an empty list would pass as a
    // clean one.
    expect(calls).toContain("markRead");
    expect(calls).toContain("settings.update");
    expect(callsOf(nextly.notices).sort()).toEqual([...calls].sort());
  });
});

describe("the notices settings read", () => {
  afterEach(() => container.clear());

  it("answers in the list envelope every Direct API list uses", async () => {
    const row = { kind: "test.assigned", inApp: true, email: false };
    container.registerSingleton("noticesService", () => ({
      settingsOf: async () => [row],
    }));
    const answer = await createNoticesNamespace().settings.get({
      userId: "alice",
    });
    expect(answer).toEqual({
      items: [row],
      meta: {
        total: 1,
        page: 1,
        limit: 1,
        totalPages: 1,
        hasNext: false,
        hasPrev: false,
      },
    });
  });
});

describe("the notices settings change", () => {
  afterEach(() => container.clear());

  /** An update as an untyped caller could send it. */
  type UpdateArgs = Parameters<
    ReturnType<typeof createNoticesNamespace>["settings"]["update"]
  >[0];

  it.each([
    ["a switch that is not a boolean", { email: "false", inApp: true }],
    ["a field that is not a switch", { emial: false, inApp: true }],
  ])(
    "refuses a change with %s beside a valid one, and saves nothing",
    async (_what, change) => {
      const saved: unknown[] = [];
      container.registerSingleton("noticesService", () => ({
        updateSetting: async (...args: unknown[]) => {
          saved.push(args);
          return {};
        },
      }));
      const args = {
        userId: "alice",
        kind: "test.assigned",
        ...change,
      } as unknown as UpdateArgs;
      await expect(
        createNoticesNamespace().settings.update(args)
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      expect(saved).toEqual([]);
    }
  );

  it("refuses a change naming no switch, as REST does, and saves nothing", async () => {
    const saved: unknown[] = [];
    container.registerSingleton("noticesService", () => ({
      updateSetting: async (...args: unknown[]) => {
        saved.push(args);
        return {};
      },
    }));
    await expect(
      createNoticesNamespace().settings.update({
        userId: "alice",
        kind: "test.assigned",
      })
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(saved).toEqual([]);
  });
});
