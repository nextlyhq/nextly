/**
 * `req.nextly` is bound for hooks from the moment services are registered.
 *
 * The handle resolved through a container binding that `requireNextly()` created as
 * a side effect of its FIRST call. A process that never called it therefore
 * handed every hook `undefined` — and a REST or admin write does not call it,
 * so the handle the collections guide's own example reads was absent on exactly
 * the paths hooks run on most.
 *
 * Asserted against a production-shaped boot, and — since the harness stopped
 * resolving the Direct API while building its return value — through the
 * ordinary `createTestNextly` harness as well. The harness case is the one that
 * matters for everything written afterwards: while it called `requireNextly()`
 * eagerly, the binding existed under it whatever the code did, so a test
 * written there could not fail.
 */

import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { container } from "../../../di/container";
import { registerServices, shutdownServices } from "../../../di/register";
import {
  isNextlyInstantiated,
  requireNextly,
  resetNextlyInstance,
  type Nextly,
} from "../../../direct-api/nextly";
import { NextlyError } from "../../../errors/nextly-error";
import { resetEventBus } from "../../../events/event-bus";
import { resetFilterRegistry } from "../../../filters";
import { resetHookRegistry } from "../../../hooks/hook-registry";
import {
  clearCachedSnapshot,
  clearLiveSnapshots,
} from "../../../init/schema-snapshot-cache";
import { resetPluginRouteRegistry } from "../../../plugins/routes/route-registry";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { getImageProcessor } from "../../../storage/image-processor";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";

function resetAll(): void {
  resetHookRegistry();
  resetEventBus();
  resetFilterRegistry();
  resetPluginRouteRegistry();
  resetNextlyInstance();
  clearCachedSnapshot();
  clearLiveSnapshots();
}

