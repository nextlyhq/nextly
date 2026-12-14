import { answerUnusable } from "./errors";
import type { CheckedAnswer, ModelAnswer, PipelineRun } from "./types";

/** A reply wrapped in a Markdown code fence, as some models send JSON. */
const FENCED = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/;

/** The answer's JSON, or undefined when the text holds none. */
function jsonOf(text: string): { value: unknown } | undefined {
  const trimmed = text.trim();
  const unfenced = FENCED.exec(trimmed)?.[1] ?? trimmed;
  try {
    return { value: JSON.parse(unfenced) as unknown };
  } catch {
    return undefined;
  }
}

/**
 * The check step: the model's answer against the task's output shape. An
 * answer that isn't JSON, or isn't in the shape, is never used and never
 * asked for again (the same request would get the same kind of answer): the
 * run fails saying the answer couldn't be used, and nothing is written.
 * Parsed on zod's async path, since a task's shape may refine
 * asynchronously.
 */
export async function checkAnswer(
  run: PipelineRun,
  answer: ModelAnswer
): Promise<CheckedAnswer> {
  const unusable = () =>
    answerUnusable(`${run.task.owner}/${run.task.name}`, {
      provider: answer.answeredBy.provider,
      role: run.role.role,
    });
  const json = jsonOf(answer.text);
  if (json === undefined) throw unusable();
  const parsed = await run.task.output.safeParseAsync(json.value);
  if (!parsed.success) throw unusable();
  return { answer: json.value, output: parsed.data };
}
