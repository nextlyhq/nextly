/**
 * The "Share anonymous usage data" switch on the first-admin screen, end to
 * end: where it starts, what creating the account stores, and how Settings
 * then reads it, on a real install.
 *
 * - An install the installer made in CI only: no person said no, so the
 *   project's `.env` holds no usage-data answer and the switch starts ticked.
 *   Unticking it and creating the account leaves the site's switch off.
 * - An install a person said no to (`--no-telemetry`): the installer wrote
 *   its answer into the project's `.env`, the site reads it from there, and
 *   the switch starts unticked. It is only a start: ticking it again stores
 *   the switch on.
 * - A server run with `NEXTLY_TELEMETRY_DISABLED`: the switch is off and
 *   locked on the screen and in Settings, naming the variable.
 * - What the site then sends, at a capturing receiver standing in for the
 *   ingest address, from a server run outside any test run (`support/usage-site`):
 *   with the switch left ticked, its first-admin milestone and its summary;
 *   unticked, nothing at all.
 *
 * The installer is the built one, run as a person would run it, so the
 * spelling it writes and the spelling the site reads meet here and nowhere
 * else. Each install gets a playground of its own on an empty database,
 * started with exactly the usage-data lines its `.env` holds. Each screen is
 * held to axe's WCAG 2.2 AA scan in light and dark.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type Page, type TestInfo } from "@playwright/test";

import {
  cleanUpNextWrites,
  startEmptyPlayground,
  type EmptyPlayground,
} from "../support/playground-dev-server";
import type { Theme } from "./support/admin";
import { expectNoAxeViolations } from "./support/axe";
import {
  eventNames,
  eventsArrive,
  outsideTestRun,
  startReceiver,
  type Receiver,
} from "../support/usage-site";
import { LOCK } from "./support/locks";
import { test } from "./support/test";
import { THEME_STORAGE_KEY } from "./support/theme.mjs";

// Each group boots a second dev server of its own.
test.describe.configure({ lock: [LOCK.ownServer, LOCK.heavy] });

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INSTALLER = path.resolve(
  HERE,
  "..",
  "..",
  "packages",
  "create-nextly-app",
  "bin",
  "create-nextly-app.js"
);

/** Every server variable the site's usage data reads. */
const USAGE_VARIABLES = [
  "NEXTLY_USAGE_DATA_START",
  "NEXTLY_TELEMETRY_DISABLED",
  "DO_NOT_TRACK",
] as const;
type UsageEnv = Partial<Record<(typeof USAGE_VARIABLES)[number], string>>;

const THEMES: readonly Theme[] = ["light", "dark"];
/**
 * The switch's own block on the first-admin screen, which the axe scan is held
 * to there: the account fields above it are another screen's to answer for.
 */
const SWITCH_BLOCK = '[data-slot="usage-data-switch"]';
const PASSWORD = "Str0ng!Passw0rd#2026";
const LINE =
  "Counts like how many collections you have, never your content, users or emails.";

/**
 * Run the built installer into a scratch folder, with a home of its own so
 * nothing it saves reaches this machine's settings, and answer the
 * usage-data lines it wrote into the new project's `.env`. Only those lines
 * are read: the rest of the file is the project's own.
 */
