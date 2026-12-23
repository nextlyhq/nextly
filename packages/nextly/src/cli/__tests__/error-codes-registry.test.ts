/**
 * The CLI's error codes are a published surface: each has one cause, keeps it once released, and
 * has a docs page; and every error a command can end with reaches one of them.
 *
 * `released-codes.json` is the checked-in list of released codes with the cause each stands for.
 * Removing or renaming a code, or giving it another cause, fails here; so does adding one without
 * listing it, so the list is never behind what ships.
 *
 * @module cli/__tests__/error-codes-registry.test
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NEXTLY_ERROR_STATUS } from "../../errors/error-codes";
import {
  CLI_ERROR_CODES,
  cliErrorSlug,
  formatCliError,
  toCliError,
  type CliErrorCode,
} from "../errors";
import type { CliCodeDefinition } from "../errors/define";
import { CLI_ERROR_MAPPINGS } from "../errors/from-thrown";
import { CLI_ERROR_AREAS } from "../errors/registry";
import releasedCodes from "../errors/released-codes.json";

import { createProgram } from "../program";

import { ERROR_CASES } from "./error-cases";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, "..", "..");
const REPO = join(SRC, "..", "..", "..");
const DOCS = join(REPO, "docs", "cli", "errors");

const codes = Object.keys(CLI_ERROR_CODES) as CliErrorCode[];
const released = releasedCodes as Record<string, string>;

/** Every non-test TypeScript file under `dir`. */
function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "__tests__" || name === "__snapshots__") continue;
      files.push(...sourceFiles(path));
    } else if (name.endsWith(".ts") && !/\.test(-d)?\.ts$/.test(name)) {
      files.push(path);
    }
  }
  return files;
}

