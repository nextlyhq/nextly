/**
 * A trace of what a write sends and sets off, one timeline per scenario: every statement the
 * driver is handed, every code hook phase run, every event emitted, and every after-commit effect,
 * both when it is held and when it runs. Two commits are compared by tracing each and diffing the
 * two files, so a statement moved, added or dropped, a hold taken later, or an event sent before
 * its commit reads as a difference where a pass-or-fail run reads the same.
 *
 * What it watches, and why there:
 * - statements, through `recordStatements`, which sits on the driver below every adapter, so a
 *   transaction's `BEGIN`, `COMMIT`, `ROLLBACK` and savepoints are seen like any statement;
 * - hooks, on the registry's `execute` and `executeBeforeOperation`, by wrapping the calls the
 *   services make, never by registering a hook, which would change the path a write takes;
 * - events, on the bus's `emit`;
 * - after-commit effects, on the adapter's `afterCommit`, where every one is held whichever
 *   service or helper holds it.
 *
 * Only what a scenario runs is kept: each runs inside an `AsyncLocalStorage` store, an effect
 * keeps the store of the code that held it, and anything else (a timer, another instance's
 * warmer) carries none and is left out.
 *
 * What varies from run to run is replaced per scenario, by first appearance, so one value keeps
 * one name and a swapped or extra value still shows: ids as `<id#k>`, hashes taken over text that
 * holds one (a cache tag's key) as `<hash#k>`, connections as `<conn#k>`, savepoint names as
 * `<sp#k>`, times as `<time>`. Statement text, placeholders, values and
 * their order are kept. The only statements left out are MySQL's per-connection setup and its
 * health check (`POOL_NOISE`), which come from whether the pool opened a connection, not from
 * the write; a transaction's own boundaries are never among them.
 *
 * @module __tests__/helpers/mutation-trace
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { TestDialect, TestNextly } from "../../plugins/test-nextly";

import { recordStatements, type StatementRecorder } from "./record-statements";

/** One thing a scenario did, in the order it happened across every kind. */
interface Entry {
  seq: number;
  kind: "sql" | "hook" | "event" | "effect" | "mark" | "outcome";
  text: string;
  values?: readonly unknown[];
  connection?: unknown;
}

/** The store each scenario runs in: its name, and what it has done so far. */
interface Scenario {
  name: string;
  entries: Entry[];
  heldEffects: number;
  ranEffects: number;
}

/**
 * Statements that only say a connection was opened or checked, by dialect, with why each is
 * left out: MySQL sets a new connection's session (`autocommit`, `time_zone`, `sql_mode`) and
 * asks a pooled one `SELECT 1` before handing it out.
 */
const POOL_NOISE: Record<TestDialect, readonly RegExp[]> = {
  mysql: [/^SET SESSION (autocommit|time_zone|sql_mode)\b/i, /^SELECT 1$/i],
  postgresql: [],
  sqlite: [],
};

/** A transaction's own boundaries, which the trace exists to place and never leaves out. */
const BOUNDARY =
  /^(BEGIN|START TRANSACTION|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** A SHA-256 in hex, such as a cache tag's key, taken over text that holds an id. */
const HASH = /\b[0-9a-f]{64}\b/gi;
const TIME =
  /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g;
const SAVEPOINT =
  /\b(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT|RELEASE)\s+("?)([A-Za-z_]\w*)\2/gi;

/** Epoch milliseconds and seconds between 2020 and 2040: a time, not a count. */
function isEpoch(value: number): boolean {
  return (
    Number.isInteger(value) &&
    ((value >= 1.577e12 && value <= 2.209e12) ||
      (value >= 1.577e9 && value <= 2.209e9))
  );
}

/** Names what varies in one scenario by first appearance, so each value keeps one name. */
class Names {
  private readonly ids = new Map<string, string>();
  private readonly hashes = new Map<string, string>();
  private readonly savepoints = new Map<string, string>();
  private readonly connections = new Map<unknown, string>();

  connection(connection: unknown): string {
    return this.named(this.connections, connection, "conn");
  }

  text(text: string): string {
    return this.string(
      text
        .replace(/\s+/g, " ")
        .trim()
        .replace(
          SAVEPOINT,
          (_, verb: string, quote: string, name: string) =>
            `${verb} ${quote}${this.named(this.savepoints, name, "sp")}${quote}`
        )
    );
  }

  value(value: unknown, seen = new Set<unknown>()): unknown {
    if (value instanceof Date) return "<time>";
    if (typeof value === "number") return isEpoch(value) ? "<time>" : value;
    if (typeof value === "bigint") return `${value}n`;
    if (typeof value === "function") return "<function>";
    if (typeof value === "string") return this.json(value);
    if (value instanceof Uint8Array) return `<bytes ${value.length}>`;
    if (value === null || typeof value !== "object") return value;
    if (seen.has(value)) return "<seen>";
    seen.add(value);
    if (Array.isArray(value)) return value.map(item => this.value(item, seen));
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[this.string(key)] = this.value(
        (value as Record<string, unknown>)[key],
        seen
      );
    }
    return out;
  }

  /** A string, or the JSON it holds, with every id and time in it named. */
  private json(text: string): unknown {
    const trimmed = text.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return { json: this.value(JSON.parse(trimmed)) };
      } catch {
        // Not JSON after all: named as any other string.
      }
    }
    return this.string(text);
  }

  private string(text: string): string {
    return text
      .replace(UUID, id => this.named(this.ids, id.toLowerCase(), "id"))
      .replace(HASH, hash =>
        this.named(this.hashes, hash.toLowerCase(), "hash")
      )
      .replace(TIME, "<time>");
  }

  private named<K>(names: Map<K, string>, key: K, kind: string): string {
    let name = names.get(key);
    if (name === undefined) {
      name = `<${kind}#${names.size + 1}>`;
      names.set(key, name);
    }
    return name;
  }
}