function runInstaller(
  args: readonly string[],
  env: Record<string, string>
): UsageEnv {
  const work = mkdtempSync(path.join(tmpdir(), "nextly-usage-installer-"));
  try {
    const home = path.join(work, "home");
    // A person's machine, not CI, unless the run says otherwise.
    const childEnv = withoutUsageVariables(process.env);
    delete childEnv.CI;
    Object.assign(childEnv, {
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      APPDATA: path.join(home, "AppData"),
      ...env,
    });
    const run = spawnSync(
      process.execPath,
      [INSTALLER, "usage-site", "--yes", "--skip-install", "--no-git", ...args],
      {
        cwd: work,
        encoding: "utf8",
        input: "",
        timeout: 3 * 60 * 1000,
        env: childEnv,
      }
    );
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    const lines = readFileSync(path.join(work, "usage-site", ".env"), "utf8")
      .split("\n")
      .map(line => /^([A-Z_]+)=(.*)$/.exec(line.trim()))
      .filter((match): match is RegExpExecArray => match !== null);
    const usage: UsageEnv = {};
    for (const [, key, value] of lines) {
      if ((USAGE_VARIABLES as readonly string[]).includes(key)) {
        usage[key as (typeof USAGE_VARIABLES)[number]] = value;
      }
    }
    return usage;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function withoutUsageVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = { ...env };
  for (const name of USAGE_VARIABLES) delete kept[name];
  return kept;
}

/**
 * An empty playground whose server holds exactly `usage` of the usage-data
 * variables: the playground's server takes this process's environment, so
 * the variables are set for its start alone, and put back after.
 */
async function startWithUsage(
  label: string,
  usage: UsageEnv
): Promise<EmptyPlayground> {
  const before = Object.fromEntries(
    USAGE_VARIABLES.map(name => [name, process.env[name]])
  );
  for (const name of USAGE_VARIABLES) delete process.env[name];
  Object.assign(process.env, usage);
  try {
    return await startEmptyPlayground(label);
  } finally {
    for (const name of USAGE_VARIABLES) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  }
}

/** Open a page of the install in a known theme, once the admin has drawn it. */
async function open(
  page: Page,
  url: string,
  theme: Theme,
  ready: () => Promise<void>
): Promise<void> {
  // The signed-out screens follow the system's scheme, the signed-in ones
  // the stored theme: both are set.
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [THEME_STORAGE_KEY, theme] as const
  );
  await page.goto(url);
  await ready();
  const root = page.locator(".nextly-admin").first();
  if (theme === "dark") await expect(root).toHaveClass(/\bdark\b/);
  else await expect(root).not.toHaveClass(/\bdark\b/);
}

const usageSwitch = (page: Page) =>
  page.getByRole("switch", { name: "Share anonymous usage data" });

async function openSetup(page: Page, base: string, theme: Theme) {
  await open(page, `${base}/admin/setup`, theme, async () => {
    // The first compile of the admin under a fresh build directory is slow.
    await expect(page.getByPlaceholder(/full name/i)).toBeVisible({
      timeout: 3 * 60 * 1000,
    });
    // The switch's start comes with setup-status; the submit waits for it too.
    await expect(
      page.getByRole("button", { name: /create admin account/i })
    ).toBeEnabled();
  });
}

async function createAccount(page: Page, base: string): Promise<void> {
  await page.getByPlaceholder(/full name/i).fill("Ada Admin");
  await page.getByPlaceholder(/email address/i).fill("ada@example.com");
  await page.getByPlaceholder(/create a strong password/i).fill(PASSWORD);
  await page.getByPlaceholder(/confirm your password/i).fill(PASSWORD);
  await page.getByRole("button", { name: /create admin account/i }).click();
  await page.waitForURL(`${base}/admin`, { timeout: 60_000 });
}

async function openSettings(page: Page, base: string, theme: Theme) {
  await open(page, `${base}/admin/settings`, theme, async () => {
    await expect(usageSwitch(page)).toBeVisible({ timeout: 2 * 60 * 1000 });
  });
}

/** The switch as the site's own route reads it, for the signed-in page. */
async function storedSwitch(
  page: Page,
  base: string
): Promise<{ enabled: boolean; lockedBy: string | null }> {
  const res = await page.request.get(`${base}/admin/api/usage-data`);
  expect(res.ok()).toBe(true);
  return (await res.json()) as { enabled: boolean; lockedBy: string | null };
}

/** The server's output beside a failure, which is the evidence it needs. */
async function withServerLog(
  playground: EmptyPlayground | undefined,
  testInfo: TestInfo,
  body: () => Promise<void>
): Promise<void> {
  try {
    await body();
  } catch (error) {
    const logFile = testInfo.outputPath("next-dev.log");
    writeFileSync(logFile, playground?.output() ?? "");
    await testInfo.attach("next-dev.log", { path: logFile });
    throw error;
  }
}

