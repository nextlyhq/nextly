/**
 * No usage-data field can hold text from an AI run.
 *
 * Usage data is the one thing Nextly sends to Nextly: anonymous events, each
 * property of which the usage catalog (`packages/telemetry/src/usage`) limits
 * to a fixed list or a tight pattern, and the sender drops a value the
 * catalog doesn't allow. This reads that catalog, and judges each value with
 * the sender's own check (`checkEvent`), the one every event goes through
 * before it is sent: for every event, every source that sends it and every
 * property it may carry, the base properties included, each kind of text an
 * AI run holds is put in that property alone, beside valid values for the
 * rest, and the check says whether it would be sent.
 *
 * The texts are a run's content, its instructions, the model's answer and a
 * key in each provider's shape, and also the run's words as a sender could
 * slip them in: a lowercased phrase of up to four words, one lowercased word,
 * or an upper-case code made of them.
 *
 * An AI event (one whose name, or one of whose properties' names, has the
 * word `ai` in it) may hold none of them, and the catalog has none today.
 * Across the whole catalog, the fields that can hold any of them are pinned
 * below, each with what fills it: the check finding exactly those is what
 * shows it reads the live catalog and is not blind, and a new field able to
 * hold a run's text, in an AI event or any other, fails it, naming the field.
 */
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/** One property's rule, as the catalog's plain data gives it. */
interface PropertySpec {
  readonly type:
    | "enum"
    | "boolean"
    | "integer"
    | "list"
    | "pattern"
    | "pattern-list";
  readonly values?: readonly (string | number)[];
  readonly min?: number;
}

type Properties = Readonly<Record<string, PropertySpec>>;

/** The catalog as plain data (`usageCatalogData()`), as far as this check reads it. */
interface UsageCatalog {
  readonly events: Readonly<
    Record<
      string,
      {
        readonly sources: readonly ("installer" | "cli" | "site")[];
        readonly required: Properties;
        readonly optional: Properties;
      }
    >
  >;
  readonly base_properties: {
    readonly tools: {
      readonly required: Properties;
      readonly optional: Properties;
    };
    readonly site: {
      readonly required: Properties;
      readonly optional: Properties;
    };
  };
}

/** The sender's own check of one event: what it would send, or null for nothing. */
type CheckEvent = (
  source: string,
  name: string,
  properties: Readonly<Record<string, unknown>>
) => Record<string, unknown> | null;

/** The usage catalog's folder. Usage data owns it; this check only reads it. */
const USAGE_FOLDER = new URL("../../../telemetry/src/usage/", import.meta.url);

/** The function `module` exports as `name`, or a failure saying the catalog moved. */
function exported<T>(module: unknown, name: string): T {
  const value =
    typeof module === "object" && module !== null
      ? (module as Record<string, unknown>)[name]
      : undefined;
  if (typeof value !== "function") {
    throw new Error(
      `usage data's ${name} is no longer where this check reads it (${USAGE_FOLDER.pathname})`
    );
  }
  return value as T;
}

/**
 * The catalog and the sender's check, read from usage data's own source by a
 * path worked out when the check runs: the package is internal and bundled,
 * so this package can neither depend on it nor reach it by name.
 */
async function usageData(): Promise<{
  catalog: UsageCatalog;
  checkEvent: CheckEvent;
}> {
  const catalogModule: unknown = await import(
    fileURLToPath(new URL("catalog-data.ts", USAGE_FOLDER))
  );
  const validateModule: unknown = await import(
    fileURLToPath(new URL("validate.ts", USAGE_FOLDER))
  );
  return {
    catalog: exported<() => UsageCatalog>(catalogModule, "usageCatalogData")(),
    checkEvent: exported<CheckEvent>(validateModule, "checkEvent"),
  };
}

/** An obviously fake key's body, repeated to a real key's length and characters. */
const FAKE = "FakeKey0";

