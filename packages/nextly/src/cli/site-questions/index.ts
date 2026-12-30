/**
 * The question a person's own run on a live site puts at their terminal before it is sent.
 *
 * Only a person's own run is asked: through a saved site's door, with no agent pass named by the
 * site, no coding agent found running the command line, and a terminal that can be asked
 * (`canPrompt`). An agent is never asked: its pass is governed by the site's own rules. A
 * person's own run with no terminal to ask at needs `--yes` instead. What is asked follows the
 * run's level, as the run path computes it (`levelForRun`):
 *
 * - `change`: `Run this on <host>? [y/N]`, after the run's plan where the site answered a dry run
 *   for it, or a summary of the command and its input where it did not. Only `y` or `yes` is a
 *   yes; Enter and the end of input are no. Ctrl-C is no answer at all: the run stops (exit 130).
 * - `change`, of an operation that declares it removes data (`effects.destroys`) and works on
 *   content or media (`worksOnContentOrMedia`): the site's saved name, typed exactly, in place of
 *   y/N.
 * - any other level asks nothing here: a read or a draft changes nothing others see, and a
 *   `critical` run is held by the site for its approval page.
 *
 * Everything here decides or formats; `ask-before-run.ts` asks.
 *
 * @module cli/site-questions
 * @experimental
 */
import { looksLikeSecret } from "../../observability/credential-shapes";
import {
  isCredentialField,
  redactCredentialsInText,
} from "../../observability/mask-emails";
import type {
  OperationDefinition,
  OperationEffects,
  RiskLevel,
} from "../../operations/definition";
import { withoutControls } from "../commands/login-site";

/**
 * What the terminal answers where the person pressed Ctrl-C at the question: not an answer, so not
 * a no either. The run stops there, as a run interrupted by Ctrl-C stops, with nothing sent.
 *
 * @experimental
 */
export const INTERRUPTED = Symbol("interrupted");

/**
 * What the terminal answers a question with: the line typed, null where the input ended (Ctrl-D,
 * a closed pipe), or `INTERRUPTED` for Ctrl-C.
 *
 * @experimental
 */
export type TerminalAnswer = string | null | typeof INTERRUPTED;

/** What decides whether a run on a live site is asked about at this terminal. */
export interface AskFacts {
  /** `canPrompt`: standard input and output are terminals, outside CI, without `--non-interactive`. */
  readonly canPrompt: boolean;
  /** The agent the site names the run's credential for (an agent pass or a marked key), or null. */
  readonly siteAgent: string | null;
  /** The coding agent detected running the command line, or null. */
  readonly localAgent: string | null;
}

/**
 * Whether the run is an agent's: the site names an agent pass, or a coding agent runs the command
 * line. Such a run is never asked, and `--yes` from it counts only on the person's own machine.
 *
 * @experimental
 */
export function runByAgent(facts: Omit<AskFacts, "canPrompt">): boolean {
  return facts.siteAgent !== null || facts.localAgent !== null;
}

/**
 * Whether a run on a live site may be asked about here: only a person's own run (no agent pass,
 * no coding agent detected) at a terminal that can be asked (`canPrompt`).
 *
 * @experimental
 */
export function asksAtTerminal(facts: AskFacts): boolean {
  return facts.canPrompt && !runByAgent(facts);
}

/** A stored permission on media, spelled as stored: `read-media`, `delete-media`. */
const MEDIA_PERMISSION = /-media$/;

/**
 * What of an operation's declaration the question reads: whether it removes data, whether it
 * works on content, and its permission. An operation's own declaration fits it; so does what a
 * site's door states of each operation of a plan (`cli/door-client/plan-on-site`), since a plan
 * may name operations this command line has no declaration of, such as a plugin's.
 *
 * @experimental
 */
export interface QuestionedDeclaration {
  readonly effects: Pick<OperationEffects, "destroys">;
  readonly content?: OperationDefinition["content"];
  /** Its kind, and the stored permission's name where the kind is `permission`. */
  readonly permission: { readonly kind: string; readonly name?: string };
}

/**
 * Whether `operation` works on content or media, from its declaration alone: it declares that it
 * reads or writes a collection's or Single's content (`content`), or its permission is one on
 * media (`<action>-media`). A declaration, never a guess from its name or its words.
 *
 * @experimental
 */