test.describe("an install the installer made in CI only", () => {
  test.describe.configure({ mode: "serial", timeout: 8 * 60 * 1000 });
  const removeNextWrites = cleanUpNextWrites();
  let playground: EmptyPlayground | undefined;
  let base = "";

  test.beforeAll(async () => {
    test.setTimeout(8 * 60 * 1000);
    // Off in CI by its own rule, which is no person's "no".
    const usage = runInstaller([], { CI: "1" });
    expect(usage).toEqual({});
    playground = await startWithUsage("usage-ci-only", usage);
    base = `http://localhost:${playground.port}`;
  });
  test.afterAll(async () => {
    await playground?.close();
    removeNextWrites();
  });

  for (const theme of THEMES) {
    test(`the switch starts ticked, with its line and docs link (${theme})`, async ({
      page,
    }, testInfo) => {
      await withServerLog(playground, testInfo, async () => {
        await page.setViewportSize({ width: 1024, height: 900 });
        await openSetup(page, base, theme);
        const control = usageSwitch(page);
        await expect(control).toBeChecked();
        await expect(control).toBeEnabled();
        await expect(page.getByText(LINE)).toBeVisible();
        await expect(
          page.getByRole("link", { name: /What we collect/ })
        ).toHaveAttribute(
          "href",
          "https://nextlyhq.com/docs/telemetry#a-running-nextly-site"
        );
        await expectNoAxeViolations(page, { include: SWITCH_BLOCK });
      });
    });
  }

  test("unticking it and creating the account leaves the site's switch off", async ({
    page,
  }, testInfo) => {
    await withServerLog(playground, testInfo, async () => {
      await openSetup(page, base, "light");
      await usageSwitch(page).click();
      await expect(usageSwitch(page)).not.toBeChecked();
      await createAccount(page, base);

      expect(await storedSwitch(page, base)).toMatchObject({
        enabled: false,
        lockedBy: null,
      });
      await openSettings(page, base, "light");
      await expect(usageSwitch(page)).not.toBeChecked();
      await expect(
        page.getByText("Off. This site sends nothing.")
      ).toBeVisible();
    });
  });
});

test.describe("an install a person said no to in the installer", () => {
  test.describe.configure({ mode: "serial", timeout: 8 * 60 * 1000 });
  const removeNextWrites = cleanUpNextWrites();
  let playground: EmptyPlayground | undefined;
  let base = "";

  test.beforeAll(async () => {
    test.setTimeout(8 * 60 * 1000);
    const usage = runInstaller(["--no-telemetry"], {});
    expect(usage).toEqual({ NEXTLY_USAGE_DATA_START: "off" });
    playground = await startWithUsage("usage-said-no", usage);
    base = `http://localhost:${playground.port}`;
  });
  test.afterAll(async () => {
    await playground?.close();
    removeNextWrites();
  });

  test("the switch starts unticked, and ticking it again stores it on", async ({
    page,
  }, testInfo) => {
    await withServerLog(playground, testInfo, async () => {
      await openSetup(page, base, "light");
      const control = usageSwitch(page);
      await expect(control).not.toBeChecked();
      // Only where it starts: never a lock.
      await expect(control).toBeEnabled();
      await control.focus();
      await page.keyboard.press("Space");
      await expect(control).toBeChecked();
      await createAccount(page, base);
      expect(await storedSwitch(page, base)).toMatchObject({ enabled: true });
    });
  });
});