/** What a run on a site holds, by what it is. */
const CONTENT = "A heron stands on one leg in the shallow water at dawn.";
const RUN_TEXT: Readonly<Record<string, string>> = {
  content: CONTENT,
  instructions: "Describe the image in one plain sentence.",
  answer: '{"alt":"A heron on one leg in shallow water."}',
  // Each key in its provider's shape: prefix, length and characters.
  "an OpenAI key": `sk-proj-${FAKE.repeat(5)}`,
  "an Anthropic key": `sk-ant-api03-${FAKE.repeat(5)}`,
  "a Google key": `AIzaSy${FAKE.repeat(4)}abc`,
  "a Mistral key": FAKE.repeat(4),
  "an Azure OpenAI key": "0123abcd".repeat(4),
  "an AWS secret key": "Fake/Key+0".repeat(4),
  "a Vercel AI Gateway key": `vck_${FAKE.repeat(4)}`,
  // The run's words, as a sender could slip them into a name or a code.
  "a phrase of the content": "a heron stands on",
  "a word of the content": "heron",
  "a code made of the content": "A_HERON_STANDS",
};

/**
 * A valid value for each pattern a property must match, so that only the
 * property under test can be refused, and so the check can show each
 * optional pattern kept. A pattern with none here stops the check and names
 * it, rather than leaving its field unjudged.
 */
const PATTERN_EXAMPLES: Readonly<Record<string, string>> = {
  nextly_version: "1.2.3",
  command: "ai test",
  error_code: "VALIDATION_ERROR",
  install_id: "0123456789abcdef0123456789abcdef",
};

/**
 * The values some required properties take, so that every optional property
 * can be kept: the sender keeps `agent` only beside `run_by: "agent"`. A
 * conditional property this misses is caught by the check that every field
 * is seen kept.
 */
const KEEPING_VALUES: Readonly<Record<string, unknown>> = { run_by: "agent" };

/** A value `spec` allows, for the property `name` of `event`. */
function validValue(event: string, name: string, spec: PropertySpec): unknown {
  switch (spec.type) {
    case "enum":
      return spec.values?.[0];
    case "boolean":
      return false;
    case "integer":
      return spec.min ?? 0;
    case "list":
    case "pattern-list":
      return [];
    case "pattern": {
      const example = PATTERN_EXAMPLES[name];
      if (example === undefined) {
        throw new Error(
          `give this check a valid example of ${event}.${name}, a pattern`
        );
      }
      return example;
    }
  }
}

/** One event as one source sends it: every property it may carry, and valid values for the required ones. */
interface EventAsSent {
  readonly event: string;
  readonly source: string;
  readonly properties: Properties;
  readonly valid: Readonly<Record<string, unknown>>;
}

/** Every event as each of its sources sends it, the source's base properties, required and optional, included. */
function eventsAsSent(catalog: UsageCatalog): EventAsSent[] {
  return Object.entries(catalog.events).flatMap(([event, spec]) =>
    spec.sources.map(source => {
      const base =
        source === "site"
          ? catalog.base_properties.site
          : catalog.base_properties.tools;
      const required: Properties = { ...base.required, ...spec.required };
      return {
        event,
        source,
        properties: { ...required, ...base.optional, ...spec.optional },
        valid: Object.fromEntries(
          Object.entries(required).map(([name, rule]) => [
            name,
            KEEPING_VALUES[name] ?? validValue(event, name, rule),
          ])
        ),
      };
    })
  );
}

/** The kinds of run text the sender would send in property `name` of `sent`. */
function textsSentIn(
  sent: EventAsSent,
  name: string,
  rule: PropertySpec,
  checkEvent: CheckEvent
): string[] {
  return Object.entries(RUN_TEXT)
    .filter(([, text]) => {
      const value =
        rule.type === "list" || rule.type === "pattern-list" ? [text] : text;
      const out = checkEvent(sent.source, sent.event, {
        ...sent.valid,
        [name]: value,
      });
      return (
        out !== null && JSON.stringify(out[name]) === JSON.stringify(value)
      );
    })
    .map(([what]) => what);
}