async function bootLikeProduction(): Promise<void> {
  process.env.DB_DIALECT = "sqlite";
  const adapter = await createAdapter({
    type: "sqlite",
    memory: true,
  } as Parameters<typeof createAdapter>[0]);

  await registerServices({
    adapter,
    imageProcessor: getImageProcessor(),
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as Parameters<typeof registerServices>[0]);
}

describe("the Direct API is bound for hook contexts at boot", () => {
  afterEach(async () => {
    await shutdownServices();
    resetAll();
  });

  it("binds nextlyDirectAPI during registerServices, before anything calls requireNextly", async () => {
    await shutdownServices();
    resetAll();

    // The control: nothing has resolved the Direct API yet, so a binding found
    // below cannot be left over from an earlier call in this process.
    expect(container.has("nextlyDirectAPI")).toBe(false);

    await bootLikeProduction();

    expect(container.has("nextlyDirectAPI")).toBe(true);
  });

  it("resolves to a usable Direct API without a prior requireNextly call", async () => {
    // A binding that cannot produce a working instance is no better than an
    // absent one, so this resolves it and checks the surface a hook would use.
    await shutdownServices();
    resetAll();
    await bootLikeProduction();

    const resolved = container.get("nextlyDirectAPI") as
      | { create?: unknown; find?: unknown }
      | undefined;

    expect(resolved).toBeDefined();
    expect(typeof resolved?.create).toBe("function");
  });
});

describe("the ordinary test harness leaves the binding to service registration", () => {
  let current: TestNextly | undefined;

  afterEach(async () => {
    await current?.destroy();
    current = undefined;
    resetAll();
  });

  it("boots without resolving the Direct API, and binds it anyway", async () => {
    await shutdownServices();
    resetAll();

    // The controls: nothing in this process has resolved the Direct API or
    // bound it, so neither observation below can be left over from earlier.
    expect(isNextlyInstantiated()).toBe(false);
    expect(container.has("nextlyDirectAPI")).toBe(false);

    current = await createTestNextly({ dialect: "sqlite" });

    // The binding exists, and the harness is not what created it. Checking the
    // binding alone would not say that: service registration binds it before
    // the harness assembles its return value, so `container.has(...)` is true
    // whether the harness resolves the Direct API or not, and a guard reading
    // only that stays green if the harness goes back to resolving it eagerly.
    // Whether the singleton was BUILT is the independent observation, because
    // that is what an eager `requireNextly()` does and a lazy property does not.
    expect(isNextlyInstantiated()).toBe(false);
    expect(container.has("nextlyDirectAPI")).toBe(true);

    // Reading the property gives the test its own handle, and still builds
    // nothing in the container: the product instance stays the one service
    // registration and the code under test reach.
    expect(current.nextly).toBeDefined();
    expect(isNextlyInstantiated()).toBe(false);
    expect(current.nextly).not.toBe(container.get("nextlyDirectAPI"));
  });

  it("keeps `nextly` assignable, as the declared type allows", async () => {
    // `TestNextly.nextly` is not readonly, so `handle.nextly = stub` compiles
    // and did work while the property was a plain data property. A getter with
    // no setter would make that same code throw under the strict mode ES
    // modules run in, which is a silent break for any suite that stubs it.
    current = await createTestNextly({ dialect: "sqlite" });

    const stub = { marker: "stubbed" } as unknown as typeof current.nextly;
    current.nextly = stub;

    expect(current.nextly).toBe(stub);
  });
});

describe("the harness's own handle is trusted, and the code under test is checked", () => {
  const NOTES = "harnessnotes";
  let current: TestNextly | undefined;

  afterEach(async () => {
    await current?.destroy();
    current = undefined;
    resetAll();
  });

  /**
   * What a create asking for nothing about access comes to on `nextly`:
   * "written", or the code it is refused with. Any other failure is thrown,
   * so a broken write is never read as a refusal.
   */
  async function writes(nextly: Nextly, extra: object = {}): Promise<string> {
    try {
      await nextly.create({ collection: NOTES, data: { body: "x" }, ...extra });
      return "written";
    } catch (error) {
      if (NextlyError.is(error)) return error.code;
      throw error;
    }
  }

  it("lets the test write with no options, and refuses the same write from the instance product code reaches", async () => {
    await shutdownServices();
    resetAll();
    current = await createTestNextly({
      dialect: "sqlite",
      // No rule names a create, so only a trusted call may make one.
      collections: [
        defineCollection({ slug: NOTES, fields: [text({ name: "body" })] }),
      ],
    });

    // The control: the harness handle writes, so a refusal below is the
    // product instance's default, not a collection that refuses everyone.
    expect(await writes(current.nextly)).toBe("written");
    // What `getNextly()`, `requireNextly()` and a hook's `req.nextly` hand
    // code under test: checked, and a call naming nobody is a visitor's.
    expect(await writes(requireNextly())).toBe("AUTH_REQUIRED");
    expect(await writes(container.get("nextlyDirectAPI") as Nextly)).toBe(
      "AUTH_REQUIRED"
    );
    // The checked view, from the harness handle, when a test asks for it.
    expect(await writes(current.nextly, { overrideAccess: false })).toBe(
      "AUTH_REQUIRED"
    );
  });

  /**
   * What a read asking for nothing about access comes to on `nextly`: "read",
   * or the code it is refused with. Any other failure is thrown.
   */
  async function reads(nextly: Nextly, extra: object = {}): Promise<string> {
    try {
      await nextly.find({ collection: NOTES, ...extra });
      return "read";
    } catch (error) {
      if (NextlyError.is(error)) return error.code;
      throw error;
    }
  }

  it("refuses a person as the shared instance's default, so a hook's unnamed read stays a visitor's", async () => {
    await shutdownServices();
    resetAll();
    current = await createTestNextly({
      dialect: "sqlite",
      // No rule names a read, so a visitor may not read it.
      collections: [
        defineCollection({ slug: NOTES, fields: [text({ name: "body" })] }),
      ],
    });
    // The first user is the super-admin.
    const owner = await current.nextly.users.create({
      email: "owner@example.com",
      password: "Password123!",
      data: { name: "Owner", isActive: true },
    });
    const person = { user: { id: owner.item.id } };
    // The control: named on the call, the owner reads it.
    expect(await reads(requireNextly(), person)).toBe("read");

    // A site's own module builds the shared instance first, naming a person
    // as its default, before anything else has built it.
    resetNextlyInstance();
    let refused: unknown;
    try {
      requireNextly(person);
    } catch (error) {
      refused = error;
    }
    // A hook's `req.nextly`, naming nobody, reads as a visitor's: the person
    // asked for first is not every caller's.
    expect(await reads(container.get("nextlyDirectAPI") as Nextly)).toBe(
      "AUTH_REQUIRED"
    );
    expect(refused).toMatchObject({ code: "INVALID_INPUT" });

    // A key's scope as the default is refused the same way.
    resetNextlyInstance();
    expect(() =>
      requireNextly({
        actor: {
          actorType: "apiKey",
          permissions: [`read-${NOTES}`],
          grants: grantsNamed([`read-${NOTES}`]),
        },
      })
    ).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
  });
});
