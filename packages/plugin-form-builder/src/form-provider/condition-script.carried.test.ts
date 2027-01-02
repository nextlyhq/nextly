/**
 * The server's own functions the conditions' part of the page module
 * carries, one group per module: each is in the module exactly as written,
 * and, run on its own in a context with nothing of the server's, answers as
 * the server's does. So the page holds no second copy of a server rule.
 */
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

import {
  OTHER_CHOICE_RULES,
  OTHER_VALUE,
  postedPicks,
} from "../utils/other-choice";

import type { AnyFormField, ConsentFormField } from "../types";
import { CONSENT_RULES, consentAnswerOf } from "../utils/consent";
import {
  CONDITION_RULES,
  conditionDependencies,
  fieldsHiddenByCondition,
  namesRead,
} from "../utils/evaluate-conditions";
import { ANSWER_RULES, coercedAnswer, isBlank } from "../utils/generate-schema";

import { botCheckScriptRoute } from "./bot-check-script";
import { POSTED_ANSWER_RULES, postedAnswer } from "./posted-answer";

/** A function of the server's, as a group lists it. */
type Rule = (...args: never[]) => unknown;

/** The module as the plugin's route serves it. */
async function servedModule(): Promise<string> {
  const answer = (botCheckScriptRoute().handler as () => Response)();
  return await answer.text();
}

/** A group's functions, run on their own: each by its name. */
function alone(rules: readonly Rule[]): Record<string, Rule> {
  const names = rules.map(rule => rule.name).join(", ");
  return runInNewContext(
    `(() => {\n${rules.map(rule => `const ${rule.name} = ${String(rule)};`).join("\n")}\nreturn { ${names} };\n})()`
  ) as Record<string, Rule>;
}

/** Each group, and the answers its functions give, page and server alike. */
const GROUPS: [string, readonly Rule[], (run: Record<string, Rule>) => void][] =
  [
    [
      "a choice's posted picks, Other folded in (utils/other-choice)",
      OTHER_CHOICE_RULES,
      run => {
        const cases: [string[], string | undefined, string | undefined][] = [
          [["a", ""], undefined, undefined],
          [["a", OTHER_VALUE], " Mine ", OTHER_VALUE],
          [[OTHER_VALUE], "  ", OTHER_VALUE],
          [[], " typed ", OTHER_VALUE],
          [["", "b"], "ignored", OTHER_VALUE],
          [[], undefined, OTHER_VALUE],
        ];
        for (const [sent, text, other] of cases) {
          expect(
            (run.postedPicks as typeof postedPicks)(sent, text, other)
          ).toEqual(postedPicks(sent, text, other));
        }
      },
    ],
    [
      "a field's answer from its posted values (form-provider/posted-answer)",
      POSTED_ANSWER_RULES,
      run => {
        for (const shape of ["box", "all", "last"]) {
          for (const values of [["a"], ["a", "b"]]) {
            expect(
              (run.postedAnswer as typeof postedAnswer)(shape, values)
            ).toEqual(postedAnswer(shape, values));
          }
        }
      },
    ],
    [
      "an answer coerced by its field's type, and a blank one (utils/generate-schema)",
      ANSWER_RULES,
      run => {
        for (const value of [
          "",
          " ",
          null,
          undefined,
          [],
          [""],
          0,
          false,
          "a",
        ]) {
          expect(
            (run.isBlank as typeof isBlank)(value),
            JSON.stringify(value)
          ).toBe(isBlank(value));
        }
        const values: unknown[] = [
          "12.5",
          "x",
          "on",
          "1",
          "no",
          "  t  ",
          3,
          true,
          null,
          undefined,
          ["a"],
        ];
        for (const type of [
          "number",
          "checkbox",
          "text",
          "email",
          "phone",
          "url",
          "textarea",
          "hidden",
          "date",
          "radio",
        ]) {
          for (const value of values) {
            expect(
              (run.coercedAnswer as typeof coercedAnswer)(type, value),
              `${type} ${JSON.stringify(value)}`
            ).toEqual(coercedAnswer(type, value));
          }
        }
      },
    ],
    [
      "a consent's answer (utils/consent)",
      CONSENT_RULES,
      run => {
        const field = { agreementText: "I agree." } as ConsentFormField;
        const values: unknown[] = [
          "on",
          "true",
          "1",
          "no",
          true,
          false,
          { agreed: true, text: "Other words" },
          { agreed: "yes", text: "x" },
          undefined,
        ];
        for (const value of values) {
          expect(
            (run.consentAnswerOf as typeof consentAnswerOf)(value, field),
            JSON.stringify(value)
          ).toEqual(consentAnswerOf(value, field));
        }
      },
    ],
    [
      "which fields conditions hide, and the names each reads (utils/evaluate-conditions)",
      CONDITION_RULES,
      run => {
        const when = (field: string, comparison: string, value?: unknown) => ({
          enabled: true,
          action: "show",
          operator: "AND",
          conditions: [{ field, comparison, value }],
        });
        const fields = [
          { name: "plan" },
          { name: "privacy", conditionalLogic: when("plan", "equals", "pro") },
          {
            name: "newsletter",
            conditionalLogic: when("privacy.agreed", "equals", true),
          },
        ] as unknown as AnyFormField[];
        for (const field of fields) {
          expect(
            (run.namesRead as typeof namesRead)(field),
            field.name
          ).toEqual(namesRead(field));
        }
        // The dependency walk, with a loop: what each field depends on.
        const looped = [
          ...fields,
          { name: "a", conditionalLogic: when("b", "isNotEmpty") },
          { name: "b", conditionalLogic: when("a", "isNotEmpty") },
        ] as unknown as AnyFormField[];
        const pageWalk = (
          run.conditionDependencies as typeof conditionDependencies
        )(looped);
        const serverWalk = conditionDependencies(looped);
        for (const field of looped) {
          expect([...pageWalk(field.name)].sort(), field.name).toEqual(
            [...serverWalk(field.name)].sort()
          );
        }
        for (const answers of [
          { plan: "pro", privacy: { agreed: true } },
          { plan: "basic", privacy: { agreed: true } },
        ]) {
          // A set made in the other context: compared by what it holds.
          const hidden = (
            run.fieldsHiddenByCondition as typeof fieldsHiddenByCondition
          )(fields, answers);
          expect([...hidden].sort()).toEqual(
            [...fieldsHiddenByCondition(fields, answers)].sort()
          );
        }
      },
    ],
  ];

describe("the server's functions the page carries", () => {
  it.each(GROUPS)(
    "%s: carried as written, and answering as the server's",
    async (_, rules, check) => {
      const served = await servedModule();
      // Must-be-found: the group names functions at all.
      expect(rules.length).toBeGreaterThan(0);
      for (const rule of rules) {
        expect(rule.name, String(rule)).toMatch(/^[A-Za-z_$][\w$]*$/);
        expect(served).toContain(`const ${rule.name} = ${String(rule)};`);
      }
      check(alone(rules));
    }
  );
});
