/**
 * `nextly login` and `nextly logout` against a site in this process: the
 * site's real sign-in routes over memory stores, a person who approves in
 * the page, and the real loopback listener the browser returns to.
 *
 * Checked: both ways of signing in, falling back to phone where no browser
 * opens, the site's refusals said plainly, signing out on the site as well
 * as here, renewing one at a time, and that nothing either command prints,
 * at any level, holds a token, a code or a verifier.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createCliSignInHandlers,
  dispatchCliSignIn,
} from "../../../api/cli-sign-in";
import { memoryCliCredentialStore } from "../../../auth/cli-credentials/__tests__/memory-store";
import {
  createCliCredentialService,
  type CliCredentialService,
} from "../../../auth/cli-credentials/service";
import { memoryCliSignInRequestStore } from "../../../auth/cli-sign-in/__tests__/memory-request-store";
import { createCliSignInService } from "../../../auth/cli-sign-in/service";
import type { AuthContext } from "../../../auth/middleware";
import { RateLimiter } from "../../../auth/middleware/rate-limiter";
import { SlidingWindowMemoryStore } from "../../../auth/middleware/sliding-window-store";
import { NextlyError } from "../../../errors/nextly-error";
import { parseRestRoute } from "../../../route-handler/route-parser";
import { formatCliError, toCliError } from "../../errors";
import {
  openSignInStore,
  type KeychainBinding,
  type SignInStore,
  type StoredSignIn,
} from "../../keychain";
import { renewalLockPath } from "../../keychain/renewal-lock";
import { runLogin, type LoginDeps } from "../login";
import { registerLoginCommands } from "../login.command";
import { listenForRedirect } from "../login-loopback";
import type { SiteFetch } from "../login-site";
import { freshSignIn } from "../login-renew";
import { runLogout } from "../logout";

const site = "https://site.example";
const person = "user-1";

let folder: string;
let project: string;
let phoneOn: boolean;
let siteUp: boolean;
let credentials: CliCredentialService;
let handlers: ReturnType<typeof createCliSignInHandlers>;
let store: SignInStore;
let printed: string[];
/** Every secret the site handed out or the command line made, to look for in its output. */
let secrets: Set<string>;
/** The person's answer in the browser, and how a browser opening is answered. */
let browserAnswer: "approve" | "deny" | "none";
let pending: Promise<unknown>[];
/** The site's routes the command line called, in order. */
let called: string[];

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), "nextly-login-settings-"));
  project = mkdtempSync(join(tmpdir(), "nextly-login-project-"));
  phoneOn = true;
  siteUp = true;
  browserAnswer = "approve";
  printed = [];
  secrets = new Set();
  pending = [];
  called = [];
  credentials = createCliCredentialService({
    store: memoryCliCredentialStore(),
    secret: "fixture-".repeat(6),
  });
  const signIns = createCliSignInService({
    store: memoryCliSignInRequestStore(),
    credentials,
    secret: "fixture-".repeat(6),
    phoneSignInAllowed: () => phoneOn,
  });
  handlers = createCliSignInHandlers(async () => ({
    signIns,
    credentials,
    auditLog: { write: async () => {} },
    codeEntryLimiter: new RateLimiter(new SlidingWindowMemoryStore()),
    // Agent passes are not asked for here; AI access reads as Full.
    aiAccess: async () => ({ level: "full" as const, lockedBy: null }),
    proxyTrust: { trustProxy: false, trustedProxyIps: [] },
    placeSources: { vercel: false, cloudflare: false },
    allowedOrigins: [],
    afterLogin: async () => {},
    emailOf: async (userId: string) => `${userId}@example.com`,
    authenticate: async (request: Request): Promise<AuthContext> => {
      const who = request.headers.get("x-person");
      if (!who) throw NextlyError.authRequired();
      return {
        userId: who,
        permissions: [],
        roles: [],
        authMethod: "session",
      } as AuthContext;
    },
  }));
  ({ store } = await openSignInStore({
    settingsFolder: folder,
    projectFolder: project,
    loadBinding: async () => {
      throw new Error("no keychain in this test");
    },
  }));
});