/**
 * An event's payload as JSON, keys as the code wrote them: a function as `<function>`, a bigint
 * as text, and an object already written as `<seen>`, so any payload, cyclic or not, can be
 * written.
 */
function payloadText(payload: unknown): string {
  const seen = new WeakSet<object>();
  return (
    JSON.stringify(payload, (_key, value: unknown) => {
      if (typeof value === "function") return "<function>";
      if (typeof value === "bigint") return `${value}n`;
      if (value !== null && typeof value === "object") {
        if (seen.has(value)) return "<seen>";
        seen.add(value);
      }
      return value;
    }) ?? "undefined"
  );
}

/** One scenario's timeline as lines, everything that varies named. */
function linesOf(scenario: Scenario): string[] {
  const names = new Names();
  const lines = [`## ${scenario.name}`];
  for (const entry of [...scenario.entries].sort((a, b) => a.seq - b.seq)) {
    if (entry.kind !== "sql") {
      lines.push(`${entry.kind} ${names.text(entry.text)}`);
      continue;
    }
    const values =
      entry.values && entry.values.length > 0
        ? ` | ${JSON.stringify(names.value(entry.values))}`
        : "";
    lines.push(
      `sql ${names.connection(entry.connection)} ${names.text(entry.text)}${values}`
    );
  }
  return lines;
}

/** What a trace has gathered, and how to run a scenario into it. */
export interface MutationTrace {
  /**
   * Run `act` as the scenario `name`: everything it sends and sets off, and the after-commit
   * effects it held, until they have run. Its result, or the code it was refused with, ends it.
   */
  run(name: string, act: () => Promise<unknown>): Promise<void>;
  /** Mark `text` in the scenario running now, for a fixture's own handler to say it ran. */
  mark(text: string): void;
  /** Each scenario's timeline as lines, in the order they ran. */
  scenarios(): ReadonlyArray<{ name: string; lines: string[] }>;
  /** The whole trace as one text, one line per entry, for a file to compare. */
  text(): string;
  /** Write the trace to `<dir>/<dialect>.trace`. */
  write(dir: string): string;
  /** Restore every method it wrapped. */
  uninstall(): void;
}

/** The longest an after-commit effect a scenario held is waited for once its call returns. */
const EFFECT_WAIT_MS = 2000;

/**
 * Start tracing `t`, booted on `dialect`. Scenarios run one after another through `run`; what
 * runs outside them is not traced.
 */
