/**
 * A collection that sets `endpoints` is refused alike at a start and by a
 * command that loads the configuration, with the one message
 * `endpointsRefusal` gives. Both judge the configuration through
 * `validateCollectionConfig`, so a start and every command meet the same
 * refusal; this holds the two roads to it.
 *
 * The start is given the collection through `defineCollection`, as an app
 * passes its configuration to the runtime, and must refuse before it connects
 * anything. The command is run as a command runs, in a project folder of its
 * own, on a configuration file that writes the collection as a plain object:
 * a file there cannot import `nextly`, and every command refuses a plain
 * object's problems as it refuses a declared one's.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../../cli/__tests__/helpers/run-nextly";
import { _resetBootMigrationsGateForTest } from "../../../init/boot-migrations-gate";
import { endpointsRefusal } from "../validate-config";

const created = vi.hoisted(() => ({ adapters: 0 }));

vi.mock("../../../database/factory", async importOriginal => {
  const original =
    await importOriginal<typeof import("../../../database/factory")>();
  return {
    ...original,
    createAdapterFromEnv: async () => {
      created.adapters += 1;
      return original.createAdapter({
        type: "sqlite",
        memory: true,
      } as Parameters<typeof original.createAdapter>[0]);
    },
  };
});
vi.mock("../../../route-handler/handler-config", () => ({
  setBootedConfig: () => undefined,
}));

const { clearServices, registerServices } = await import(
  "../../../di/register"
);
const { isServicesRegistered } = await import("../../../di/service-access");
const { defineCollection } = await import("../define-collection");

const DB = { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" };

/** Collapse runs of whitespace, so a message wrapped across lines still reads as one. */
const oneLine = (text: string) => text.replace(/\s+/g, " ");

beforeEach(() => {
  _resetBootMigrationsGateForTest();
  created.adapters = 0;
  vi.stubEnv("DB_DIALECT", "sqlite");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  _resetBootMigrationsGateForTest();
  clearServices();
});

describe("a collection that sets endpoints", () => {
  it("is refused at a start, with the refusal's message, before anything connects", async () => {
    // Held in a variable first: the type no longer offers `endpoints`, and a
    // config written in JavaScript, or built up like this, still carries it.
    const declared = {
      slug: "posts",
      fields: [{ name: "title", type: "text" as const }],
      endpoints: [
        {
          path: "/publish",
          method: "post",
          handler: () => Response.json({ ok: true }),
        },
      ],
    };
    const config = {
      collections: [defineCollection(declared)],
      db: DB,
    } as unknown as Parameters<typeof registerServices>[0];

    const refused = await registerServices(config).then(
      () => undefined,
      (error: unknown) => error
    );

    expect(refused).toMatchObject({
      code: "VALIDATION_ERROR",
      logContext: { reason: "config-invalid" },
    });
    const problems =
      (
        refused as {
          publicData?: { errors?: Array<{ path?: string; message?: string }> };
        }
      ).publicData?.errors ?? [];
    expect(problems).toEqual([
      expect.objectContaining({
        path: "collections[0].endpoints",
        message: endpointsRefusal("posts"),
      }),
    ]);
    expect(created.adapters).toBe(0);
    expect(isServicesRegistered()).toBe(false);
  });

  describe("by a command that loads the configuration", () => {
    let dir: string;
    beforeEach(() => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nextly-endpoints-")));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it(
      "is refused with the same message",
      async () => {
        writeFileSync(
          join(dir, "nextly.config.ts"),
          [
            "export default {",
            "  collections: [",
            "    {",
            "      slug: 'posts',",
            "      fields: [{ name: 'title', type: 'text' }],",
            "      endpoints: [],",
            "    },",
            "  ],",
            "};",
            "",
          ].join("\n")
        );
        const ran = await runNextly(["generate:types"], dir, {
          DB_DIALECT: "sqlite",
          DATABASE_URL: `file:${join(dir, "unused.db")}`,
          NO_COLOR: "1",
        });

        expect(ran.status, ran.stderr).toBe(1);
        expect(ran.stderr, ran.stderr).toContain("collections[0].endpoints");
        expect(oneLine(ran.stderr)).toContain(endpointsRefusal("posts"));
      },
      NEXTLY_RUN_TIMEOUT
    );
  });
});
