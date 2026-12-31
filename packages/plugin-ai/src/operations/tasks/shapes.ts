import type { AITaskOfPlugin } from "@nextlyhq/plugin-sdk";
import { z } from "zod";

/**
 * A task's own shape as it is published: what a reader of the operation is
 * told of it. The shape itself is asked by core when the task runs, on its
 * input before anything is sent and on the model's answer after, so nothing is
 * parsed twice: a shape that changes what it parses would refuse its own
 * result. One that can't be described, or that refers to parts of itself by
 * their place in a document, is left open.
 */
export function published(
  shape: unknown,
  io: "input" | "output"
): z.ZodType<unknown> {
  try {
    const json = {
      ...z.toJSONSchema(shape as z.ZodType, { io, unrepresentable: "any" }),
    };
    // What these say holds only at the root of a document.
    delete json.$schema;
    delete json.$id;
    delete json.id;
    if (JSON.stringify(json).includes('"$ref"')) return z.unknown();
    return z.unknown().meta(json);
  } catch {
    return z.unknown();
  }
}

/** The collection a run works on, as core's target takes it. */
export const COLLECTION: z.ZodString = z.string().min(1).max(100);
export const ENTRY_ID: z.ZodString = z.string().min(1).max(64);
export const FIELD: z.ZodString = z.string().min(1).max(200);

/** Millionths of a US dollar, or null where the model has no price. */
export const MICRO_USD: z.ZodType<number | null> = z
  .number()
  .int()
  .nonnegative()
  .nullable();

/** What a task's run is estimated at before it is sent. */
export interface Estimate {
  provider: string;
  model: string;
  costMicroUsd: number | null;
  /** Whether a saved answer is used: nothing is sent, and it costs nothing. */
  saved: boolean;
}
export const ESTIMATE: z.ZodType<Estimate> = z.object({
  provider: z.string(),
  model: z.string(),
  costMicroUsd: MICRO_USD,
  saved: z.boolean(),
});

/** What a run used, as the usage ledger keeps it. */
export interface Cost {
  model: string | null;
  tokensIn: number;
  tokensOut: number;
  costMicroUsd: number | null;
}
export const COST: z.ZodType<Cost> = z.object({
  model: z.string().nullable(),
  tokensIn: z.number(),
  tokensOut: z.number(),
  costMicroUsd: MICRO_USD,
});

/** The longest title a line gives whole. */
const TITLE_MOST = 100;

/** A task as a line names it: its title where it has one, and both of its names. */
export function titleOf({ owner, name, title }: AITaskOfPlugin): string {
  const oneLine = (text: unknown): string =>
    typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  const shown = [...oneLine(title)].slice(0, TITLE_MOST).join("").trim();
  const both = oneLine(`${owner}/${String(name)}`);
  return shown === "" ? both : `"${shown}" (${both})`;
}

/**
 * `value` as lines of JSON a person reads in a terminal. What a model answered
 * may hold anything, so a character that steers a terminal or turns the reading
 * order around is written by its code, as JSON writes the ones below a space.
 */
export function jsonLines(value: unknown): string[] {
  return JSON.stringify(value ?? null, null, 2)
    .replace(
      /[\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
      each => `\\u${each.charCodeAt(0).toString(16).padStart(4, "0")}`
    )
    .split("\n");
}

/** What a task says it does, as its operation's description takes it. */
export function describedAs({ description }: AITaskOfPlugin): string {
  return typeof description === "string" && description.trim() !== ""
    ? ` ${description.trim()}`
    : "";
}
