/**
 * What `--yes` may answer: a routine question only. A data-loss consent and an approval-page
 * action are never its to answer, whoever asks and wherever; an agent's `--yes` answers nothing
 * about a target off the person's own machine. A question left unanswered names what the run needs
 * and the code it ends with: 1 for the consent, 5 for the approval, 2 for a person to allow.
 *
 * Every combination is listed, so a rule that let one through cannot pass by the cases chosen.
 * What would separate a correct rule from a plausible broken one: `--yes` taken as the consent;
 * an agent's `--yes` honoured on a saved site; a person's `--yes` refused off their machine, which
 * would break every deploy script that answers a routine question; and the consent refused with 2,
 * which reads as "fix something" where the person declined.
 */
import { describe, expect, it } from "vitest";

import { yesAnswer, type YesQuestion } from "../yes-answers";

const QUESTIONS: YesQuestion[] = ["routine", "data-loss", "approval"];
const BOOLEANS = [true, false];

/** Every question, by who asks and where, with the exit code the answer carries, or "yes". */
function table(): string[] {
  return QUESTIONS.flatMap(question =>
    BOOLEANS.flatMap(forAgent =>
      BOOLEANS.map(onThisMachine => {
        const answer = yesAnswer({ question, forAgent, onThisMachine });
        return `${question} ${forAgent ? "agent" : "person"} ${onThisMachine ? "here" : "elsewhere"}: ${answer.answered ? "yes" : answer.exitCode}`;
      })
    )
  );
}

describe("--yes", () => {
  it("answers routine questions only, an agent's only on its own machine", () => {
    expect(table()).toEqual([
      "routine agent here: yes",
      "routine agent elsewhere: 2",
      "routine person here: yes",
      "routine person elsewhere: yes",
      "data-loss agent here: 1",
      "data-loss agent elsewhere: 1",
      "data-loss person here: 1",
      "data-loss person elsewhere: 1",
      "approval agent here: 5",
      "approval agent elsewhere: 5",
      "approval person here: 5",
      "approval person elsewhere: 5",
    ]);
  });

  it("names what the run needs where it does not answer", () => {
    const needs = (question: YesQuestion, forAgent: boolean) => {
      const answer = yesAnswer({ question, forAgent, onThisMachine: false });
      return answer.answered ? undefined : answer.needs;
    };
    expect(needs("data-loss", false)).toContain("consent to lose data");
    expect(needs("approval", false)).toContain("approval page");
    expect(needs("routine", true)).toContain("a person to answer");
  });
});