describe("the CLI's error codes", () => {
  it("no two causes share a code", () => {
    // Each code is declared once: one declared in two areas would keep only the later cause.
    const declared = CLI_ERROR_AREAS.flatMap(area => Object.keys(area));
    expect(declared.filter((code, i) => declared.indexOf(code) !== i)).toEqual(
      []
    );

    // One code per cause: two codes stating the same cause would be one cause under two names.
    const causes = codes.map(code => CLI_ERROR_CODES[code].cause);
    expect(new Set(causes).size).toBe(causes.length);
    for (const cause of causes) expect(cause).toMatch(/^\S.*\.$/);

    // And one reading per error: two fallback mappings for one code and reason would leave which
    // code the error ends as to the order of the registry.
    const fallbacks = CLI_ERROR_MAPPINGS.filter(
      m => m.when === undefined && m.issue === undefined
    ).map(m => `${m.code}#${m.reason ?? ""}`);
    expect(fallbacks.filter((key, i) => fallbacks.indexOf(key) !== i)).toEqual(
      []
    );
  });

  it("every released code is still present with its meaning", () => {
    // The codes the guides already document keep their spelling.
    expect(released).toHaveProperty("MIGRATION_TAMPERED");
    expect(released).toHaveProperty("MIGRATION_MISSING");

    const now = Object.fromEntries(
      codes.map(code => [code, CLI_ERROR_CODES[code].cause])
    );
    for (const [code, cause] of Object.entries(released)) {
      expect(now[code], `${code} was released and must stay`).toBe(cause);
    }
    // A code not yet listed would ship unprotected.
    expect(codes.filter(code => !(code in released))).toEqual([]);
  });

  it("uses an HTTP error code's name only for the error that code names", () => {
    // The REST API's codes are a surface of their own. A CLI code spelt like one must be the CLI
    // reading of that same error, never another cause under a name scripts already match on.
    const http = new Set(Object.keys(NEXTLY_ERROR_STATUS));
    for (const code of codes.filter(c => http.has(c))) {
      const from = CLI_ERROR_MAPPINGS.filter(m => m.to === code).map(
        m => m.code
      );
      expect(from, code).toContain(code);
    }
  });

  it("every code the CLI can print has a docs page", () => {
    const index = readFileSync(join(DOCS, "index.mdx"), "utf8");
    const meta = JSON.parse(readFileSync(join(DOCS, "meta.json"), "utf8")) as {
      pages: string[];
    };
    for (const code of codes) {
      const slug = cliErrorSlug(code);
      const path = join(DOCS, `${slug}.mdx`);
      expect(existsSync(path), `${relative(REPO, path)} for ${code}`).toBe(
        true
      );
      const page = readFileSync(path, "utf8");
      expect(page, code).toMatch(new RegExp(`^title: ${code}$`, "m"));
      expect(page, code).toContain(CLI_ERROR_CODES[code].cause);
      for (const section of ["## Cause", "## Fix", "## Example"]) {
        expect(page, `${code}: ${section}`).toContain(section);
      }
      expect(index, `the index lists ${code}`).toContain(
        `(/docs/cli/errors/${slug})`
      );
      expect(meta.pages, `the sidebar lists ${slug}`).toContain(slug);
    }
    // And no page for a code that is not there: a stale page reads as a code that still exists.
    const pages = readdirSync(DOCS)
      .filter(name => name.endsWith(".mdx") && name !== "index.mdx")
      .map(name => name.replace(/\.mdx$/, ""));
    expect(pages.sort()).toEqual(codes.map(cliErrorSlug).sort());
  });

  // The examples show a developer's machine: under `CI` an error shows no line of the user's
  // source, and the runner that runs these sets it.
  beforeEach(() => {
    vi.stubEnv("CI", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("each docs page's example is what the terminal prints for that code", async () => {
    // Written by hand, an example drifts from the code the day the wording changes.
    for (const code of codes) {
      const page = readFileSync(
        join(DOCS, `${cliErrorSlug(code)}.mdx`),
        "utf8"
      );
      const example = /## Example[\s\S]*?```text\n([\s\S]*?)\n```/.exec(
        page
      )?.[1];
      const printed = formatCliError(toCliError(await ERROR_CASES[code]()));
      expect(example, code).toBe(printed);
    }
  });
});

/**
 * Codes the HTTP layer's factories use for many causes at once. An error carrying one is told
 * apart by its `logContext.reason`, or prints as `UNEXPECTED_ERROR`, rather than mapped by code.
 */
const SHARED_CODES = new Set([
  "VALIDATION_ERROR",
  "INVALID_INPUT",
  "INVALID",
  "NOT_FOUND",
  "CONFLICT",
  "DUPLICATE",
  "FORBIDDEN",
  "INTERNAL_ERROR",
  "SERVICE_UNAVAILABLE",
  "DATABASE_ERROR",
  "DATABASE_BUSY",
  "CONFIGURATION_ERROR",
  "BUSINESS_RULE_VIOLATION",
]);

/** The folders whose code a command runs: the CLI, the schema and migration domain, plugins. */
const COMMAND_PATHS = ["cli", join("domains", "schema"), "plugins"];

/** Each code a `new NextlyError({ code: "…" })` under the command paths throws, with its file. */
function thrownCodes(): Map<string, string> {
  const found = new Map<string, string>();
  const construction =
    /new NextlyError\(\{\s*(?:\/\/[^\n]*\n\s*)*code:\s*"([A-Z][A-Z0-9_]*)"/g;
  for (const dir of COMMAND_PATHS) {
    for (const file of sourceFiles(join(SRC, dir))) {
      for (const match of readFileSync(file, "utf8").matchAll(construction)) {
        if (!found.has(match[1])) found.set(match[1], relative(SRC, file));
      }
    }
  }
  return found;
}

describe("the errors a command can end with", () => {
  it("every error code thrown where commands run reads as a CLI code of its own", () => {
    const thrown = thrownCodes();
    // The scan reaches the throws it exists to read: the lock's refusal and a migration drift.
    expect(thrown.get("NEXTLY_MIGRATE_LOCK_BUSY")).toBe(
      join("domains", "schema", "pipeline", "schema-lock.ts")
    );
    expect(thrown.has("NEXTLY_MIGRATION_DRIFT")).toBe(true);

    const mapped = new Set(CLI_ERROR_MAPPINGS.map(m => m.code));
    const unmapped = [...thrown]
      .filter(([code]) => !SHARED_CODES.has(code) && !mapped.has(code))
      .map(([code, file]) => `${code} (${file})`);
    expect(unmapped).toEqual([]);
  });

  it("no command ends with exit 1 except through the error shape", () => {
    // `exitWithError` prints the shape and exits; a run exits after `reportCliError` (`run.ts`),
    // and the entry point's last handler covers the CLI failing to load before any command exists.
    // `exitRun` is the run's way out for a code a caller already decided, once its usage data
    // is sent; it decides no status of its own.
    const allowed = new Set([
      join("cli", "errors", "report.ts"),
      join("cli", "run.ts"),
      join("cli", "nextly.ts"),
      join("cli", "usage-data", "exit.ts"),
    ]);
    const literal = /process\.exit\(\s*1\s*\)|process\.exitCode\s*=\s*1\b/;
    // A status worked out at run time ends a command too. Each is a command's own verdict, and
    // allowed only where the file named beside it prints the shape before the status is set.
    const computed =
      /process\.exit\(\s*(?![0-9]+\s*\))[^)\s]|process\.exitCode\s*=\s*(?![0-9]+\b)\S/;
    const verdicts = new Map([
      [
        join("cli", "commands", "generate-types.ts"),
        join("cli", "commands", "component-map-check-command.ts"),
      ],
      [
        join("cli", "commands", "media.ts"),
        join("cli", "commands", "media.ts"),
      ],
      [
        join("cli", "commands", "create-admin.ts"),
        join("cli", "commands", "create-admin.ts"),
      ],
      // Its code comes from its columns' outcomes; a run that could not run prints the shape first.
      [
        join("cli", "commands", "repair-columns.ts"),
        join("cli", "commands", "repair-columns.ts"),
      ],
    ]);
    const found: string[] = [];
    for (const file of sourceFiles(join(SRC, "cli"))) {
      const path = relative(SRC, file);
      if (allowed.has(path)) continue;
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          // A comment that names an exit is not one.
          if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
          if (literal.test(line)) found.push(`${path}:${i + 1}`);
          else if (computed.test(line) && !verdicts.has(path)) {
            found.push(`${path}:${i + 1} (a computed status)`);
          }
        });
    }
    expect(found).toEqual([]);
    for (const printer of new Set(verdicts.values())) {
      expect(readFileSync(join(SRC, printer), "utf8"), printer).toMatch(
        /\bprintCliError\(/
      );
    }
  });
});

/** The code each `NextlyError` factory gives what it builds. */
const FACTORY_CODES: Record<string, string> = {
  invalidInput: "INVALID_INPUT",
  notFound: "NOT_FOUND",
  conflict: "CONFLICT",
  validation: "VALIDATION_ERROR",
  serviceUnavailable: "SERVICE_UNAVAILABLE",
  internal: "INTERNAL_ERROR",
};

/** The text of the call opening at `from`: up to the parenthesis that closes it. */
function callAt(text: string, from: number): string {
  let depth = 0;
  for (let end = text.indexOf("(", from); end < text.length; end += 1) {
    if (text[end] === "(") depth += 1;
    else if (text[end] === ")" && --depth === 0)
      return text.slice(from, end + 1);
  }
  return text.slice(from);
}

/**
 * The `logContext.reason` a call gives: a literal, or the fixed start of a template. `conflict()`
 * puts its own `reason` there when the context names none.
 */
function reasonOf(call: string): {
  reason?: string;
  reasons?: string[];
  prefix?: string;
} {
  const at = call.indexOf("logContext");
  const context = at === -1 ? "" : call.slice(at);
  const prefix = /\breason:\s*`([^`$]*)\$\{/.exec(context)?.[1];
  // The reason's expression, up to the comma that ends the property: a literal, or a choice
  // between literals (`kind === "table" ? "table-…" : "element-…"`), each of which is thrown.
  const expression = /\breason:\s*([^,}]*)/.exec(context)?.[1] ?? "";
  // In a choice, the literals after `?` are the reasons; one before it is only compared.
  const choices = expression.includes("?")
    ? expression.slice(expression.indexOf("?"))
    : expression;
  const reasons = [...choices.matchAll(/"([^"]+)"/g)].map(m => m[1]);
  if (reasons.length > 0 || prefix !== undefined) {
    return { reason: reasons[0], reasons, prefix };
  }
  if (call.startsWith("NextlyError.conflict(")) {
    return { reason: /\breason:\s*"([^"]+)"/.exec(call)?.[1] };
  }
  return {};
}