export function worksOnContentOrMedia(
  operation: Pick<QuestionedDeclaration, "content" | "permission">
): boolean {
  return (
    operation.content !== undefined ||
    (operation.permission.kind === "permission" &&
      MEDIA_PERMISSION.test(operation.permission.name ?? ""))
  );
}

/** What a run on a live site asks at the terminal before it is sent. */
export type SiteQuestion = "none" | "yes-or-no" | "typed-name";

/**
 * The question a run at `level` of `operation` puts: none below or above `change`, the site's name
 * typed for one that removes content or media, and y/N for any other change.
 *
 * @experimental
 */
export function questionFor(
  level: RiskLevel,
  operation: QuestionedDeclaration
): SiteQuestion {
  if (level !== "change") return "none";
  return operation.effects.destroys && worksOnContentOrMedia(operation)
    ? "typed-name"
    : "yes-or-no";
}

/** The words of each question, for the site at `host` saved as `name`. */
export function questionText(
  question: Exclude<SiteQuestion, "none">,
  host: string,
  name: string
): string {
  return question === "typed-name"
    ? `This removes content or media on ${host}. Type the site's name, ${name}, to run it:`
    : `Run this on ${host}? [y/N]`;
}

/**
 * Whether `answer` (null for the end of input) says go ahead: `y` or `yes`, in any
 * case, for y/N; the site's saved name exactly for the typed name. Anything else is no.
 *
 * @experimental
 */
export function answeredYes(
  question: Exclude<SiteQuestion, "none">,
  answer: string | null,
  name: string
): boolean {
  if (answer === null) return false;
  if (question === "typed-name") return answer === name;
  const said = answer.trim().toLowerCase();
  return said === "y" || said === "yes";
}

/** The most of a text value a summary shows, so one long value can't fill the terminal. */
const SHOWN_TEXT = 80;

/** What a summary shows in place of a value it must not print. */
const HIDDEN = "[redacted]";

/** `count` of `unit`, as one or as several: `1 item`, `2 items`. */
function counted(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/**
 * A text value as a summary shows it: hidden whole where it has a credential's shape; otherwise
 * with every credential inside it taken out as the logs take it out (`redactCredentialsInText`:
 * a password before a host in an address, a `Bearer` token, a `token=` parameter, …), and only
 * then cut short, so a cut never leaves part of a credential behind.
 */
function shownText(value: string): string {
  if (looksLikeSecret(value)) return HIDDEN;
  const redacted = redactCredentialsInText(value);
  return JSON.stringify(
    redacted.length > SHOWN_TEXT
      ? `${redacted.slice(0, SHOWN_TEXT - 1)}…`
      : redacted
  );
}

/**
 * One input value as a summary shows it. A field the logs hide by its name (`isCredentialField`:
 * `password`, `token`, `apiKey`, …) and a text with a credential's shape (`looksLikeSecret`) are
 * hidden: beyond the fields an operation declares secret (`secretInputs`, hidden by
 * `summaryLines`), its input schema marks none, so the one rule the logs follow is the one
 * followed here. A list or an object is counted, never opened, so nothing under it can be
 * printed.
 */
function shownValue(key: string, value: unknown): string {
  if (isCredentialField(key, value)) return HIDDEN;
  if (typeof value === "string") return shownText(value);
  if (Array.isArray(value)) return `[${counted(value.length, "item")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${counted(Object.keys(value).length, "field")}}`;
  }
  return String(value);
}

/**
 * What a run shows before its question where it has no plan from the site: the command, the host
 * it would run on, and each top-level field of its input with its value (`shownValue`). Every line
 * is made safe to print, since a field's name or value may carry a control character. A field
 * in `secretFields` (the operation's declared secret inputs) is hidden whatever its name or value.
 *
 * @experimental
 */
export function summaryLines(
  command: readonly string[],
  host: string,
  input: unknown,
  secretFields: readonly string[] = []
): string[] {
  const head = `Run \`nextly ${command.join(" ")}\` on ${host}`;
  // An input that is not an object (a list, a value given with `--data`) is shown as one value.
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return [
      withoutControls(
        input === undefined
          ? `${head} with no input.`
          : `${head} with ${shownValue("", input)}.`
      ),
    ];
  }
  const fields = Object.entries(input);
  if (fields.length === 0) return [withoutControls(`${head} with no input.`)];
  return [
    `${withoutControls(head)} with:`,
    ...fields.map(([key, value]) =>
      withoutControls(
        `  ${key}: ${secretFields.includes(key) ? HIDDEN : shownValue(key, value)}`
      )
    ),
  ];
}
