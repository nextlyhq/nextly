/**
 * Whatever the installer prints goes through `scrubbed`: a connection
 * string's password and its secret query values never reach the screen or a
 * CI log, in any spelling, while the host, the port and the database name
 * stay, so a message still says which server it is about. The cases here are
 * the spellings a password reaches a message in, and the program's last
 * stop, which prints whatever no step caught.
 */
import { Readable } from "node:stream";
import { inspect } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { scrubbed } from "../lib/connection-string";
import { buildProgram } from "../program";

vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);

// Obviously fake credentials, put together here so no fixture line reads as
// a connection string with a password in it.
const USER = "alice";
const PASSWORD = "fake-pass";
const HOST = "db.example.com";
const urlOf = (scheme: string, password: string, rest = ":5432/app") =>
  `${scheme}://${USER}:${password}@${HOST}${rest}`;

describe("scrubbed: the one function every printed line goes through", () => {
  it.each(["postgres", "postgresql", "mysql", "mysql2", "pg+tls"])(
    "masks the password of a %s:// string, keeping its host, port and database",
    scheme => {
      const url = urlOf(scheme, PASSWORD);
      const expected = `${scheme}://***@${HOST}:5432/app`;
      // The run's own string, and the same string met in another message.
      expect(scrubbed(`could not open ${url}`, [], url)).toBe(
        `could not open ${expected}`
      );
      expect(scrubbed(`could not open ${url}`, [])).toBe(
        `could not open ${expected}`
      );
    }
  );

  it("masks secret query values standing alone at any length, and leaves short ordinary words", () => {
    // Two characters: short enough to be an ordinary word for any other key.
    for (const key of [
      "password",
      "sslpassword",
      "pass",
      "password2",
      "authToken",
      "api_key",
    ]) {
      const url = `postgres://${HOST}/app?sslmode=require&${key}=zq`;
      expect(scrubbed(`${key} "zq" was refused`, [], url), key).toBe(
        `${key} "***" was refused`
      );
    }
    // A short value of a key that holds no secret is masked only as
    // `key=value`, so a message's own words keep their meaning.
    const timeout = `postgres://${HOST}/app?connect_timeout=1`;
    expect(scrubbed("exit code 1", [], timeout)).toBe("exit code 1");
  });

  it("masks an encoded password as written, decoded, and as URL writes it back", () => {
    // `p@ss:wo/rd`, encoded as a connection string needs it.
    const encoded = urlOf("postgresql", "p%40ss%3Awo%2Frd");
    const said = scrubbed(
      "refused p%40ss%3Awo%2Frd, that is p@ss:wo/rd",
      [],
      encoded
    );
    expect(said).not.toMatch(/p%40ss|p@ss|wo\/rd/);
    // A password typed with `^` or a space, which the drivers read through
    // `URL`: a URL they print carries it as `%5E` or `%20`.
    for (const [typed, spelt] of [
      ["fake^pass", "fake%5Epass"],
      ["fake pass", "fake%20pass"],
    ]) {
      const url = urlOf("postgres", typed);
      const shown = new URL(url);
      expect(shown.password).toBe(spelt);
      const out = scrubbed(
        `password ${shown.password} for ${shown.href}`,
        [],
        url
      );
      expect(out, typed).not.toContain(spelt);
      expect(out, typed).toContain(HOST);
    }
  });

  it("masks every part of a password holding a space or a quote, in a URL it was not handed", () => {
    for (const password of [
      "fake pass-tail",
      'fake"pass-tail',
      "fake'pass-tail",
    ]) {
      const url = urlOf("postgres", password);
      const said = scrubbed(`could not open ${url} (ECONNREFUSED)`, []);
      expect(said, password).toBe(
        `could not open postgres://***@${HOST}:5432/app (ECONNREFUSED)`
      );
    }
    // A query value cut short by a space: the rest of its line is masked.
    const query = `postgres://${HOST}/app?password=fake pass-tail`;
    expect(scrubbed(`could not open ${query}`, [])).toBe(
      `could not open postgres://${HOST}/app?***`
    );
  });

  it("reads a URL inside a query value as part of the string, not a URL of its own", () => {
    expect(
      scrubbed(
        "could not open postgres://db.example/app?password=https://private.example/secret-tail",
        []
      )
    ).toBe("could not open postgres://db.example/app?***");
  });

  it("reads a URL-shaped password before the @ as part of the string, not a URL of its own", () => {
    const password = "https://private.example/secret-tail";
    expect(
      scrubbed(`could not open postgres://${USER}:${password}@${HOST}/app`, [])
    ).toBe(`could not open postgres://***@${HOST}/app`);
  });

  it("masks a connection string that is no URL whole, and never throws", () => {
    expect(
      scrubbed("could not read fake-pass-only", [], "fake-pass-only")
    ).toBe("could not read ***");
    // Unreadable as a URL, the halves of what reads as a login are masked too.
    expect(
      scrubbed("refused fake-pass", [], `${USER}:${PASSWORD}@${HOST}`)
    ).toBe("refused ***");
    for (const odd of [
      "%",
      "://",
      "@@",
      "postgres://",
      "postgres://@",
      "%E0%A4%A",
    ]) {
      expect(() => scrubbed(`reading ${odd} failed`, [odd], odd)).not.toThrow();
    }
  });
});

describe("the program's last stop prints no password", () => {
  /** Runs the command with a scaffold that fails with `message`. */
  async function failingRun(args: string[], message: () => string) {
    const printed: string[] = [];
    for (const method of ["log", "error", "warn", "info"] as const) {
      vi.spyOn(console, method).mockImplementation((...parts) => {
        printed.push(parts.map(String).join(" "));
      });
    }
    let thrown: unknown;
    try {
      await buildProgram({
        stdin: Readable.from([]),
        createNextly: async () => {
          throw new Error(message());
        },
      })
        .exitOverride()
        .configureOutput({
          writeOut: text => printed.push(text),
          writeErr: text => printed.push(text),
        })
        .parseAsync(args, { from: "user" });
    } catch (error) {
      thrown = error;
    }
    // Rethrown, Node prints it as `inspect` shows it: message, stack and all.
    return { printed: printed.join("\n"), thrown: inspect(thrown) };
  }

  const FLAGS = ["my-app", "--db", "postgres", "--yes", "--dry-run"];

  beforeEach(() => {
    process.exitCode = undefined;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
  });

  it("an error quoting the DATABASE_URL the run took is rethrown masked", async () => {
    vi.stubEnv("DATABASE_URL", urlOf("postgres", PASSWORD));
    const run = await failingRun(
      FLAGS,
      () => `could not open ${process.env.DATABASE_URL ?? ""}`
    );
    expect(run.thrown).toContain(`postgres://***@${HOST}:5432/app`);
    expect(run.thrown).not.toContain(PASSWORD);
    expect(run.printed).not.toContain(PASSWORD);
  });

  it("an error quoting another URL whose password holds a space prints none of it", async () => {
    vi.stubEnv("DATABASE_URL", "");
    const run = await failingRun(
      [...FLAGS, "--database-url", `postgresql://${HOST}:5432/app`],
      () => `could not open ${urlOf("postgres", "fake pass-tail", "/other")}`
    );
    expect(run.printed).toContain(
      `Error: could not open postgres://***@${HOST}/other`
    );
    expect(run.printed).not.toMatch(/fake|pass-tail/);
  });
});
