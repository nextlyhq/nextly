/**
 * The `test` every spec in this suite is written with: Playwright's own, with
 * each spec file signed in as an account of its own.
 *
 * The REST limit gives each signed-in user a budget a minute (500 reads and
 * 150 writes by default). The whole suite through one session spends several
 * times that, and more as the server gets faster, but no single file comes
 * near it, so each file, and each retry of it, gets a super-admin of its own
 * and the default limits hold everywhere. A retry is a new account because it
 * spends its budget again. A file seeding more than its own budget allows
 * spreads the writes over further seats of its account (see `fileAccount`).
 *
 * The accounts are made through the seeded dev user's stored session, which
 * is renewed before each test (see `./session`) and does nothing else, so no
 * spec's writes can spend the budget the accounts are made with.
 * `storageState`, which the `context` and `page` a test is handed open with,
 * is the file's account. A spec that sets `storageState` itself with
 * `test.use` replaces it.
 *
 * Built on `./visible`'s `test`, which holds every page to its visible
 * elements. The suite holds every spec to this `test` (the production suite to
 * `./visible`'s) rather than Playwright's, which would run without any of it
 * (`scripts/e2e-specs-take-suite-test.test.mjs`).
 *
 * @module tests/support/test
 */
import { readFileSync } from "node:fs";

import {
  expect,
  request,
  type APIRequestContext,
  type TestInfo,
} from "@playwright/test";

import {
  createSignedInUser,
  superAdminRoleId,
  uniqueTag,
  type StorageState,
} from "./accounts";
import { configuredLocks } from "./configured-locks";
import { publishDesignChanges } from "./design-changes";
import { keepSessionFresh, STORAGE_STATE } from "./session.mjs";
import { test as visible } from "./visible";

/** A document an editor claims, as the document-lock route names it. */
interface DocumentRef {
  scopeKind: "collection" | "single";
  slug: string;
  entryId: string;
}

/**
 * A single's claim reference, from its id, or `null` when the single has no
 * document yet: nothing can claim a document that does not exist.
 */
function single(slug: string) {
  return async (api: APIRequestContext): Promise<DocumentRef | null> => {
    const read = await api.get(`/admin/api/singles/${slug}`);
    if (read.status() === 404) return null;
    expect(read.ok(), await read.text()).toBe(true);
    // A single's read is the bare document, not a mutation's `{ item }`.
    const { id } = (await read.json()) as { id: string };
    expect(id, `the ${slug} single's id`).toBeTruthy();
    return { scopeKind: "single", slug, entryId: id };
  };
}

/**
 * The locks whose state is a document an editor claims, and that document.
 *
 * Opening a shared single's form or builder claims the document for whoever
 * opened it, and the claim outlives the file that made it until its lease
 * runs out. The next file, or a retry, is signed in as someone else and would
 * find the document held and open it read-only. So each file holding one of
 * these locks frees its document before its first test, through the route the
 * builder's "Take over" uses. Done at the start rather than left to the file
 * before, so a file that crashed cannot leave the next one read-only, and only
 * under the lock, so it never takes a claim from a file still editing.
 */
const CLAIMED_DOCUMENTS: Readonly<
  Record<string, (api: APIRequestContext) => Promise<DocumentRef | null>>
> = {
  homepage: single("homepage"),
  siteSettings: single("site-settings"),
  landingPage: single("landing-page"),
};

/** The locks guarding a document its holders free, by `LOCK` name. */
export const CLAIMED_DOCUMENT_LOCKS = Object.keys(CLAIMED_DOCUMENTS);

/** The locks a spec file holds whose document it frees before it starts. */
export function documentsToFree(source: string, file: string): string[] {
  const held = configuredLocks(source, file);
  return Object.keys(CLAIMED_DOCUMENTS).filter(lock => held.has(lock));
}

/**
 * Takes the document over and gives it back, then checks nobody holds it.
 * Each step is asserted, so a changed lock route fails here rather than
 * leaving the next test to open the document read-only.
 */
export async function freeDocument(api: APIRequestContext, lock: string) {
  const ref = await CLAIMED_DOCUMENTS[lock](api);
  if (ref === null) return;
  await freeDocumentAt(api, ref, lock);
}

/** {@link freeDocument} for a document named directly, `what` for the failure. */
export async function freeDocumentAt(
  api: APIRequestContext,
  ref: DocumentRef,
  what: string
): Promise<void> {
  const claimed = await api.post("/admin/api/document-lock", {
    data: { ...ref, takeover: true },
  });
  expect(claimed.ok(), await claimed.text()).toBe(true);
  const { item } = (await claimed.json()) as {
    item: { status: string; claimToken?: string };
  };
  expect(item.status, `taking over the ${what}`).toBe("acquired");

  const released = await api.delete("/admin/api/document-lock", {
    data: { ...ref, claimToken: item.claimToken },
  });
  expect(released.ok(), await released.text()).toBe(true);

  const read = await api.get(
    `/admin/api/document-lock?${new URLSearchParams({ ...ref })}`
  );
  expect(read.ok(), await read.text()).toBe(true);
  expect(
    ((await read.json()) as { holder: unknown }).holder,
    `the ${what} is free`
  ).toBeNull();
}

