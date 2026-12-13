/**
 * `nextly events list` and `nextly events abandon`: an operator's view of plugins' durable event
 * deliveries that need one, and the way to give them up. `events list` answers to its old name,
 * `events report`.
 *
 * The list holds the deliveries held for a subscriber that is not registered and those out of
 * attempts, from their own rows, so it answers without any plugin's code. Abandoning one keeps its
 * record (attempts and last failure), stops it being tried again, and finishes its event once
 * nothing else is owed, so retention can remove it. No row is deleted; `--dry-run` names what
 * would be abandoned. Both are background work, held to the permission the admin's job routes ask
 * of it, `manage-background-jobs`.
 *
 * The domain modules load when a run starts, so declaring the commands loads no database code.
 *
 * @module operations/core/events
 * @experimental
 */
import { z } from "zod";

import { ARGUMENT_KEYWORD } from "../../../cli/render/input-flags";
import { listText } from "../../../cli/render/list-text";
import { defineOperation, type OperationDefinition } from "../../definition";
import { siteDatabase } from "../site-database";

/** The longest stored value a line of output shows. */
const MAX_SHOWN = 200;

/**
 * A stored value as one printable line: a failure is a plugin's own message, and a newline or a
 * terminal escape in it would split a row or act on the operator's terminal. Each control
 * character becomes a space, and a long value is cut short.
 */
function printable(value: string): string {
  // C0 controls (newline and ESC among them), DEL and the C1 controls, each compared by code point.
  const isControl = (code: number): boolean =>
    code <= 0x1f || (code >= 0x7f && code <= 0x9f);
  const line = Array.from(value, char =>
    isControl(char.codePointAt(0) ?? 0) ? " " : char
  )
    .join("")
    .replace(/ {2,}/g, " ")
    .trim();
  return line.length > MAX_SHOWN ? `${line.slice(0, MAX_SHOWN - 1)}…` : line;
}

/** Background work, as the admin's job routes grant it: there is no read permission of its own. */
const BACKGROUND_WORK = {
  kind: "permission",
  name: "manage-background-jobs",
} as const;

/** The release the old names were added in, and the first that may remove them. */
const RENAMED = { addedIn: "0.0.2-alpha.88", removableFrom: "0.0.2-beta.0" };

/** One delivery that needs an operator. */
const STUCK_DELIVERY = z.object({
  id: z.string(),
  eventId: z.string(),
  subscriber: z.string(),
  /** `held` (its subscriber is not registered) or `failed` (out of attempts). */
  status: z.enum(["held", "failed"]),
  attemptCount: z.number(),
  lastError: z.string().nullable(),
});

/** The fields a delivery has, each with its column as a person reads it. */
const COLUMNS = {
  id: "Delivery",
  eventId: "Event",
  subscriber: "Subscriber",
  status: "Status",
  attemptCount: "Attempts",
  lastError: "Last error",
} as const;

type Field = keyof typeof COLUMNS;

const LIST_INPUT = z.object({
  /** At most this many; every one where it is not given. */
  limit: z.number().int().min(1).optional(),
  /** Start after this delivery, as the page before named it. */
  after: z.string().optional(),
  /** Follow the list to its end: every one, whatever `limit` says. */
  all: z.boolean().optional(),
  /** Only these fields of each delivery. */
  fields: z
    .array(z.enum(Object.keys(COLUMNS) as [Field, ...Field[]]))
    .optional(),
});

const LIST_OUTPUT = z.object({
  items: z.array(STUCK_DELIVERY.partial()),
  /** How many deliveries need an operator, on every page. */
  total: z.number(),
  /** The delivery to pass as `--after` for the next page; null on the last page. */
  next: z.string().nullable(),
});

type ListResult = z.output<typeof LIST_OUTPUT>;

/** Only `fields` of `delivery`, every one where none are named. */
function withFields(
  delivery: z.output<typeof STUCK_DELIVERY>,
  fields: readonly Field[] | undefined
): Partial<z.output<typeof STUCK_DELIVERY>> {
  if (fields === undefined) return delivery;
  return Object.fromEntries(fields.map(field => [field, delivery[field]]));
}

/** The text of a list: a table with a count, and how to deal with what it holds. */
function listLines(
  result: ListResult,
  style: { readonly color: boolean; readonly again: readonly string[] }
): string[] {
  if (result.total === 0) return ["No delivery is held or out of attempts."];
  const shown = (Object.keys(COLUMNS) as Field[]).filter(field =>
    result.items.some(item => field in item)
  );
  const rows = result.items.map(item =>
    Object.fromEntries(
      shown.map(field => {
        const value = item[field];
        return [
          COLUMNS[field],
          typeof value === "string" ? printable(value) : value,
        ];
      })
    )
  );
  return [
    ...listText({
      items: rows,
      columns: shown.map(field => COLUMNS[field]),
      page: {
        total: result.total,
        limit: result.items.length,
        next: result.next,
        truncated: false,
      },
      command: style.again,
      color: style.color,
    }),
    "Held: its subscriber is not registered; it runs when the subscriber is registered again. Give one up with `nextly events abandon <delivery>` or `--subscriber <key>`.",
  ];
}

