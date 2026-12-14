/**
 * The playground's production server as the admin speed scripts run it: its
 * environment, its database's seed, a cold start with the statement counter
 * loaded, and signing in through the real form. Shared by the speed check
 * (`measure.mjs`) and Media's timing run (`media-timing.mjs`), so both start
 * and sign in to the same server the same way.
 *
 * @module admin-speed/playground
 */
import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "..", "..");
export const PLAYGROUND = path.join(ROOT, "apps", "playground");
const PRELOAD = path.join(HERE, "preload.mjs");
const SECRET = "admin-speed-check-secret-not-for-production-0123456789";
const USER = { email: "dev@nextly.local", password: "DevPassword123!" };

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const argv = process.argv.slice(2);
/** Whether the script was run with `--<name>`. */
export const flag = name => argv.includes(`--${name}`);
/** The value the script was given after `--<name>`, if any. */
export const option = name => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? undefined : argv[i + 1];
};

export function run(command, env) {
  const result = spawnSync(command, {
    cwd: ROOT,
    env,
    shell: true,
    stdio: "inherit",
  });
  if (result.status !== 0)
    throw new Error(`"${command}" ended with ${result.status}`);
}

export async function portOpen(port) {
  return new Promise(resolve => {
    const socket = net.connect(port, "127.0.0.1");
    socket.on("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });
}

/**
 * The environment of a run on `port`, building into or serving `distDir`.
 * Only the server is production: the seed and the plugin install prepare the
 * database as the production browser suite's do, which a production start
 * refuses to do itself.
 */
export function playgroundEnv(
  dialect,
  url,
  { port, distDir, delay = 0, extra = 0, log, production = false }
) {
  const { NODE_ENV: _inherited, ...base } = process.env;
  return {
    ...base,
    ...(production ? { NODE_ENV: "production" } : {}),
    // The site's environment, said outright for the seed and the server
    // alike, as the production browser suite says it. Left unsaid, the seed,
    // running outside production mode, stamps the database `local`, and the
    // server, starting `production` on it, is held: every screen counted would
    // read what waits unsent and who may adopt, which no ordinary site reads.
    NEXTLY_ENV: "production",
    PORT: String(port),
    DB_DIALECT: dialect,
    DATABASE_URL: url,
    NEXTLY_SECRET: SECRET,
    NEXT_PUBLIC_APP_URL: `http://localhost:${port}`,
    NEXT_DIST_DIR: distDir,
    NEXT_TELEMETRY_DISABLED: "1",
    NEXTLY_SPEED_EXTRA_COLLECTIONS: String(extra),
    NEXTLY_SPEED_DB_DELAY_MS: String(delay),
    ...(log ? { NEXTLY_SPEED_STATEMENT_LOG: log } : {}),
  };
}

/** Seeds a run's database and installs the playground's plugins into it. */
export function prepare(env) {
  run("pnpm --filter playground exec tsx scripts/seed.ts", env);
  run("pnpm --filter playground exec nextly plugins install --all", env);
}

/**
 * Starts the production server cold on `env.PORT`, with the statement counter
 * loaded into it (it counts nothing unless `env` names a log).
 */
export async function startServer(env) {
  const port = Number(env.PORT);
  const started = Date.now();
  const server = spawn(
    "pnpm",
    ["--filter", "playground", "exec", "next", "start", "-p", String(port)],
    {
      cwd: ROOT,
      env: {
        ...env,
        NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --import ${PRELOAD}`.trim(),
      },
      detached: true,
    }
  );
  let output = "";
  const onData = chunk => {
    output += chunk;
  };
  server.stdout.on("data", onData);
  server.stderr.on("data", onData);
  while (!(await portOpen(port))) {
    if (server.exitCode !== null)
      throw new Error(`the server exited:\n${output.slice(-2000)}`);
    await sleep(25);
  }
  // The port answering is only ours if our server is still running.
  if (server.exitCode !== null)
    throw new Error(`the server exited:\n${output.slice(-2000)}`);
  return {
    started,
    listening: Date.now(),
    output: () => output,
    stop: async () => {
      // The whole process group: `pnpm exec` and the Next.js server under it.
      // No pid means the spawn itself failed, and nothing is running.
      if (server.pid !== undefined) {
        try {
          process.kill(-server.pid, "SIGTERM");
        } catch {
          // Already gone.
        }
      }
      await sleep(1000);
      // A start right after this one must find the port closed, or it
      // would take the old server's answers for its own.
      const until = Date.now() + 30_000;
      while ((await portOpen(port)) && Date.now() < until) await sleep(100);
    },
  };
}

const emailBox = p => p.getByRole("textbox", { name: /email/i });

/** Opens the sign-in form at `base`, signed out. */
export async function openForm(page, base) {
  await page.goto(`${base}/admin`, { timeout: 120_000 });
  await emailBox(page).waitFor({ timeout: 120_000 });
}

/**
 * Signs in as `user` (the playground's seeded user unless given) through the
 * real form already open in `page`. Done once the rail's column says the
 * server has confirmed the session: the signed-in frame paints its outline
 * before the server answers. The builder's speed check signs in here too.
 */
export async function signIn(page, user = USER) {
  await emailBox(page).fill(user.email);
  await page.getByRole("textbox", { name: /password/i }).fill(user.password);
  await page.getByRole("button", { name: /sign in|log in/i }).click();
  await page
    .locator('aside[data-shell-answers="settled"]')
    .waitFor({ timeout: 300_000 });
}

/** The dashboard's first widget cell, which its outline does not draw. */
export const widgetCell = p =>
  p
    .getByTestId("dashboard-container")
    .locator('[data-testid^="widget-cell-"]')
    .first();
