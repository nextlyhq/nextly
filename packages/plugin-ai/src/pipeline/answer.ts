/** A reply wrapped in a Markdown code fence, as some models send JSON. */
const FENCED = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/;

/**
 * The model's answer as a value: its JSON when it answered with JSON (inside
 * a code fence or not), otherwise the text itself. Read, never judged: core
 * checks it against the task's output shape before handing it to anyone, and
 * fails the run with what it cost when it doesn't match, so an answer that
 * fits nothing is refused there, once, not guessed at here.
 */
export function answerOf(text: string): unknown {
  const trimmed = text.trim();
  const unfenced = FENCED.exec(trimmed)?.[1] ?? trimmed;
  try {
    return JSON.parse(unfenced) as unknown;
  } catch {
    return text;
  }
}