afterEach(async () => {
  await Promise.allSettled(pending);
  rmSync(folder, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

/** The site, reached in this process; every answer's secrets are noted. */
const siteFetch: SiteFetch = async (url, init) => {
  if (!siteUp) throw new Error("connect ECONNREFUSED");
  const { pathname } = new URL(url);
  called.push(pathname.replace("/admin/api", ""));
  const parsed = parseRestRoute(
    pathname.replace("/admin/api/", "").split("/"),
    init.method
  );
  const body = init.body
    ? (JSON.parse(init.body) as Record<string, unknown>)
    : {};
  for (const key of ["codeVerifier", "pollToken", "refreshToken", "code"]) {
    if (typeof body[key] === "string") secrets.add(body[key] as string);
  }
  const response = await dispatchCliSignIn(
    handlers,
    new Request(url, init),
    parsed.method ?? "",
    parsed.routeParams ?? {}
  );
  const answer = (await response.json()) as Record<string, unknown>;
  for (const key of ["accessToken", "refreshToken", "pollToken"]) {
    if (typeof answer[key] === "string") secrets.add(answer[key] as string);
  }
  return { status: response.status, json: async () => answer };
};

/** A request from the person's signed-in admin page. */
function asPerson(path: string, body: unknown = {}) {
  const parsed = parseRestRoute(path.split("/"), "POST");
  return dispatchCliSignIn(
    handlers,
    new Request(`${site}/admin/api/${path}`, {
      method: "POST",
      headers: {
        "x-person": person,
        origin: site,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    parsed.method ?? "",
    parsed.routeParams ?? {}
  );
}

/** The person in the browser: approves or denies, then follows the redirect home. */
function browser(page: URL): boolean {
  if (browserAnswer === "none") return false;
  const requestId = page.searchParams.get("request") ?? "";
  pending.push(
    (async () => {
      const decided = await asPerson(
        `cli-sign-in/browser/${requestId}/${browserAnswer}`
      );
      const { redirect } = (await decided.json()) as { redirect: string };
      await fetch(redirect);
    })()
  );
  return true;
}

/** The person on their phone: reads the link the terminal printed and approves. */
async function approveFromThePrintedLink() {
  const line =
    printed.find(text => text.includes("/admin/cli-sign-in/code?code=")) ?? "";
  const code = /code=([A-Z-]+)/.exec(line)?.[1] ?? "";
  await asPerson("cli-sign-in/phone/approve", { code });
}

function deps(overrides: Partial<LoginDeps> = {}): LoginDeps {
  const record = (text: string) => {
    printed.push(text);
  };
  return {
    fetch: siteFetch,
    settingsFolder: folder,
    openStore: async () => ({
      store,
      warning: "No system keychain was found.",
    }),
    openBrowser: browser,
    listen: listenForRedirect,
    logger: {
      info: record,
      warn: record,
      error: record,
      success: record,
      debug: record,
    },
    device: () => ({ machine: "test-machine", system: "TestOS 1" }),
    // A poll's wait is the moment the person approves on their phone.
    sleep: async () => {
      await approveFromThePrintedLink();
    },
    now: Date.now,
    ...overrides,
  };
}

/** A system keychain held in memory, answering every call. */
function memoryKeychainBinding(): KeychainBinding {
  const items = new Map<string, string>();
  return {
    AsyncEntry: class {
      private readonly key: string;
      constructor(service: string, account: string) {
        this.key = `${service}\u0000${account}`;
      }
      async getPassword() {
        return items.get(this.key) ?? null;
      }
      async setPassword(value: string) {
        items.set(this.key, value);
      }
      async deletePassword() {
        return items.delete(this.key);
      }
    },
  };
}

/** What `nextly logout` runs with, over the test's own store. */
function logoutDepsFor() {
  return {
    fetch: siteFetch,
    openStore: async () => ({ store, warning: null }),
    settingsFolder: folder,
    logger: deps().logger,
    now: Date.now,
  };
}

/** Whether any printed line holds any secret seen on the way. */
function printedSecrets(): string[] {
  return [...secrets].filter(secret =>
    printed.some(line => line.includes(secret))
  );
}

/**
 * The CLI error a run ended with, its code, and what the terminal printed of
 * it, plain and with `--verbose` (its context and the stack of its deepest
 * cause), both joining the printed lines a secret is looked for in.
 */
async function failure(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    const cli = toCliError(error);
    printed.push(formatCliError(cli), formatCliError(cli, { verbose: true }));
    return cli.code;
  }
  throw new Error("the run did not fail");
}

/**
 * The site, except that the route at `route` answers `status` with `body`
 * (or, with no status, cannot be reached), as a site under load, a proxy or
 * a broken deploy might.
 */
function answering(
  route: string,
  status: number | null,
  body: Record<string, unknown> = {}
): SiteFetch {
  return async (url, init) => {
    if (new URL(url).pathname !== `/admin/api${route}`) {
      return siteFetch(url, init);
    }
    called.push(route);
    if (status === null) throw new Error("connect ECONNREFUSED");
    return { status, json: async () => body };
  };
}

/** A site whose sign-in routes all answer with a redirect to `location`. */
function redirecting(status: number, location: string): SiteFetch {
  return async (url, init) => {
    called.push(new URL(url).pathname.replace("/admin/api", ""));
    const body = init.body
      ? (JSON.parse(init.body) as Record<string, unknown>)
      : {};
    for (const key of ["codeVerifier", "pollToken", "refreshToken", "code"]) {
      if (typeof body[key] === "string") secrets.add(body[key] as string);
    }
    return {
      status,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === "location" ? location : null,
      },
      json: async () => ({}),
    };
  };
}

describe("nextly login", () => {
  it("signs in through the browser and keeps the sign-in under the site's issuer", async () => {
    await runLogin(site, {}, deps());
    const kept = await store.read(site);
    expect(kept?.issuer).toBe(site);
    expect(
      await credentials.verify(kept?.accessToken ?? "", "command")
    ).toMatchObject({
      ok: true,
      credential: { userId: person, machine: "test-machine" },
    });
    expect(printed.at(-1)).toBe(`Signed in to ${site} as user-1@example.com.`);
    expect(printedSecrets()).toEqual([]);
  });

  it("ends with SIGN_IN_DENIED when the person denies it in the browser, and keeps nothing", async () => {
    browserAnswer = "deny";
    expect(await failure(runLogin(site, {}, deps()))).toBe("SIGN_IN_DENIED");
    expect(await store.read(site)).toBeNull();
    expect(printedSecrets()).toEqual([]);
  });

  it("offers phone sign-in where no browser can be opened", async () => {
    browserAnswer = "none";
    await runLogin(site, {}, deps());
    expect(printed.join("\n")).toMatch(/sign in by phone/i);
    expect(printed.join("\n")).toMatch(
      /Check that it shows the code [A-Z]{4}-[A-Z]{4}/
    );
    expect(await store.read(site)).not.toBeNull();
    expect(printedSecrets()).toEqual([]);
  });

  it("signs in by phone with --device, opening no browser", async () => {
    let opened = false;
    await runLogin(
      site,
      { device: true },
      deps({
        openBrowser: () => {
          opened = true;
          return true;
        },
      })
    );
    expect(opened).toBe(false);
    expect(await store.read(site)).not.toBeNull();
  });

  it("ends with PHONE_SIGN_IN_OFF when the site turns phone sign-in off", async () => {
    phoneOn = false;
    expect(await failure(runLogin(site, { device: true }, deps()))).toBe(
      "PHONE_SIGN_IN_OFF"
    );
    expect(printed.join("\n")).toMatch(/does not allow phone sign-in/);
    expect(await store.read(site)).toBeNull();
  });

  it("ends with PHONE_SIGN_IN_OFF when the site turns phone sign-in off while it waits", async () => {
    expect(
      await failure(
        runLogin(
          site,
          { device: true },
          deps({
            sleep: async () => {
              phoneOn = false;
            },
          })
        )
      )
    ).toBe("PHONE_SIGN_IN_OFF");
    expect(await store.read(site)).toBeNull();
  });

  it("ends with SIGN_IN_DENIED when the person denies a phone sign-in", async () => {
    const deny = async () => {
      const line =
        printed.find(text => text.includes("/admin/cli-sign-in/code?code=")) ??
        "";
      const code = /code=([A-Z-]+)/.exec(line)?.[1] ?? "";
      await asPerson("cli-sign-in/phone/deny", { code });
    };
    expect(
      await failure(runLogin(site, { device: true }, deps({ sleep: deny })))
    ).toBe("SIGN_IN_DENIED");
    expect(await store.read(site)).toBeNull();
  });

  it("ends with SIGN_IN_SITE_UNREACHABLE when the site does not answer", async () => {
    siteUp = false;
    expect(await failure(runLogin(site, {}, deps()))).toBe(
      "SIGN_IN_SITE_UNREACHABLE"
    );
  });

  it("still opens the browser, or prints the link, for an agent with no terminal", async () => {
    const before = { agent: process.env.AI_AGENT, tty: process.stdin.isTTY };
    process.env.AI_AGENT = "an-agent";
    process.stdin.isTTY = false;
    try {
      let opened = false;
      await runLogin(
        site,
        {},
        deps({
          openBrowser: page => {
            opened = true;
            return browser(page);
          },
        })
      );
      expect(opened).toBe(true);
      browserAnswer = "none";
      printed = [];
      await runLogin(site, {}, deps());
      expect(printed.join("\n")).toContain(
        `${site}/admin/cli-sign-in/code?code=`
      );
    } finally {
      if (before.agent === undefined) delete process.env.AI_AGENT;
      else process.env.AI_AGENT = before.agent;
      process.stdin.isTTY = before.tty;
    }
  });

  it.each([
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://[::1]:3000",
  ])(
    "signs in through the browser to a site on this machine over http, %s",
    async local => {
      const opened: string[] = [];
      await runLogin(
        local,
        {},
        deps({
          openBrowser: page => {
            opened.push(page.href);
            return browser(page);
          },
        })
      );
      expect(opened).toHaveLength(1);
      expect(opened[0]?.startsWith(`${local}/admin/cli-sign-in?request=`)).toBe(
        true
      );
      expect((await store.read(local))?.issuer).toBe(local);
      expect(printedSecrets()).toEqual([]);
    }
  );

  it.each([
    [
      "http on another machine, which it never sends a sign-in over",
      "http://site.example",
    ],
    [
      "http to a name that only starts like this machine",
      "http://localhost.evil.com:3000",
    ],
    [
      "http to an address that only starts like this machine",
      "http://127.0.0.1.evil.com",
    ],
    ["no address at all", "site.example"],
  ])("ends with SIGN_IN_SITE_NOT_HTTPS for %s", async (_case, given) => {
    expect(await failure(runLogin(given, {}, deps()))).toBe(
      "SIGN_IN_SITE_NOT_HTTPS"
    );
  });

  it("ends with SIGN_IN_PAGE_NOT_ON_SITE for a page on another origin, opening nothing", async () => {
    let opened = false;
    const tampered: SiteFetch = async (url, init) => {
      const answer = await siteFetch(url, init);
      const body = (await answer.json()) as Record<string, unknown>;
      if (typeof body.page === "string")
        body.page = "https://evil.example/admin/cli-sign-in";
      return { status: answer.status, json: async () => body };
    };
    expect(
      await failure(
        runLogin(
          site,
          {},
          deps({
            fetch: tampered,
            openBrowser: () => {
              opened = true;
              return true;
            },
          })
        )
      )
    ).toBe("SIGN_IN_PAGE_NOT_ON_SITE");
    expect(opened).toBe(false);
  });

  it.each([307, 308])(
    "ends with SIGN_IN_SITE_REDIRECTED when the site answers %i, calling nothing more and keeping nothing",
    async status => {
      expect(
        await failure(
          runLogin(
            site,
            { device: true },
            deps({
              fetch: redirecting(status, "https://elsewhere.example/start"),
            })
          )
        )
      ).toBe("SIGN_IN_SITE_REDIRECTED");
      expect(called).toEqual(["/cli-sign-in/phone"]);
      expect(printed.join("\n")).toContain("https://elsewhere.example");
      expect(await store.read(site)).toBeNull();
    }
  );

  it("revokes the earlier sign-in on the site when signing in to it again", async () => {
    await runLogin(site, {}, deps());
    const first = await store.read(site);
    await runLogin(site, {}, deps());
    const second = await store.read(site);
    if (!first || !second) throw new Error("not signed in");
    expect(second.credentialId).not.toBe(first.credentialId);
    expect(
      await credentials.verify(first.accessToken, "command")
    ).toMatchObject({ ok: false });
    expect(
      await credentials.verify(second.accessToken, "command")
    ).toMatchObject({ ok: true });
    expect(printedSecrets()).toEqual([]);
  });

  it("revokes an earlier sign-in whose access token has ended, renewing it only to revoke it", async () => {
    await runLogin(site, {}, deps());
    const first = await store.read(site);
    if (!first) throw new Error("not signed in");
    await store.write({
      ...first,
      accessTokenExpiresAt: new Date(0).toISOString(),
    });
    await runLogin(site, {}, deps());
    const second = await store.read(site);
    expect(second?.credentialId).not.toBe(first.credentialId);
    expect(
      await credentials.verify(first.accessToken, "command")
    ).toMatchObject({ ok: false });
    expect(
      await credentials.verify(second?.accessToken ?? "", "command")
    ).toMatchObject({ ok: true });
  });

  it("keeps the new sign-in, and says so, when the earlier one cannot be revoked", async () => {
    await runLogin(site, {}, deps());
    const first = await store.read(site);
    printed = [];
    await runLogin(
      site,
      {},
      deps({ fetch: answering("/cli-sign-in/sign-out", null) })
    );
    const second = await store.read(site);
    expect(second?.credentialId).not.toBe(first?.credentialId);
    expect(printed.join("\n")).toMatch(
      /earlier sign-in to https:\/\/site\.example could not be revoked/
    );
    expect(printedSecrets()).toEqual([]);
  });

  it("revokes the new sign-in on the site when it cannot be kept here", async () => {
    // The keychain refuses the write, the disk is full: nothing here would
    // hold the sign-in, so nothing could ever revoke it later.
    const refusing: SignInStore = {
      ...store,
      replace: async () => {
        throw new Error("the keychain refused the write");
      },
    };
    expect(
      await failure(
        runLogin(
          site,
          {},
          deps({ openStore: async () => ({ store: refusing, warning: null }) })
        )
      )
    ).toBe("UNEXPECTED_ERROR");
    expect(called.at(-1)).toBe("/cli-sign-in/sign-out");
    expect(await credentials.listFor(person)).toEqual([]);
    expect(printedSecrets()).toEqual([]);
  });

  it("revokes the earlier sign-in too when keeping the new one replaced it and then failed", async () => {
    // A keychain that takes the new sign-in, over the earlier one, and then
    // fails on what follows (a damaged fallback file left beside it): no
    // copy of the earlier sign-in is kept any more, so it is signed out on
    // the site with the new one.
    await runLogin(site, {}, deps());
    const first = await store.read(site);
    if (!first) throw new Error("not signed in");
    const halfDone: SignInStore = {
      ...store,
      replace: async signIn => {
        await store.replace(signIn);
        throw new Error("the fallback file is damaged");
      },
    };
    expect(
      await failure(
        runLogin(
          site,
          {},
          deps({ openStore: async () => ({ store: halfDone, warning: null }) })
        )
      )
    ).toBe("UNEXPECTED_ERROR");
    expect(
      await credentials.verify(first.accessToken, "command")
    ).toMatchObject({ ok: false });
    expect(await credentials.listFor(person)).toEqual([]);
    // Nor is the revoked new sign-in left where the write put it.
    expect(await store.read(site)).toBeNull();
    expect(printedSecrets()).toEqual([]);
  });

  it("revokes the new sign-in when the site's lock is held past its wait", async () => {
    // Another command still holds the lock (its process runs, its lease is
    // fresh): the keep never starts, and the sign-in just made must not be
    // left live with no copy kept.
    const lock = renewalLockPath(folder, site);
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, `${process.pid} 0f1e2d3c-4b5a-4968-8776-655443322110`);
    expect(await failure(runLogin(site, {}, deps({ lockWaitMs: 100 })))).toBe(
      "UNEXPECTED_ERROR"
    );
    expect(await credentials.listFor(person)).toEqual([]);
    expect(printedSecrets()).toEqual([]);
  });

  it("revokes the new sign-in when reading what it replaces fails under the lock", async () => {
    let reads = 0;
    const failsSecondRead: SignInStore = {
      ...store,
      // The first read, before the site is asked, answers; the one under the
      // lock, at the moment of keeping, fails.
      readEach: async issuer => {
        reads++;
        if (reads > 1) throw new Error("the keychain stopped answering");
        return store.readEach(issuer);
      },
    };
    expect(
      await failure(
        runLogin(
          site,
          {},
          deps({
            openStore: async () => ({ store: failsSecondRead, warning: null }),
          })
        )
      )
    ).toBe("UNEXPECTED_ERROR");
    expect(await credentials.listFor(person)).toEqual([]);
  });

  it("leaves the earlier sign-in standing when the new one could not be written at all", async () => {
    await runLogin(site, {}, deps());
    const first = await store.read(site);
    if (!first) throw new Error("not signed in");
    const refusing: SignInStore = {
      ...store,
      replace: async () => {
        throw new Error("the keychain refused the write");
      },
    };
    await failure(
      runLogin(
        site,
        {},
        deps({ openStore: async () => ({ store: refusing, warning: null }) })
      )
    );
    expect(await store.read(site)).toEqual(first);
    expect(
      await credentials.verify(first.accessToken, "command")
    ).toMatchObject({ ok: true });
  });

  it("keeps one sign-in, and revokes the other, when two logins to one site overlap", async () => {
    // Both start before either is approved, so each finds no earlier
    // sign-in; whichever keeps its own last must revoke the one it displaced.
    await Promise.all([runLogin(site, {}, deps()), runLogin(site, {}, deps())]);
    const kept = await store.read(site);
    const live = await credentials.listFor(person);
    expect(live.map(held => held.credentialId)).toEqual([kept?.credentialId]);
  });

  it("signs out every sign-in kept through a keychain outage, the keychain's and the file's", async () => {
    // Signed in with the keychain answering; signed in again while it did
    // not, which kept the new sign-in in the file; then signed out with the
    // keychain back: both are revoked, and nothing is left kept.
    const keychain = memoryKeychainBinding();
    const withKeychain = async () =>
      openSignInStore({
        settingsFolder: folder,
        projectFolder: project,
        loadBinding: async () => keychain,
      });
    const withoutKeychain = async () =>
      openSignInStore({
        settingsFolder: folder,
        projectFolder: project,
        loadBinding: async () => {
          throw new Error("the keychain did not answer");
        },
      });
    await runLogin(site, {}, deps({ openStore: withKeychain }));
    const inKeychain = await (await withKeychain()).store.read(site);
    await runLogin(site, {}, deps({ openStore: withoutKeychain }));
    const inFile = await (await withoutKeychain()).store.read(site);
    if (!inKeychain || !inFile) throw new Error("not signed in twice");
    await runLogout(site, {}, { ...logoutDepsFor(), openStore: withKeychain });
    for (const signIn of [inKeychain, inFile]) {
      expect(
        await credentials.verify(signIn.accessToken, "command")
      ).toMatchObject({ ok: false });
    }
    expect(await (await withKeychain()).store.readEach(site)).toEqual([]);
  });

  it("keeps the new sign-in, says so, and still revokes the next earlier copy when one cannot be renewed to be revoked", async () => {
    // Two earlier copies, kept through a keychain outage: the keychain's,
    // due for renewal, and the file's. Another command takes the site's lock
    // the moment the keep gives it back, so the keychain's copy cannot be
    // renewed to be revoked. The file's copy is still revoked, and the login
    // succeeds.
    const keychain = memoryKeychainBinding();
    const withKeychain = async () =>
      openSignInStore({
        settingsFolder: folder,
        projectFolder: project,
        loadBinding: async () => keychain,
      });
    const withoutKeychain = async () =>
      openSignInStore({
        settingsFolder: folder,
        projectFolder: project,
        loadBinding: async () => {
          throw new Error("the keychain did not answer");
        },
      });
    await runLogin(site, {}, deps({ openStore: withKeychain }));
    const inKeychain = await (await withKeychain()).store.read(site);
    await runLogin(site, {}, deps({ openStore: withoutKeychain }));
    const inFile = await (await withoutKeychain()).store.read(site);
    if (!inKeychain || !inFile) throw new Error("not signed in twice");
    const { store: both } = await withKeychain();
    await both.write({
      ...inKeychain,
      accessTokenExpiresAt: new Date(0).toISOString(),
    });
    const lock = renewalLockPath(folder, site);
    const takenOnRelease: SignInStore = {
      ...both,
      replace: async signIn => {
        await both.replace(signIn);
        // Another command's token, which the keep's release leaves where it
        // is: a release removes only its own.
        writeFileSync(
          lock,
          `${process.pid} 0f1e2d3c-4b5a-4968-8776-655443322110`
        );
      },
    };
    printed = [];
    await runLogin(
      site,
      {},
      deps({
        openStore: async () => ({ store: takenOnRelease, warning: null }),
        lockWaitMs: 100,
      })
    );
    const kept = await both.read(site);
    if (!kept) throw new Error("the new sign-in was not kept");
    expect([inKeychain.credentialId, inFile.credentialId]).not.toContain(
      kept.credentialId
    );
    expect(await credentials.verify(kept.accessToken, "command")).toMatchObject(
      { ok: true }
    );
    expect(
      await credentials.verify(inFile.accessToken, "command")
    ).toMatchObject({ ok: false });
    expect(printed.join("\n")).toMatch(
      /earlier sign-in to https:\/\/site\.example could not be revoked: it could not be renewed first/
    );
    expect(printedSecrets()).toEqual([]);
  });

  it("opens where it keeps sign-ins before starting one, so a refusal there leaves nothing live on the site", async () => {
    writeFileSync(store.location, "{damaged", { mode: 0o600 });
    expect(await failure(runLogin(site, {}, deps()))).toBe(
      "SIGN_IN_FILE_DAMAGED"
    );
    expect(called).toEqual([]);
  });

  it("waits its own ten minutes for a phone approval, whatever the site's clock says", async () => {
    // A site whose clock is far behind this machine's: its sign-in ends,
    // by its own clock, long before this machine's now.
    const behind: SiteFetch = async (url, init) => {
      const answer = await siteFetch(url, init);
      const body = (await answer.json()) as Record<string, unknown>;
      if (typeof body.expiresAt === "string") {
        body.expiresAt = new Date(0).toISOString();
      }
      return { status: answer.status, json: async () => body };
    };
    await runLogin(site, { device: true }, deps({ fetch: behind }));
    expect(await store.read(site)).not.toBeNull();
  });

  /** The site, with the phone start's or the finish's answer changed. */
  function answeringWith(change: (body: Record<string, unknown>) => void) {
    const changed: SiteFetch = async (url, init) => {
      const answer = await siteFetch(url, init);
      const body = (await answer.json()) as Record<string, unknown>;
      change(body);
      return { status: answer.status, json: async () => body };
    };
    return changed;
  }

  it.each([
    ["nothing at all", 0, 1_000],
    ["less than nothing", -5, 1_000],
    ["longer than the whole wait", 1e9, 60_000],
  ])(
    "waits between polls neither less than a second nor more than a minute when the site asks for %s",
    async (_case, intervalSeconds, expected) => {
      const waits: number[] = [];
      await runLogin(
        site,
        { device: true },
        deps({
          fetch: answeringWith(body => {
            if ("intervalSeconds" in body)
              body.intervalSeconds = intervalSeconds;
          }),
          sleep: async ms => {
            waits.push(ms);
            await approveFromThePrintedLink();
          },
        })
      );
      expect(waits[0]).toBe(expected);
    }
  );

  it("refuses a phone code that is not one, printing nothing of it", async () => {
    expect(
      await failure(
        runLogin(
          site,
          { device: true },
          deps({
            fetch: answeringWith(body => {
              if (typeof body.userCode === "string") {
                body.userCode = "\u001b[2J\u001b[1;1HBCDF-GHJK";
              }
            }),
          })
        )
      )
    ).toBe("SIGN_IN_NOT_STARTED");
    expect(printed.join("\n")).not.toContain("\u001b");
  });

  it("prints no control character the site's email for the person carries", async () => {
    await runLogin(
      site,
      {},
      deps({
        fetch: answeringWith(body => {
          if (body.status === "signed-in") {
            body.email = "user-1\u001b]0;evil\u0007@example.com";
          }
        }),
      })
    );
    // The line naming who it is signed in as, where the email is printed.
    expect(printed.at(-1)).toContain("Signed in to");
    expect(printed.at(-1)).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/u);
  });

  it("prints no control character a site's message carries", async () => {
    const hostile: SiteFetch = async () => ({
      status: 400,
      json: async () => ({
        error: { message: "Refused\u001b[2J\u001b[1;1HApproved" },
      }),
    });
    await failure(runLogin(site, { device: true }, deps({ fetch: hostile })));
    expect(printed.join("\n")).not.toContain("\u001b");
  });

  it("with --dry-run, says what it would do, calls no site and keeps nothing", async () => {
    let opened = false;
    await runLogin(
      site,
      { dryRun: true },
      deps({
        openBrowser: () => {
          opened = true;
          return true;
        },
      })
    );
    expect(called).toEqual([]);
    expect(opened).toBe(false);
    expect(await store.read(site)).toBeNull();
    expect(printed).toEqual([
      `Would run a sign-in to ${site} through the browser, or by phone where no browser opens`,
      `Would write the sign-in to ${store.location}`,
      "Dry run: nothing was changed.",
    ]);
  });

  it("has no option that takes a password or a token", () => {
    const program = new Command();
    registerLoginCommands(program);
    for (const command of program.commands) {
      for (const option of command.options) {
        expect(option.long ?? "").not.toMatch(
          /pass|token|secret|key|credential/i
        );
      }
      expect(
        command.registeredArguments.map(argument => argument.name())
      ).toEqual(["site"]);
    }
  });
});

describe("nextly logout", () => {
  const logoutDeps = () => ({
    fetch: siteFetch,
    openStore: async () => ({ store, warning: null }),
    settingsFolder: folder,
    logger: deps().logger,
    now: Date.now,
  });

  it("revokes the sign-in on the site, so its token is refused, and forgets it here", async () => {
    await runLogin(site, {}, deps());
    const kept = await store.read(site);
    await runLogout(site, {}, logoutDeps());
    expect(
      await credentials.verify(kept?.accessToken ?? "", "command")
    ).toMatchObject({ ok: false });
    expect(await store.read(site)).toBeNull();
    expect(printed.at(-1)).toBe(`Signed out of ${site}.`);
    expect(printedSecrets()).toEqual([]);
  });

  it("renews an access token past its end before revoking with it", async () => {
    await runLogin(site, {}, deps());
    const kept = await store.read(site);
    if (!kept) throw new Error("not signed in");
    await store.write({
      ...kept,
      accessTokenExpiresAt: new Date(0).toISOString(),
    });
    called = [];
    await runLogout(site, {}, logoutDeps());
    expect(called).toEqual(["/cli-sign-in/renew", "/cli-sign-in/sign-out"]);
    expect(await credentials.verify(kept.accessToken, "command")).toMatchObject(
      { ok: false }
    );
  });

  it("forgets the sign-in here and ends with SIGN_OUT_SITE_UNREACHABLE when the site does not answer", async () => {
    await runLogin(site, {}, deps());
    siteUp = false;
    expect(await failure(runLogout(site, {}, logoutDeps()))).toBe(
      "SIGN_OUT_SITE_UNREACHABLE"
    );
    expect(await store.read(site)).toBeNull();
    expect(printed.join("\n")).toMatch(/removed from this machine only/);
    expect(printedSecrets()).toEqual([]);
  });

  it("forgets the sign-in here and ends with SIGN_IN_SITE_REDIRECTED when the site redirects the revoke, sending the token on nowhere", async () => {
    await runLogin(site, {}, deps());
    called = [];
    expect(
      await failure(
        runLogout(
          site,
          {},
          {
            ...logoutDeps(),
            fetch: redirecting(
              308,
              "http://site.example/admin/api/cli-sign-in/sign-out"
            ),
          }
        )
      )
    ).toBe("SIGN_IN_SITE_REDIRECTED");
    expect(called).toEqual(["/cli-sign-in/sign-out"]);
    // Signed out here, and told plainly that the site never revoked it.
    expect(await store.read(site)).toBeNull();
    expect(printed.join("\n")).toContain(
      `✗ ${site} answered with a redirect (308) to http://site.example, so the sign-in is removed from this machine only.`
    );
    expect(printedSecrets()).toEqual([]);
  });

  it("forgets the sign-in here when the site redirects the renewal logout makes first", async () => {
    await runLogin(site, {}, deps());
    const kept = await store.read(site);
    if (!kept) throw new Error("not signed in");
    await store.write({
      ...kept,
      accessTokenExpiresAt: new Date(0).toISOString(),
    });
    called = [];
    expect(
      await failure(
        runLogout(
          site,
          {},
          {
            ...logoutDeps(),
            fetch: redirecting(307, "https://elsewhere.example/renew"),
          }
        )
      )
    ).toBe("SIGN_IN_SITE_REDIRECTED");
    expect(called).toEqual(["/cli-sign-in/renew"]);
    expect(await store.read(site)).toBeNull();
    expect(printed.join("\n")).toMatch(/removed from this machine only/);
    expect(printedSecrets()).toEqual([]);
  });

  it("names a damaged sign-in file without quoting any of it, plain or with --verbose", async () => {
    // A token at the very start, where the JSON parser's own message would
    // quote the first characters of what it could not read.
    const token = "QQQQ-start-of-a-damaged-file";
    writeFileSync(store.location, `${token}{"damaged":`, { mode: 0o600 });
    expect(await failure(runLogout(site, {}, logoutDeps()))).toBe(
      "SIGN_IN_FILE_DAMAGED"
    );
    const output = printed.join("\n");
    expect(output).toContain(store.location);
    expect(output).not.toContain(token.slice(0, 5));
  });

  it("signs out plainly when the site had already ended the sign-in", async () => {
    await runLogin(site, {}, deps());
    const kept = await store.read(site);
    if (!kept) throw new Error("not signed in");
    await credentials.revoke(
      { credentialId: kept.credentialId, userId: person },
      "revoked"
    );
    printed = [];
    await runLogout(site, {}, logoutDeps());
    expect(await store.read(site)).toBeNull();
    expect(printed.at(-1)).toBe(`Signed out of ${site}.`);
  });

  it.each([
    ["a 500 from the revoke", "/cli-sign-in/sign-out", 500, false],
    ["a 429 from the revoke", "/cli-sign-in/sign-out", 429, false],
    [
      "a proxy's own 401, which is not the site's refusal",
      "/cli-sign-in/sign-out",
      401,
      false,
    ],
    [
      "a 503 from the renewal before the revoke",
      "/cli-sign-in/renew",
      503,
      true,
    ],
  ])(
    "forgets the sign-in here and says the site did not revoke it, on %s",
    async (_case, route, status, due) => {
      await runLogin(site, {}, deps());
      const kept = await store.read(site);
      if (!kept) throw new Error("not signed in");
      if (due) {
        await store.write({
          ...kept,
          accessTokenExpiresAt: new Date(0).toISOString(),
        });
      }
      printed = [];
      expect(
        await failure(
          runLogout(
            site,
            {},
            {
              ...logoutDeps(),
              fetch: answering(route, status),
            }
          )
        )
      ).toBe("SIGN_OUT_SITE_UNREACHABLE");
      expect(await store.read(site)).toBeNull();
      expect(printed.join("\n")).toContain(`it answered ${status}`);
      expect(printed.join("\n")).not.toContain("Signed out of");
      // The site never revoked it: the sign-in still works there.
      expect(
        await credentials.verify(kept.accessToken, "command")
      ).toMatchObject({ ok: true });
    }
  );

  it("never removes a sign-in a login kept while logout was signing out the one before it", async () => {
    await runLogin(site, {}, deps());
    const first = await store.read(site);
    if (!first) throw new Error("not signed in");
    // While logout revokes the sign-in it read, another command signs in
    // to the same site and keeps a new one.
    let keptMeanwhile: StoredSignIn | null = null;
    let once = false;
    const meanwhile: SiteFetch = async (url, init) => {
      if (
        !once &&
        new URL(url).pathname === "/admin/api/cli-sign-in/sign-out"
      ) {
        once = true;
        await runLogin(site, {}, deps());
        keptMeanwhile = await store.read(site);
      }
      return siteFetch(url, init);
    };
    await runLogout(site, {}, { ...logoutDepsFor(), fetch: meanwhile });
    const kept = keptMeanwhile as StoredSignIn | null;
    if (!kept) throw new Error("no login ran meanwhile");
    expect(await store.read(site)).toEqual(kept);
    expect(await credentials.verify(kept.accessToken, "command")).toMatchObject(
      { ok: true }
    );
    expect(
      await credentials.verify(first.accessToken, "command")
    ).toMatchObject({ ok: false });
  });

  it("says so when this command line is not signed in", async () => {
    await runLogout(site, {}, logoutDeps());
    expect(printed.join("\n")).toMatch(/not signed in/);
  });

  it("does not claim there is no sign-in when the keychain could not be checked", async () => {
    // The keychain did not answer, so only the file was looked in: a sign-in
    // kept in the keychain earlier may still be there.
    await runLogout(
      site,
      {},
      {
        ...logoutDeps(),
        openStore: async () => ({
          store,
          warning: "No system keychain was found.",
        }),
      }
    );
    const said = printed.join("\n");
    expect(said).not.toMatch(/is not signed in to/);
    expect(said).toMatch(/keychain could not be checked/);
  });

  it("with --dry-run, says what it would do, calls no site and removes nothing", async () => {
    await runLogin(site, {}, deps());
    const kept = await store.read(site);
    called = [];
    printed = [];
    await runLogout(site, { dryRun: true }, logoutDeps());
    expect(called).toEqual([]);
    expect(await store.read(site)).toEqual(kept);
    expect(
      await credentials.verify(kept?.accessToken ?? "", "command")
    ).toMatchObject({ ok: true });
    expect(printed).toEqual([
      `Would run a revoke of this command line's sign-in on ${site}`,
      `Would remove the sign-in from ${store.location}`,
      "Dry run: nothing was changed.",
    ]);
  });
});

describe("renewing a sign-in", () => {
  const renewDeps = () => ({
    store,
    settingsFolder: folder,
    fetch: siteFetch,
    now: Date.now,
  });

  /** Sign in, then mark the stored access token as past its end. */
  async function signedInAndDue() {
    await runLogin(site, {}, deps());
    const kept = await store.read(site);
    if (!kept) throw new Error("not signed in");
    const due = { ...kept, accessTokenExpiresAt: new Date(0).toISOString() };
    await store.write(due);
    called = [];
    return due;
  }

  it("renews an access token past its end and keeps the new sign-in", async () => {
    const due = await signedInAndDue();
    const fresh = await freshSignIn(due, renewDeps());
    if (fresh.kind !== "fresh") throw new Error(fresh.kind);
    expect(called).toEqual(["/cli-sign-in/renew"]);
    expect(fresh.signIn.refreshToken).not.toBe(due.refreshToken);
    expect((await store.read(site))?.refreshToken).toBe(
      fresh.signIn.refreshToken
    );
    expect(
      await credentials.verify(fresh.signIn.accessToken, "command")
    ).toMatchObject({ ok: true });
  });

  it("renews a sign-in no longer kept here only in memory, never writing it over the one kept since", async () => {
    const due = await signedInAndDue();
    // Another login kept a new sign-in for the site meanwhile, in its place.
    const since = {
      ...due,
      credentialId: "kept-since",
      refreshToken: "kept-since-refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    };
    await store.write(since);
    const fresh = await freshSignIn(due, renewDeps());
    if (fresh.kind !== "fresh") throw new Error(fresh.kind);
    expect(called).toEqual(["/cli-sign-in/renew"]);
    // The renewal is usable (to revoke it, say), and the kept one is untouched.
    expect(
      await credentials.verify(fresh.signIn.accessToken, "command")
    ).toMatchObject({ ok: true });
    expect(await store.read(site)).toMatchObject({
      credentialId: "kept-since",
      refreshToken: "kept-since-refresh",
    });
  });

  it("keeps a sign-in a login wrote while the renewal was on its way, not the renewal", async () => {
    const due = await signedInAndDue();
    const since = {
      ...due,
      credentialId: "kept-mid-renewal",
      refreshToken: "kept-mid-renewal-refresh",
    };
    // A login (which takes no renewal lock) replaces the sign-in while the
    // site is answering the renewal.
    const racing: SiteFetch = async (url, init) => {
      await store.write(since);
      return siteFetch(url, init);
    };
    const fresh = await freshSignIn(due, { ...renewDeps(), fetch: racing });
    if (fresh.kind !== "fresh") throw new Error(fresh.kind);
    expect(await store.read(site)).toMatchObject({
      credentialId: "kept-mid-renewal",
    });
  });

  it("renews once when two commands find it due at once, and the sign-in stands", async () => {
    const due = await signedInAndDue();
    const [first, second] = await Promise.all([
      freshSignIn(due, renewDeps()),
      freshSignIn(due, renewDeps()),
    ]);
    expect(called).toEqual(["/cli-sign-in/renew"]);
    if (first.kind !== "fresh" || second.kind !== "fresh")
      throw new Error("not fresh");
    expect(
      await credentials.verify(second.signIn.accessToken, "command")
    ).toMatchObject({ ok: true });
  });

  it("ends with SIGN_IN_SITE_REDIRECTED when the site redirects the renewal, sending the refresh token on nowhere", async () => {
    const due = await signedInAndDue();
    expect(
      await failure(
        freshSignIn(due, {
          ...renewDeps(),
          fetch: redirecting(307, "https://elsewhere.example/renew"),
        })
      )
    ).toBe("SIGN_IN_SITE_REDIRECTED");
    expect(called).toEqual(["/cli-sign-in/renew"]);
    expect(printedSecrets()).toEqual([]);
  });

  it("calls nothing while the access token is still good", async () => {
    await runLogin(site, {}, deps());
    const kept = await store.read(site);
    if (!kept) throw new Error("not signed in");
    called = [];
    expect((await freshSignIn(kept, renewDeps())).kind).toBe("fresh");
    expect(called).toEqual([]);
  });
});