/**
 * Every field of the catalog that can hold one of the run's texts, as
 * `event.property`, each with the texts it would send.
 */
function fieldsHoldingRunText(
  catalog: UsageCatalog,
  checkEvent: CheckEvent
): Record<string, string[]> {
  const held: Record<string, Set<string>> = {};
  for (const sent of eventsAsSent(catalog)) {
    // The event built from valid values is sent: a field refusing text
    // below is the field's own refusal, not a broken event around it.
    if (checkEvent(sent.source, sent.event, sent.valid) === null) {
      throw new Error(`the check built ${sent.event} wrongly`);
    }
    for (const [name, rule] of Object.entries(sent.properties)) {
      for (const what of textsSentIn(sent, name, rule, checkEvent)) {
        (held[`${sent.event}.${name}`] ??= new Set()).add(what);
      }
    }
  }
  return Object.fromEntries(
    Object.entries(held).map(([field, texts]) => [field, [...texts].sort()])
  );
}

/**
 * Every field the check could not see the sender keep, given a value the
 * field allows: a field it can't see kept, it can't judge, so a run's text
 * refused there would prove nothing.
 */
function fieldsNotSeen(
  catalog: UsageCatalog,
  checkEvent: CheckEvent
): string[] {
  return eventsAsSent(catalog).flatMap(sent =>
    Object.entries(sent.properties)
      .filter(([name, rule]) => {
        const value = validValue(sent.event, name, rule);
        const out = checkEvent(sent.source, sent.event, {
          ...sent.valid,
          [name]: value,
        });
        return (
          out === null || JSON.stringify(out[name]) !== JSON.stringify(value)
        );
      })
      .map(([name]) => `${sent.source} ${sent.event}.${name}`)
  );
}

/** Whether `name` has the word `ai` in it (`ai_task_run`, `ai`, `uses_ai`). */
const namesAI = (name: string) => /(^|_)ai(_|$)/.test(name);

describe("usage data and an AI run's text", () => {
  it("lets no AI event carry any of a run's text", async () => {
    const { catalog, checkEvent } = await usageData();
    const aiEvents = Object.entries(catalog.events)
      .filter(
        ([name, spec]) =>
          namesAI(name) ||
          [...Object.keys(spec.required), ...Object.keys(spec.optional)].some(
            namesAI
          )
      )
      .map(([name]) => name);
    const held = fieldsHoldingRunText(catalog, checkEvent);
    expect(
      Object.keys(held).filter(field =>
        aiEvents.includes(field.slice(0, field.indexOf(".")))
      )
    ).toEqual([]);
  });

  it("sees the sender keep every field, the base's optional ones included", async () => {
    const { catalog, checkEvent } = await usageData();
    expect(fieldsNotSeen(catalog, checkEvent)).toEqual([]);
  });

  it("finds a run's text fits only the fields Nextly fills from its own lists", async () => {
    const { catalog, checkEvent } = await usageData();
    // Each of these takes a run's text by its shape alone, and each is
    // filled by Nextly's own code, never from a run:
    // - a command's name, from the CLI's own list of commands (the CLI's
    //   usage-data tests hold that a typed word only ever chooses among
    //   names the program declares);
    // - a command's error code, from the CLI's own error codes;
    // - an install's id, a random id the installer makes, which has the
    //   shape of an Azure OpenAI key.
    const installId = ["an Azure OpenAI key"];
    expect(fieldsHoldingRunText(catalog, checkEvent)).toEqual({
      "command_run.command": [
        "a phrase of the content",
        "a word of the content",
      ],
      "command_run.error_code": ["a code made of the content"],
      "install_started.install_id": installId,
      "install_step.install_id": installId,
      "install_completed.install_id": installId,
      "install_failed.install_id": installId,
      "admin_first_opened.install_id": installId,
      "first_collection_created.install_id": installId,
      "first_page_published.install_id": installId,
    });
  });
});
