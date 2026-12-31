/**
 * The tasks the suite of AI jobs over many entries runs, and the plugin they
 * belong to.
 */
import { z } from "zod";

/** The plugin that brings the tasks. */
export const OWNER = "@test/words";

/** What the tasks say one entry takes. */
const HINT = { inputTokens: 1_000, outputTokens: 100_000 };

/** A task a bulk job may run, named `name`, changed as `over` says. */
export const task = (
  name: string,
  over: Record<string, unknown> = {}
): Record<string, unknown> => ({
  name,
  version: 1,
  title: `Write ${name}`,
  description: `The ${name} task.`,
  input: z.object({}),
  output: z.object({ alt: z.string() }),
  role: "fast",
  instructions: "Describe the entry in one sentence.",
  reads: ["title", "body", "notes"],
  resultGoesTo: "suggestion",
  bulk: true,
  costHint: HINT,
  toResult: (output: unknown) => (output as { alt: string }).alt,
  ...over,
});