/**
 * Each file's account, by file, retry attempt, repeat and seat. A worker is
 * a process of its own and runs a file's tests in order, so this module's map
 * is per worker and enough to hand every test in a file the same account.
 * Each `--repeat-each` repeat of a file has an account of its own, as a
 * separate run would: through one account, the repeats spent the per-person
 * request budget of a single run several times over within its minute.
 */
const fileAccounts = new Map<string, Promise<StorageState>>();

/**
 * The session of the file's account, for a `beforeAll` that cannot take the
 * test-scoped `storageState`. `seat` names a further account of the same
 * file, for seeding more than one account's write budget allows. The file's
 * own account (seat 0) frees the documents the file holds a lock on.
 */
export function fileAccount(
  baseURL: string,
  testInfo: Pick<TestInfo, "file" | "retry" | "repeatEachIndex">,
  seat = 0
): Promise<StorageState> {
  const key = `${testInfo.file}#${testInfo.retry}#${testInfo.repeatEachIndex}#${seat}`;
  let made = fileAccounts.get(key);
  if (!made) {
    const documents =
      seat === 0
        ? documentsToFree(readFileSync(testInfo.file, "utf8"), testInfo.file)
        : [];
    made = signInNewAccount(baseURL, documents);
    fileAccounts.set(key, made);
    // A failed sign-in is not kept, so the next test asks again.
    made.catch(() => fileAccounts.delete(key));
  }
  return made;
}

async function signInNewAccount(
  baseURL: string,
  documents: readonly string[]
): Promise<StorageState> {
  await keepSessionFresh(baseURL);
  const admin = await request.newContext({
    baseURL,
    storageState: STORAGE_STATE,
  });
  let storageState: StorageState;
  try {
    ({ storageState } = await createSignedInUser(admin, baseURL, {
      email: `spec-${uniqueTag()}@nextly.local`,
      name: "Spec Author",
      roleIds: [await superAdminRoleId(admin)],
    }));
  } finally {
    await admin.dispose();
  }
  if (documents.length > 0) {
    const api = await request.newContext({ baseURL, storageState });
    try {
      for (const lock of documents) await freeDocument(api, lock);
    } finally {
      await api.dispose();
    }
  }
  return storageState;
}

export { includingHidden } from "./visible";

// On `./visible`'s `test`, so every page a spec reaches is held to its visible
// elements.
/** Whether a spec file holds the site style's lock, read once per file. */
const holdsSiteStyle = new Map<string, boolean>();

function fileHoldsSiteStyle(file: string): boolean {
  let held = holdsSiteStyle.get(file);
  if (held === undefined) {
    held = configuredLocks(readFileSync(file, "utf8"), file).has("siteStyle");
    holdsSiteStyle.set(file, held);
  }
  return held;
}

export const test = visible.extend<{
  freshSession: string;
  designChangesPublished: void;
}>({
  freshSession: [
    async ({ baseURL }, use) => {
      if (baseURL) await keepSessionFresh(baseURL);
      await use(STORAGE_STATE);
    },
    { auto: true },
  ],
  // A Design edit waits for Publish. A file opts in by holding the site
  // style's lock (`test.describe.configure({ lock: [LOCK.siteStyle] })`): the
  // files that change the design hold it while they do, and only theirs are
  // published, so the next file meets the site's design as the edits left it
  // and no later page's Publish stops to offer another file's changes. It
  // runs only once a test has finished (after `use()`), never during one, so
  // a test still sees every draft it makes waiting, as the design-changes
  // spec asserts, and anything it means to publish it publishes itself.
  designChangesPublished: [
    async ({ baseURL, storageState, playwright }, use, testInfo) => {
      await use();
      if (!baseURL || !fileHoldsSiteStyle(testInfo.file)) return;
      const api = await playwright.request.newContext({
        baseURL,
        storageState,
      });
      try {
        await publishDesignChanges(api);
      } finally {
        await api.dispose();
      }
    },
    { auto: true },
  ],
  storageState: async ({ baseURL }, use, testInfo) => {
    if (!baseURL) throw new Error("[e2e] No baseURL configured.");
    await use(await fileAccount(baseURL, testInfo));
  },
});

/**
 * Gives the tests of the group it is called in a further seat of their file's account
 * (`fileAccount`): an account of their own, with a REST budget of its own.
 *
 * The REST limit gives each signed-in user 500 reads a minute. A file whose tests each load the
 * dashboard and read its layout around it spends that budget faster than its tests take, so
 * through one account the last of them met a 429, and an admin that could not reach the server.
 * Each group reads through a seat of its own instead, as a seeder spreads its writes over
 * further seats. A group that calls nothing keeps the file's own account, seat 0.
 */
export function ownSeat(seat: number): void {
  test.use({
    storageState: async ({ baseURL }, use, testInfo) => {
      if (!baseURL) throw new Error("[e2e] No baseURL configured.");
      await use(await fileAccount(baseURL, testInfo, seat));
    },
  });
}