test.describe("a server run with NEXTLY_TELEMETRY_DISABLED", () => {
  test.describe.configure({ mode: "serial", timeout: 8 * 60 * 1000 });
  const removeNextWrites = cleanUpNextWrites();
  let playground: EmptyPlayground | undefined;
  let base = "";
  const LOCKED = "Off because NEXTLY_TELEMETRY_DISABLED is set on the server.";

  test.beforeAll(async () => {
    test.setTimeout(8 * 60 * 1000);
    playground = await startWithUsage("usage-locked", {
      NEXTLY_TELEMETRY_DISABLED: "1",
    });
    base = `http://localhost:${playground.port}`;
  });
  test.afterAll(async () => {
    await playground?.close();
    removeNextWrites();
  });

  for (const theme of THEMES) {
    test(`the first-admin switch is off and locked, naming it (${theme})`, async ({
      page,
    }, testInfo) => {
      await withServerLog(playground, testInfo, async () => {
        await openSetup(page, base, theme);
        await expect(usageSwitch(page)).not.toBeChecked();
        await expect(usageSwitch(page)).toBeDisabled();
        await expect(page.getByText(LOCKED)).toBeVisible();
        await expectNoAxeViolations(page, { include: SWITCH_BLOCK });
      });
    });
  }

  test("Settings shows it off and locked, naming it, in light and dark", async ({
    page,
  }, testInfo) => {
    await withServerLog(playground, testInfo, async () => {
      await openSetup(page, base, "light");
      await createAccount(page, base);
      expect(await storedSwitch(page, base)).toMatchObject({
        lockedBy: "NEXTLY_TELEMETRY_DISABLED",
      });
      // The route refuses to turn it on as the screen does.
      const refused = await page.request.patch(`${base}/admin/api/usage-data`, {
        data: { enabled: true },
        headers: { Origin: base },
      });
      expect(refused.status()).toBe(409);
      for (const theme of THEMES) {
        await openSettings(page, base, theme);
        await expect(usageSwitch(page)).not.toBeChecked();
        await expect(usageSwitch(page)).toBeDisabled();
        await expect(page.getByText(LOCKED)).toBeVisible();
        await expectNoAxeViolations(page);
      }
    });
  });
});

/**
 * How long a site's after-response run is given to send once its requests
 * are answered, at most: it is waited for where it should send, and waited
 * out where it must not.
 */
const SENDS_WITHIN_MS = 30_000;

/** An empty playground run outside any test run, sending to `receiver`. */
function startSending(label: string, receiver: Receiver) {
  return startEmptyPlayground(label, {
    env: outsideTestRun(withoutUsageVariables(process.env), receiver),
  });
}

test.describe("what a site sends once its first admin is made", () => {
  test.describe.configure({ mode: "serial", timeout: 8 * 60 * 1000 });
  const removeNextWrites = cleanUpNextWrites();
  let receiver: Receiver | undefined;
  let playground: EmptyPlayground | undefined;

  test.afterEach(async () => {
    await playground?.close();
    playground = undefined;
    await receiver?.close();
    receiver = undefined;
  });
  test.afterAll(() => removeNextWrites());

  test("with the switch left ticked: its first-admin milestone and its summary", async ({
    page,
  }, testInfo) => {
    receiver = await startReceiver();
    playground = await startSending("usage-sends", receiver);
    const base = `http://localhost:${playground.port}`;
    await withServerLog(playground, testInfo, async () => {
      await openSetup(page, base, "light");
      await expect(usageSwitch(page)).toBeChecked();
      await createAccount(page, base);
      const sent = receiver;
      if (!sent) throw new Error("no receiver");
      await eventsArrive(
        sent,
        ["admin_first_opened", "daily_summary"],
        SENDS_WITHIN_MS
      );
      const opened = sent.events.find(e => e.event === "admin_first_opened");
      // This screen does not ask how the person heard of Nextly.
      expect(opened?.properties).toMatchObject({
        source: "site",
        environment: "local",
        heard_from: "not_asked",
      });
    });
  });

  test("with the switch unticked: nothing at all", async ({
    page,
  }, testInfo) => {
    receiver = await startReceiver();
    playground = await startSending("usage-silent", receiver);
    const base = `http://localhost:${playground.port}`;
    await withServerLog(playground, testInfo, async () => {
      await openSetup(page, base, "light");
      await usageSwitch(page).click();
      await expect(usageSwitch(page)).not.toBeChecked();
      await createAccount(page, base);
      // More requests, read and write, each with a run after it.
      await openSettings(page, base, "light");
      await page.reload();
      await expect(usageSwitch(page)).toBeVisible({ timeout: 60_000 });
      // As long as the site with the switch ticked was given to send.
      await page.waitForTimeout(SENDS_WITHIN_MS);
      expect(receiver ? eventNames(receiver) : []).toEqual([]);
    });
  });
});
