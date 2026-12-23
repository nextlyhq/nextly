import type { AIAttribution } from "./attribution";

/** The longest name a line quotes whole, inside the activity log's 256-character facts. */
const NAME_MAX = 80;

/** A name cut to {@link NAME_MAX} characters, so a line always fits. */
function cut(name: string): string {
  return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1)}…` : name;
}

/**
 * @experimental Who made an AI result, as the activity log says it:
 *
 * - `AI (<task>, <model>) for <person>` when the person ran it;
 * - `<agent> for <person>, using the site's AI` when an agent acting for
 *   them did;
 * - `AI (<task>, <model>)` for trusted server code, which acts for no one.
 *
 * The task by its own name, without its owner, and every name cut to fit, so
 * a line fits the log's facts. `person` is how the log names the person.
 */
export function aiMadeByWords(
  attribution: Pick<AIAttribution, "task" | "model" | "agent">,
  person: string | null
): string {
  const ai = `AI (${cut(attribution.task.name)}, ${cut(attribution.model ?? "unknown model")})`;
  if (person === null) return ai;
  if (attribution.agent !== null) {
    const agent = attribution.agent.name ?? attribution.agent.id;
    return `${cut(agent)} for ${cut(person)}, using the site's AI`;
  }
  return `${ai} for ${cut(person)}`;
}