export async function traceMutations(
  t: TestNextly,
  dialect: TestDialect
): Promise<MutationTrace> {
  const store = new AsyncLocalStorage<Scenario>();
  const done: Scenario[] = [];
  let seq = 0;
  // An entry in `scenario`'s timeline, by default the one running now.
  const note = (
    kind: Entry["kind"],
    text: string,
    scenario: Scenario | undefined = store.getStore()
  ): void => {
    scenario?.entries.push({ seq: ++seq, kind, text });
  };

  const recorder: StatementRecorder = await recordStatements(
    t.adapter,
    dialect,
    {
      // The statement's place in the scenario's timeline, taken as the driver is handed it.
      context: () => (store.getStore() ? ++seq : undefined),
      connections: true,
    }
  );
  const restores: Array<() => void> = [() => recorder.uninstall()];

  const hooks = t.hooks as unknown as Record<string, unknown>;
  for (const method of ["execute", "executeBeforeOperation"] as const) {
    const original = hooks[method] as (...args: unknown[]) => unknown;
    hooks[method] = function (this: unknown, ...args: unknown[]): unknown {
      const context = (method === "execute" ? args[1] : args[0]) as {
        collection?: string;
        operation?: string;
      };
      const phase = method === "execute" ? String(args[0]) : "beforeOperation";
      note(
        "hook",
        `${phase} ${context?.collection ?? "?"} ${context?.operation ?? "?"}`
      );
      return original.apply(this, args);
    };
    restores.push(() => {
      hooks[method] = original;
    });
  }

  const events = t.events as unknown as {
    emit: (name: string, payload: unknown) => void;
  };
  const emit = events.emit;
  events.emit = function (this: unknown, name: string, payload: unknown) {
    // The payload as JSON; its ids and times are named with the scenario's own when written.
    if (store.getStore()) note("event", `${name} ${payloadText(payload)}`);
    return emit.call(this, name, payload);
  };
  restores.push(() => {
    events.emit = emit;
  });

  const adapter = t.adapter as unknown as {
    afterCommit: (
      effect: () => unknown,
      onDeferredFailure?: (error: unknown) => void
    ) => Promise<void>;
  };
  const afterCommit = adapter.afterCommit;
  adapter.afterCommit = function (
    this: unknown,
    effect: () => unknown,
    onDeferredFailure?: (error: unknown) => void
  ): Promise<void> {
    const scenario = store.getStore();
    if (!scenario) return afterCommit.call(this, effect, onDeferredFailure);
    const n = ++scenario.heldEffects;
    note("effect", `#${n} held`, scenario);
    // The effect itself, marked where it starts and ends; what it does falls between.
    const marked = (): unknown => {
      // Marked in the scenario that held it, wherever the adapter runs it from.
      note("effect", `#${n} runs`, scenario);
      const finish = (): void => {
        scenario.ranEffects += 1;
        note("effect", `#${n} done`, scenario);
      };
      let result: unknown;
      try {
        result = effect();
      } catch (error) {
        finish();
        throw error;
      }
      if (result && typeof (result as Promise<unknown>).then === "function") {
        return (result as Promise<unknown>).then(
          value => {
            finish();
            return value;
          },
          (error: unknown) => {
            finish();
            throw error;
          }
        );
      }
      finish();
      return result;
    };
    return afterCommit.call(this, marked, onDeferredFailure);
  };
  restores.push(() => {
    adapter.afterCommit = afterCommit;
  });

  const dropped = POOL_NOISE[dialect];

  return {
    async run(name, act) {
      const scenario: Scenario = {
        name,
        entries: [],
        heldEffects: 0,
        ranEffects: 0,
      };
      const from = recorder.calls.length;
      await store.run(scenario, async () => {
        try {
          // A service answers a refusal as `{ success: false }` as often as it throws one.
          const answer = (await act()) as {
            success?: unknown;
            statusCode?: unknown;
          } | null;
          note(
            "outcome",
            answer?.success === false
              ? `refused ${String(answer.statusCode ?? "?")}`
              : "ok"
          );
        } catch (error) {
          const code = (error as { code?: unknown }).code;
          note("outcome", `refused ${typeof code === "string" ? code : "?"}`);
        }
      });
      // An effect held by a transaction runs once it commits: wait for each this one held.
      const until = Date.now() + EFFECT_WAIT_MS;
      while (scenario.ranEffects < scenario.heldEffects && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      for (const call of recorder.calls.slice(from)) {
        if (typeof call.context !== "number") continue;
        if (dropped.some(pattern => pattern.test(call.text.trim()))) {
          if (BOUNDARY.test(call.text.trim())) {
            throw new Error(
              `a transaction boundary is never noise: ${call.text}`
            );
          }
          continue;
        }
        scenario.entries.push({
          seq: call.context,
          kind: "sql",
          text: call.text,
          values: call.values,
          connection: call.connection,
        });
      }
      done.push(scenario);
    },
    mark: text => note("mark", text),
    scenarios: () =>
      done.map(scenario => ({ name: scenario.name, lines: linesOf(scenario) })),
    text: () => done.map(scenario => linesOf(scenario).join("\n")).join("\n\n"),
    write(dir) {
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${dialect}.trace`);
      writeFileSync(
        file,
        `${done.map(scenario => linesOf(scenario).join("\n")).join("\n\n")}\n`
      );
      return file;
    },
    uninstall: () => restores.reverse().forEach(restore => restore()),
  };
}
