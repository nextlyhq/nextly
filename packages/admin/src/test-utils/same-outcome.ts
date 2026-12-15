/**
 * Whether a `zod/mini` schema judges every input as the schema it replaced,
 * written with zod's chained API, did.
 *
 * The admin's schemas moved to `zod/mini` so that no route ships the chained
 * API, and the move must not change a single message a person reads. Each
 * input is parsed by both schemas, and the two outcomes must be equal: the
 * same pass or fail; on a pass the same parsed value, so a transform, a
 * default or a stripped key reads the same; on a fail the same issues, in
 * order, each with its path, code and message.
 *
 * The chained schemas are kept, as they were written, in `classic-zod/`.
 *
 * @module test-utils/same-outcome
 */
import { expect } from "vitest";

interface Issue {
  readonly code?: string;
  readonly path: readonly PropertyKey[];
  readonly message: string;
}

/** What both kinds of schema answer `safeParse` with. */
type ParseResult =
  | { readonly success: true; readonly data: unknown }
  | {
      readonly success: false;
      readonly error: { readonly issues: readonly Issue[] };
    };

/** A schema of either kind, as far as this comparison reads it. */
export interface Judges {
  safeParse(input: unknown): ParseResult;
}

/** One input's outcome: the parsed value, or each issue as a person sees it. */
type Outcome =
  | { success: true; data: unknown }
  | {
      success: false;
      issues: Array<{
        path: PropertyKey[];
        code: string | undefined;
        message: string;
      }>;
    };

function outcomeOf(schema: Judges, input: unknown): Outcome {
  const result = schema.safeParse(input);
  if (result.success) return { success: true, data: result.data };
  return {
    success: false,
    issues: result.error.issues.map(issue => ({
      path: [...issue.path],
      code: issue.code,
      message: issue.message,
    })),
  };
}

/** An input, named for the failure message. */
function describeInput(input: unknown): string {
  if (typeof input === "symbol") return input.toString();
  try {
    // `undefined` for undefined itself, a function or a symbol.
    return JSON.stringify(input) ?? "undefined";
  } catch {
    return "an input JSON cannot write";
  }
}

/**
 * Asserts `mini` gives every input of `inputs` the outcome `chained` gives it.
 *
 * A table the chained schema accepts whole, or refuses whole, could not tell a
 * mini schema that judges correctly from one that always passes or always
 * fails, so each table must hold at least one input of each.
 */
export function expectSameOutcomes(
  chained: Judges,
  mini: Judges,
  inputs: readonly unknown[]
): void {
  const outcomes = inputs.map(input => ({
    input,
    chained: outcomeOf(chained, input),
    mini: outcomeOf(mini, input),
  }));
  expect(
    outcomes.some(outcome => outcome.chained.success),
    "the table holds an input the schema accepts"
  ).toBe(true);
  expect(
    outcomes.some(outcome => !outcome.chained.success),
    "the table holds an input the schema refuses"
  ).toBe(true);
  for (const outcome of outcomes) {
    expect(outcome.mini, describeInput(outcome.input)).toStrictEqual(
      outcome.chained
    );
  }
}
