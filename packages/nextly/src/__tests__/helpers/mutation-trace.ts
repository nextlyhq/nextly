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
 * one name and a swapped or extra value still shows: ids as `<id#k>`, hashes taken over text
 * that changes from run to run (a cache tag's key, MySQL's named lock) as `<hash#k>`,
 * connections as `<conn#k>`, savepoint names as `<sp#k>`, times as `<time>`. Statement text,
 * placeholders, values and their order are kept.
 *
 * Three statements are left out, each matched exactly (its whole text and values) and named with
 * why (`LEFT_OUT`), because whether a run sends them depends on something other than the write:
 * MySQL's pinning of a connection its pool opens, which comes from the pool; and two reads a
 * cache paces by the clock, which come from how long the run took. A transaction's own
 * boundaries are never among them.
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

/** A statement the driver was handed, as the trace reads it. */
interface Sent {
  text: string;
  values: readonly unknown[];
}

/**
 * A match for one statement exactly: its whole text, in any dialect's quoting and placeholders,
 * and every value it was sent with. A statement that differs in any part is not it, so a read
 * left out takes nothing beside it, and a changed one shows.
 */
function exactly(
  text: string,
  values: readonly unknown[]
): (sent: Sent) => boolean {
  const spelled = (statement: string): string =>
    statement
      .replace(/`/g, '"')
      .replace(/\$\d+/g, "?")
      .replace(/\s+/g, " ")
      .trim();
  return sent =>
    spelled(sent.text) === text &&
    sent.values.length === values.length &&
    sent.values.every((value, i) => value === values[i]);
}

/**
 * The statements left out of every trace, each with why: whether they are sent depends on
 * something other than the write, so two runs of one commit would differ by them.
 */
const LEFT_OUT: ReadonlyArray<{
  why: string;
  dialects: readonly TestDialect[];
  is: (sent: Sent) => boolean;
}> = [
  {
    why:
      "adapter-mysql pins each connection its pool opens to UTC as the pool opens it, so whether " +
      "a scenario holds it depends on the pool. The same text on a connection opened on purpose " +
      "follows that connection's own `SET SESSION autocommit = 1`, which the trace keeps",
    dialects: ["mysql"],
    is: exactly("SET SESSION time_zone = '+00:00'", []),
  },
  {
    why:
      "services/lib/rbac-epoch.ts `refreshEpoch` reads the access epoch at most once per " +
      "EPOCH_TTL_MS (1s), so whether a scenario holds the read depends on how long the run took",
    dialects: ["postgresql", "mysql", "sqlite"],
    is: exactly(
      'select "revision", "generation" from "nextly_rbac_epoch" where "nextly_rbac_epoch"."id" = ? limit ?',
      ["global", 1]
    ),
  },
  {
    why:
      "domains/schema/schema-version.ts `readSchemaVersion`, the one module that spells the key, " +
      "is asked at most once per SCHEMA_VERSION_READ_INTERVAL_MS, so likewise",
    dialects: ["postgresql", "mysql", "sqlite"],
    is: exactly(
      'select "value" from "nextly_meta" where "nextly_meta"."key" = ? limit ?',
      ["schema_version", 1]
    ),
  },
];

/** A transaction's own boundaries, which the trace exists to place and never leaves out. */
const BOUNDARY =
  /^(BEGIN|START TRANSACTION|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/**
 * A SHA-256 or SHA-1 in hex, taken over text that changes from run to run: a cache tag's key
 * (over an id) and MySQL's named lock for a collection (over its database's name).
 */
const HASH = /\b(?:[0-9a-f]{64}|[0-9a-f]{40})\b/gi;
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

/** Whether `value` is a time: a date, a time written as text, or epoch milliseconds or seconds. */
function isTimeValue(value: unknown): boolean {
  if (value instanceof Date) return true;
  if (typeof value === "number") return isEpoch(value);
  return (
    typeof value === "string" &&
    new RegExp(`^${TIME.source}$`).test(value.trim())
  );
}

/** A field's value in `side`, under its name or the column spelling of it (`updatedAt`, `updated_at`). */
function fieldIn(side: Record<string, unknown>, name: string): unknown {
  if (name in side) return side[name];
  return side[name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)];
}

/**
 * `record` with the time-valued fields left out of the list of fields it says changed, where it
 * carries one (`changedFields`, beside the records it was drawn from: an event's `data` and
 * `previous`, under either spelling of a field's name). Whether a time changed is decided by
 * the clock, as the time itself is: two saves within one tick of the precision a database stores
 * times at (whole seconds in MySQL's `timestamp` columns) store the same time, so a list naming
 * `updatedAt` in one run and not the next would show as a difference between two runs of one
 * commit. The times are still traced, named as `<time>`, and the statement that writes them
 * still names their columns, so a write that stopped stamping a time still shows.
 */
function withoutClockChanges(
  record: Record<string, unknown>
): Record<string, unknown> {
  const changed = record.changedFields;
  if (!Array.isArray(changed)) return record;
  const sides = Object.values(record).filter(
    (side): side is Record<string, unknown> =>
      side !== null && typeof side === "object" && !Array.isArray(side)
  );
  const kept = changed.filter(
    name =>
      typeof name !== "string" ||
      !sides.some(side => isTimeValue(fieldIn(side, name)))
  );
  return kept.length === changed.length
    ? record
    : { ...record, changedFields: kept };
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
    if (value === null || typeof value !== "object") return this.scalar(value);
    if (value instanceof Date) return "<time>";
    if (value instanceof Uint8Array) return `<bytes ${value.length}>`;
    if (seen.has(value)) return "<seen>";
    seen.add(value);
    if (Array.isArray(value)) return value.map(item => this.value(item, seen));
    const record = withoutClockChanges(value as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      out[this.string(key)] = this.value(record[key], seen);
    }
    return out;
  }

  /** A value that is not an object: a time, a string's ids and times named, or as it is. */
  private scalar(value: unknown): unknown {
    if (typeof value === "number") return isEpoch(value) ? "<time>" : value;
    if (typeof value === "string") return this.json(value);
    if (typeof value === "bigint") return `${value}n`;
    if (typeof value === "function") return "<function>";
    return value;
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
        // An event's list of changed fields varies with the clock as a SQL payload's does.
        if (!Array.isArray(value)) {
          return withoutClockChanges(value as Record<string, unknown>);
        }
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

  const leftOut = LEFT_OUT.filter(rule => rule.dialects.includes(dialect));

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
        const sent = { text: call.text.trim(), values: call.values };
        if (leftOut.some(rule => rule.is(sent))) {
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
