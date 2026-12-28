/**
 * A start a request begins runs outside that request's transaction bounds,
 * and the request keeps them for its own work once the start returns.
 *
 * A request's work runs in the request bounds' scope
 * (`withTransactionBoundsDefault`), so a transaction it opens is held to them.
 * A start belongs to no one request, so the steps it runs after registering
 * the services (the seeding among them) take the start's own bounds, whether
 * the request begins `getNextly`'s start or, after a development change to
 * `localization`, registers the services again itself. The bounds are read
 * where each transaction would read them, through the adapter's own reader.
 *
 * The plausible broken starts: one run in the request's scope, whose steps
 * see the request bounds; and one that leaves the scope by dropping it for
 * the request too, whose work after the start sees none.
 *
 * The services and the start's steps are stood in for, as in
 * `request-boot-awaits-seeding.test.ts`: only the order of the scope matters.
 */
import { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, expect, it, vi } from "vitest";

import type { SanitizedNextlyConfig } from "../../collections/config/define-config";

let registered = false;
/** The bounds a transaction would open with, read at each seeding. */
const seenAtSeeding: unknown[] = [];

/**
 * The bounds a transaction opening here would be opened with, read through
 * the adapter's own reader (the one each dialect's transaction start calls),
 * on an adapter with no scope of its own entered.
 */
function boundsHere(): unknown {
  const reader = (
    DrizzleAdapter.prototype as unknown as {
      transactionBounds(this: unknown): unknown;
    }
  ).transactionBounds;
  return reader.call({ boundsScope: { getStore: () => undefined } });
}

const seedPermissionsAndRolePresets = vi.fn(async () => {
  seenAtSeeding.push(boundsHere());
});
const registerServices = vi.fn(async () => {
  registered = true;
});

/**
 * A service that answers every property and call with itself, so each step of
 * a start runs through to the seeding and the boot's return. Not thenable, so
 * awaiting it does not hang, and printable, for the start's log lines.
 */
const anything: unknown = new Proxy(function anyService() {}, {
  get: (_target, key) =>
    key === "then"
      ? undefined
      : key === Symbol.toPrimitive
        ? () => "stand-in"
        : anything,
  apply: () => anything,
});

vi.mock("../../init/seed-permissions", async importOriginal => ({
  ...(await importOriginal<typeof import("../../init/seed-permissions")>()),
  seedPermissionsAndRolePresets,
}));
vi.mock("../../di/register", () => ({
  readyPluginsAfterBootApply: vi.fn(async () => {}),
  registerServices,
  shutdownServices: vi.fn(async () => {
    registered = false;
  }),
}));
vi.mock("../../di/service-access", () => ({
  isServicesRegistered: () => registered,
  getService: (name: string) =>
    name === "emailTemplateService"
      ? { ensureBuiltInTemplates: async () => {} }
      : anything,
}));
vi.mock("../../runtime/hmr-listener", () => ({
  ensureHmrListener: vi.fn(),
  consumeHmrReloadFlag: () => false,
  markHmrReloadInFlight: vi.fn(),
  stopHmrListener: vi.fn(),
}));
vi.mock("../../storage/image-processor", () => ({
  getImageProcessor: () => undefined,
}));

const { ensureServicesInitialized, setHandlerConfig } = await import(
  "../auth-handler"
);
const { shutdownNextly } = await import("../../init");
// Loaded after the stand-ins, as every module reading the services is.
const { DEFAULT_TRANSACTION_BOUNDS, withTransactionBoundsDefault } =
  await import("../../database/transaction-bounds");

afterEach(async () => {
  await shutdownNextly();
  vi.unstubAllEnvs();
  registered = false;
  seenAtSeeding.length = 0;
  vi.clearAllMocks();
});

/** A request's work: the boot, then a transaction of its own, read once the boot returns. */
async function request(): Promise<unknown> {
  return withTransactionBoundsDefault(async () => {
    await ensureServicesInitialized();
    return boundsHere();
  });
}

it("runs the start a request begins outside the request's bounds, and keeps them for the request after it", async () => {
  setHandlerConfig({} as SanitizedNextlyConfig);

  const afterStart = await request();

  // `getNextly`'s start seeded once, with no request's bounds.
  expect(seenAtSeeding).toEqual([undefined]);
  expect(afterStart).toEqual(DEFAULT_TRANSACTION_BOUNDS);
});

it("runs the request's own registration after a config change outside its bounds, and keeps them for the request after it", async () => {
  // Development registers the services again when the route config's
  // `localization` block has moved since they were registered from it.
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXTLY_DISABLE_INSTRUMENTATION_WARNING", "1");
  setHandlerConfig({} as SanitizedNextlyConfig);
  await ensureServicesInitialized();
  setHandlerConfig({
    localization: { defaultLocale: "en", locales: ["en", "fr"] },
  } as unknown as SanitizedNextlyConfig);
  registerServices.mockClear();
  seenAtSeeding.length = 0;

  const afterStart = await request();

  // Registered again by this request itself, which then seeded.
  expect(registerServices).toHaveBeenCalledTimes(1);
  expect(seenAtSeeding).toEqual([undefined]);
  expect(afterStart).toEqual(DEFAULT_TRANSACTION_BOUNDS);
});