/** Each `NextlyError` built in `text`, with its code and the reason it is given. */
function constructions(text: string): Array<{
  code: string;
  reason?: string;
  prefix?: string;
  reasons?: string[];
  at: number;
  form: string;
}> {
  return [...text.matchAll(/new NextlyError\(|NextlyError\.(\w+)\(/g)].flatMap(
    match => {
      const call = callAt(text, match.index);
      const code =
        match[1] === undefined
          ? /code:\s*"([A-Z][A-Z0-9_]*)"/.exec(call)?.[1]
          : FACTORY_CODES[match[1]];
      return code === undefined
        ? []
        : [
            {
              code,
              ...reasonOf(call),
              at: match.index,
              form: match[1] ?? "new",
            },
          ];
    }
  );
}

describe("the reasons a mapping reads", () => {
  it("every error of a code shared by many causes, where commands run, reads as a code of its own", () => {
    // INVALID_INPUT, CONFLICT and NOT_FOUND each stand for many causes. One with no reason, or a
    // reason nothing maps, ends as a catch-all: an ordinary refusal read as unexpected.
    //
    // A command's own throws (under cli/) carry a reason a code reads. Below the CLI, CONFLICT and
    // NOT_FOUND have no catch-all of their own and must too; a reason-less INVALID_INPUT there
    // is read by its shape where a code knows it, and is otherwise INPUT_REFUSED, still a refusal.
    // These are raised only while a request is served or by a test helper, never by a command.
    const notCommands = new Set([
      join("plugins", "routes", "dispatch.ts"),
      join("plugins", "principals", "recognise.ts"),
      join("plugins", "plugin-version-pins.ts"),
      join("plugins", "test-nextly.ts"),
      join("plugins", "plugin-versions.ts"),
      join("plugins", "security", "one-time-secrets.ts"),
    ]);
    const shared = new Set(["INVALID_INPUT", "CONFLICT", "NOT_FOUND"]);
    const unread: string[] = [];
    const forms = new Set<string>();
    for (const dir of COMMAND_PATHS) {
      for (const file of sourceFiles(join(SRC, dir))) {
        const path = relative(SRC, file);
        if (path.startsWith(join("cli", "errors")) || notCommands.has(path))
          continue;
        const text = readFileSync(file, "utf8");
        const inCli = path.startsWith("cli");
        for (const built of constructions(text)) {
          if (!shared.has(built.code)) continue;
          forms.add(built.form);
          if (!inCli && built.code === "INVALID_INPUT") continue;
          const mapsReason = (reason: string) =>
            CLI_ERROR_MAPPINGS.some(
              m => m.code === built.code && m.reason === reason
            );
          const read =
            built.reasons !== undefined && built.reasons.length > 0
              ? built.reasons.every(mapsReason)
              : built.prefix !== undefined
                ? CLI_ERROR_MAPPINGS.some(
                    m =>
                      m.code === built.code &&
                      m.reason?.startsWith(built.prefix ?? "") === true
                  )
                : built.reason !== undefined && mapsReason(built.reason);
          if (!read) {
            const line = text.slice(0, built.at).split("\n").length;
            unread.push(
              `${path}:${line} ${built.code} reason=${built.reasons?.join("|") || built.reason || built.prefix || "none"}`
            );
          }
        }
      }
    }
    // The scan reads every form these are built in: each factory, and the constructor.
    expect([...forms].sort()).toEqual([
      "conflict",
      "invalidInput",
      "new",
      "notFound",
    ]);
    expect(unread).toEqual([]);
  });

  it("every reason a mapping reads is one a throw site writes", () => {
    // A throw site that drops or misspells its reason leaves its mapping reading nothing, and the
    // error ends as another code; the cases cannot see that, since they build the error themselves.
    const product = [
      ...sourceFiles(SRC).filter(
        file => !file.startsWith(join(SRC, "cli", "errors"))
      ),
    ]
      .map(file => readFileSync(file, "utf8"))
      .join("\n");
    const unwritten = [
      ...new Set(
        CLI_ERROR_MAPPINGS.flatMap(m =>
          m.reason === undefined ? [] : [m.reason]
        )
      ),
    ].filter(
      reason =>
        !product.includes(`"${reason}"`) &&
        !product.includes(`\`${reason}\``) &&
        // A reason made from a template, such as data-loss-${verdict.reason}.
        !(/^data-loss-/.test(reason) && product.includes("`data-loss-${"))
    );
    expect(unwritten).toEqual([]);
  });
});

/** Every command path the program defines (`migrate:create`, `plugins install`), and every flag. */
function definedSurface(): { commands: Set<string>; flags: Set<string> } {
  const commands = new Set<string>();
  const flags = new Set<string>(["--help", "--version"]);
  type Node = ReturnType<typeof createProgram>;
  const walk = (node: Node, path: string[]) => {
    for (const option of node.options) {
      if (option.long) flags.add(option.long);
      // A negatable flag is also spelt without its `no-`.
      if (option.long?.startsWith("--no-"))
        flags.add(`--${option.long.slice(5)}`);
    }
    for (const child of node.commands) {
      const names = [child.name(), ...child.aliases()];
      for (const name of names) {
        commands.add([...path, name].join(" "));
        walk(child, [...path, name]);
      }
    }
  };
  walk(createProgram(), []);
  return { commands, flags };
}

describe("what a message tells the user to type", () => {
  it("names only flags and commands the CLI defines, in every message and docs page", async () => {
    // A message is followed to the letter, so a flag or a command it names that the CLI does not
    // define sends the reader to an error of another kind.
    const { commands, flags } = definedSurface();
    const texts = [
      ...(await Promise.all(
        codes.map(async code =>
          formatCliError(toCliError(await ERROR_CASES[code]()))
        )
      )),
      ...readdirSync(DOCS)
        .filter(name => name.endsWith(".mdx"))
        // Without the frontmatter, whose description is prose about commands, not one to type.
        .map(name =>
          readFileSync(join(DOCS, name), "utf8").replace(
            /^---\n[\s\S]*?\n---\n/,
            ""
          )
        ),
    ];
    // Another tool's flags a message names on purpose, each with the command it belongs to, so
    // the advice stays exact rather than paraphrased. A flag joins only with the command it is
    // typed in; a nextly flag of the same name would still have to be defined.
    const otherToolsFlags = new Map([["--cached", "git rm --cached"]]);
    const unknown = new Set<string>();
    for (const each of texts) {
      // Another tool's command, quoted whole, is that tool's to define: the install a message
      // names (`pnpm add -D --save-exact …`) or a git step (`git rm --cached <file>`).
      const text = each.replace(/`(?:git|npm|pnpm|yarn|bun) [^`]*`/g, "");
      // A whole flag only: `tsc --noEmit` is another tool's, and not a nextly flag cut short.
      for (const match of text.matchAll(
        /(?<![\w-])--[a-z][a-z-]*[a-z](?![\w-])/g
      )) {
        const [flag] = match;
        if (flags.has(flag)) continue;
        const command = otherToolsFlags.get(flag);
        // Allowed only where the text spells that command out, as typed.
        const before = text.slice(0, (match.index ?? 0) + flag.length);
        if (command !== undefined && before.endsWith(command)) continue;
        unknown.add(flag);
      }
      for (const match of text.matchAll(
        /\bnextly ([a-z][a-z0-9:-]*)(?: ([a-z][a-z0-9-]*))?/g
      )) {
        const [, name, sub] = match;
        const named =
          sub !== undefined && commands.has(`${name} ${sub}`)
            ? `${name} ${sub}`
            : name;
        if (!commands.has(named)) unknown.add(`nextly ${named}`);
      }
    }
    // The surface is read, not assumed: it holds what the messages name most.
    expect(commands.has("migrate:create")).toBe(true);
    expect(flags.has("--accept-data-loss")).toBe(true);
    expect([...unknown].sort()).toEqual([]);
  });

  /** A code's definition, read as the general shape every area's codes share. */
  const definition = (code: CliErrorCode): CliCodeDefinition =>
    CLI_ERROR_CODES[code];

  it("maps no error to a retired code, and says why it was retired", () => {
    // A retired code's cause can no longer happen: nothing may end a command as it, and its
    // docs page must say what removed the cause, or a reader takes it for a live error.
    const retired = codes.filter(code => definition(code).retired);
    for (const code of retired) {
      expect(definition(code).from ?? [], code).toEqual([]);
      expect(
        CLI_ERROR_MAPPINGS.filter(m => m.to === code),
        code
      ).toEqual([]);
      const page = readFileSync(
        join(DOCS, `${code.toLowerCase().replaceAll("_", "-")}.mdx`),
        "utf8"
      );
      expect(page, code).toContain("retired");
      expect(page, code).toContain(
        definition(code).retired?.why ?? "(no reason)"
      );
    }
  });

  it("raises every code from product code, except the two the guides reserve", () => {
    // A released code nothing raises is a promise about an error that never happens. A code is
    // raised by a mapping, or by its name in a CliError a command or an area's helper builds.
    const reserved = new Set(["MIGRATION_TAMPERED", "MIGRATION_MISSING"]);
    const product = sourceFiles(join(SRC, "cli"))
      .filter(file => !file.endsWith(join("errors", "registry.ts")))
      .map(file => readFileSync(file, "utf8"))
      .join("\n");
    const mapped = new Set(CLI_ERROR_MAPPINGS.map(m => m.to));
    const unraised = codes.filter(
      code =>
        !reserved.has(code) &&
        definition(code).retired === undefined &&
        !mapped.has(code) &&
        !product.includes(`new CliError("${code}"`) &&
        !new RegExp(`new CliError\\(\\s*"${code}"`).test(product) &&
        !new RegExp(`"${code}"\\s*:\\s*"${code}"`).test(product)
    );
    expect(unraised).toEqual([]);
  });
});

/** Every backticked code-shaped name the docs outside the CLI's own error pages mention. */
function documentedNames(): Map<string, string> {
  const named = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (path !== DOCS) walk(path);
      } else if (name.endsWith(".mdx")) {
        for (const [, code] of readFileSync(path, "utf8").matchAll(
          /`([A-Z][A-Z0-9_]{3,})`/g
        )) {
          if (!named.has(code)) named.set(code, relative(REPO, path));
        }
      }
    }
  };
  walk(join(REPO, "docs"));
  return named;
}

describe("the codes the guides already document", () => {
  it("keeps every code a guide names for what a command prints", () => {
    // Named in a guide as what `migrate:check`, `nextly migrate`, `migrate:resolve` or a plugin
    // command prints: each stays a CLI code, with the guide still naming it.
    const guides: Record<string, string> = {
      MIGRATION_TAMPERED: "docs/guides/production-migrations.mdx",
      MIGRATION_MISSING: "docs/guides/production-migrations.mdx",
      CHECKSUM_MISMATCH: "docs/guides/production-migrations.mdx",
      MISSING_SNAPSHOT: "docs/guides/production-migrations.mdx",
      INVALID_SNAPSHOT: "docs/guides/production-migrations.mdx",
      MISSING_MIGRATION: "docs/guides/production-migrations.mdx",
      SCHEMA_DRIFT: "docs/guides/production-migrations.mdx",
      REFUSED_STATEMENT: "docs/guides/production-migrations.mdx",
      NEXTLY_CORE_DESTRUCTIVE_REFUSED: "docs/guides/production-migrations.mdx",
      NEXTLY_MIGRATE_LOCK_BUSY: "docs/guides/production-migrations.mdx",
      NEXTLY_MIGRATION_SNAPSHOT_MISSING:
        "docs/guides/production-migrations.mdx",
      PLUGIN_UNINSTALL_UNCONFIRMED: "docs/plugins/schema.mdx",
      PLUGIN_RESOLUTION_ERROR: "docs/plugins/security.mdx",
    };
    for (const [code, guide] of Object.entries(guides)) {
      expect(codes, `${code}, which ${guide} documents`).toContain(code);
      expect(readFileSync(join(REPO, guide), "utf8"), guide).toContain(
        `\`${code}\``
      );
    }
  });

  it("prints a documented error's own code, wherever a guide names one the CLI reads", () => {
    // A guide that names an error's code for a cause the CLI reads tells the reader what they
    // will see; a CLI code of another name for it would be two names for one error.
    const read = new Set(CLI_ERROR_MAPPINGS.map(m => m.code));
    const renamed = [...documentedNames()]
      .filter(([code]) => read.has(code) && !SHARED_CODES.has(code))
      .filter(([code]) => !codes.includes(code as CliErrorCode))
      .map(([code, guide]) => `${code} (${guide})`);
    expect(renamed).toEqual([]);
  });
});
