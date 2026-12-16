/**
 * One fake plugin context for unit tests that call the page builder's `init`
 * without booting Nextly.
 *
 * Shared so a member core adds to every plugin context is added here once:
 * each test that kept its own copy broke on its own when `publicAddresses`
 * arrived, each in a way that read as its own subject failing. A test changes
 * only the parts it observes, by spreading this and replacing them.
 *
 * @module __tests__/plugin-init-context
 */
import type { PluginPublicAddresses } from "@nextlyhq/plugin-sdk";
import { vi, type Mock } from "vitest";

/**
 * The public-address surface, doing nothing and answering empty.
 *
 * Typed as the real surface, so a member core adds to it fails to type-check
 * here rather than as an undefined call inside `init`.
 */
export function fakePublicAddresses(): PluginPublicAddresses {
  return {
    participate: vi.fn(),
    withdraw: vi.fn(),
    siteRoot: vi.fn(),
    move: vi.fn(async () => ({ refused: [] })),
    recheck: vi.fn(async () => ({ refused: [] })),
    held: vi.fn(async () => ({ items: [] })),
    fingerprint: vi.fn(async () => ""),
    types: vi.fn(async () => []),
    defaultLanguage: vi.fn(async () => "en"),
    languages: vi.fn(async () => ["en"]),
  };
}

/** A recorded function a test may read the calls of. */
type Recorded = Mock<(...args: never[]) => unknown>;

/** What {@link fakeInitContext} returns. */
export interface FakeInitContext {
  readonly self: {
    readonly collections: Record<string, string>;
    readonly singles: Record<string, string>;
    readonly name: string;
  };
  readonly hooks: {
    readonly on: Recorded;
    readonly off: Recorded;
    readonly onBeforeOperation: Recorded;
    readonly offBeforeOperation: Recorded;
    readonly onInTransaction: Recorded;
    readonly offInTransaction: Recorded;
    readonly onCollectionDelete: Recorded;
  };
  readonly services: {
    readonly collections: { getCollection: Recorded };
    readonly plugins: Record<string, unknown>;
  };
  readonly config: Record<string, unknown>;
  readonly logger: {
    readonly error: Recorded;
    readonly warn: Recorded;
    readonly info: Recorded;
    readonly debug: Recorded;
  };
  readonly publicAddresses: PluginPublicAddresses;
  readonly dialect: "sqlite";
  readonly db: unknown;
}

/** A read of a plugin table, however it is narrowed: no rows. */
interface EmptyRead {
  readonly all: () => Promise<never[]>;
  readonly where: () => EmptyRead;
}

/** The one empty read every table answers with. */
const emptyRead: EmptyRead = {
  all: async () => [],
  where: () => emptyRead,
};

/**
 * The parts of a plugin context `init` reaches for, each fresh per call.
 *
 * The page builder's own tables hold nothing: no component is being deleted,
 * so its fence refuses nothing, and a write naming the components it places
 * reads them through the same empty read.
 */
export function fakeInitContext(): FakeInitContext {
  return {
    self: {
      collections: {},
      singles: {},
      name: "@nextlyhq/plugin-page-builder",
    },
    hooks: {
      on: vi.fn(),
      off: vi.fn(),
      onBeforeOperation: vi.fn(),
      offBeforeOperation: vi.fn(),
      onInTransaction: vi.fn(),
      offInTransaction: vi.fn(),
      onCollectionDelete: vi.fn(),
    },
    services: {
      collections: { getCollection: vi.fn(async () => ({})) },
      plugins: {},
    },
    config: {},
    logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    publicAddresses: fakePublicAddresses(),
    dialect: "sqlite",
    db: { select: () => emptyRead, table: () => ({}) },
  };
}