const eventsListOperation = defineOperation({
  id: "events.list",
  version: 1,
  command: ["events", "list"],
  aliases: [{ command: ["events", "report"], ...RENAMED }],
  summary:
    "List deliveries held for a subscriber that is not registered, or out of attempts",
  description:
    "Lists plugins' durable event deliveries that need an operator: those held because their subscriber is not registered, and those out of attempts, with each one's attempts and last failure. Reads only; changes nothing. Give one up with `nextly events abandon`.",
  input: LIST_INPUT,
  output: LIST_OUTPUT,
  level: "read",
  effects: {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local"],
  permission: BACKGROUND_WORK,
  dryRun: false,
  long: false,
  examples: [
    { summary: "Every delivery that needs an operator", input: {} },
    { summary: "The first ten", input: { limit: 10 } },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    const { reportStuckDeliveries } = await import(
      "../../../domains/plugin-events/report"
    );
    const stuck = await reportStuckDeliveries(siteDatabase(context));
    // In id order, as the report reads them: a page starts after the last id the one before showed.
    const from =
      input.after === undefined
        ? stuck
        : stuck.filter(delivery => delivery.id > (input.after ?? ""));
    const page =
      input.limit === undefined || input.all === true
        ? from
        : from.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(delivery => withFields(delivery, input.fields)),
      total: stuck.length,
      next: page.length < from.length && last !== undefined ? last.id : null,
    };
  },
  text: listLines,
});

/** One delivery abandoned, or that a dry run would abandon. */
const ABANDONED = z.object({
  id: z.string(),
  eventId: z.string(),
  subscriber: z.string(),
  status: z.string(),
});

const ABANDON_INPUT = z.object({
  /** The delivery to give up, typed after the command. */
  deliveryId: z
    .string()
    .optional()
    .meta({ [ARGUMENT_KEYWORD]: true }),
  /** Every open delivery to this subscriber (`<plugin>:<name>`, as the list shows it). */
  subscriber: z.string().optional(),
});

const ABANDON_OUTPUT = z.object({ abandoned: z.array(ABANDONED) });

/** One delivery as a line names it. */
function deliveryLine(delivery: z.output<typeof ABANDONED>): string {
  return `delivery ${printable(delivery.id)} to ${printable(delivery.subscriber)}`;
}

const eventsAbandonOperation = defineOperation({
  id: "events.abandon",
  version: 1,
  command: ["events", "abandon"],
  aliases: [],
  summary:
    "Give up a delivery, or every open delivery to a subscriber, keeping its record",
  description:
    "Gives up one durable event delivery, by its id, or every open delivery to one subscriber (`--subscriber <plugin>:<name>`): it is never tried again, its record (attempts, last failure) is kept, and its event finishes once nothing else is owed. A delivery a dispatcher is running right now is left alone. Nothing can put an abandoned delivery back. Run `nextly events list` first to find the ids.",
  input: ABANDON_INPUT,
  output: ABANDON_OUTPUT,
  // Nothing puts an abandoned delivery back in line, so it can't be undone.
  level: "critical",
  effects: {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local"],
  permission: BACKGROUND_WORK,
  dryRun: true,
  long: false,
  examples: [
    {
      summary: "Give up one delivery",
      input: { deliveryId: "1b4e28ba-2fa1-11d2-883f-0016d3cca427" },
    },
    {
      summary: "Give up every open delivery to a subscriber",
      input: { subscriber: "@acme/loyalty:award" },
    },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  // The deliveries the run would abandon, read as a dry run of it reads them: nothing is written.
  plan: async (context, input) => {
    const { abandonDurableDeliveries } = await import(
      "../../../domains/plugin-events/abandon"
    );
    const named = await abandonDurableDeliveries(
      siteDatabase(context),
      { deliveryId: input.deliveryId, subscriber: input.subscriber },
      { dryRun: true }
    );
    return {
      steps: named.map(
        delivery =>
          `Abandon ${deliveryLine(delivery)} (${printable(delivery.status)})`
      ),
      triggers: [],
      target: { deliveries: named.map(delivery => delivery.id) },
    };
  },
  run: async (context, input) => {
    const { abandonDurableDeliveries } = await import(
      "../../../domains/plugin-events/abandon"
    );
    return {
      abandoned: await abandonDurableDeliveries(siteDatabase(context), {
        deliveryId: input.deliveryId,
        subscriber: input.subscriber,
      }),
    };
  },
  text: ({ abandoned }) =>
    // Said plainly, so a mistyped id or subscriber does not read as done.
    abandoned.length === 0
      ? [
          "No open delivery matched that is not being run right now; nothing was abandoned. `nextly events list` lists the deliveries that need an operator.",
        ]
      : abandoned.map(delivery => `Abandoned ${deliveryLine(delivery)}.`),
});

/** The events group, as core's list holds it. */
export const EVENTS_OPERATIONS: readonly OperationDefinition[] = [
  eventsListOperation,
  eventsAbandonOperation,
];
