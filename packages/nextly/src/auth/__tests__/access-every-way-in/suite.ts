/**
 * What every way in answers about access, for one table of cases.
 *
 * The same caller asking the same thing of the same target can reach Nextly
 * through many doors: the REST API the admin uses, the Direct API, the
 * website's rendering path, plugin routes and services, relationship
 * population, the entity readers behind versions, translations, locks, widgets
 * and the dashboard, the system-resource readers, and the schema builder's
 * collection list. This suite sends one table of cases through all of them, so
 * moving a door onto a different decision can be checked row by row.
 *
 * Where a door writes (REST, the Direct API and a plugin service), the
 * target's table is also read whole before and after the write, and the
 * suite checks that a write the door did not allow left it exactly as it was,
 * and that one it allowed changed it. An answer alone cannot show a door that
 * refuses only after it has written.
 *
 * Two tests read the same answers:
 *
 * - **Today's answers** (characterization). Every row's answer at every door
 *   is pinned in `answers-today.txt`, disagreements included. It documents
 *   behaviour; it does not endorse it. Every dialect must give the same
 *   answers, so the one file is the expectation for all of them. When a change
 *   moves an answer on purpose, rerun with `-u`, and the diff of that file is
 *   the record of what moved.
 * - **One answer** (conformance). Each row has one answer, worked out in
 *   `table.ts` (`oneAnswer`) from the composition the access design states:
 *   the permission first, then a code rule that can only narrow; super-admin
 *   past every collection and Single rule; no key with super-admin authority;
 *   a plugin's person judged by the rule alone; and a visitor judged by the
 *   Public role's permissions, as boot seeding leaves them, or as the
 *   `public` setup grants them on targets of its own. A door listed in
 *   {@link NOT_YET_ONE_ANSWER} is not yet expected to give it everywhere: the
 *   cells where it disagrees are listed BY HAND in `known-disagreements.txt`,
 *   and run as expected failures named `NOT YET ONE ANSWER`, so each is
 *   watched failing. Every other cell must give the one answer. The list is
 *   kept apart from the answers on purpose: accepting a new answer with `-u`
 *   never makes a new disagreement acceptable, and a cell that starts agreeing
 *   fails the run until it is taken off the list. Nothing is skipped.
 * - **Asking the decision.** A door listed in {@link ASKS_THE_DECISION} asks
 *   the one decision, and keeps today's answer where it still differs through
 *   a named deviation (`auth/access/deviations`). Each of its listed cells
 *   names, after a `#`, the deviations that changed it, and must disagree with
 *   the one answer having recorded exactly those; every other cell must give
 *   the one answer. So no disagreement at such a door goes unexplained, and
 *   one whose deviation is removed fails until it is taken off the list.
 *
 * **Which rows.** The callers, rules, actions and targets are crossed in full,
 * and each row is sent to every door that can ask it (`table.ts`, `asks`). A
 * door with no way to name a caller or a target is left out of that row, and
 * the answer file shows `.` there. Publish and unpublish are each asked of a
 * collection, since they need permissions of their own, and each is judged on
 * top of the update rule. Without the access-control service, the read of a collection, a Single and a
 * related row is asked by a visitor, a user with and without the permission
 * and a role-based key, under no rule, a rule returning `true`, one returning
 * `false` and one returning `null`: the callers and rules whose answer a
 * missing service can change. A visitor is asked to create, update and
 * delete as every other caller is, so an anonymous write with no rule naming
 * it is pinned as refused at every door that can make it.
 *
 * **Without the service.** Lookups that ask the container per call are shown
 * no service. The Direct API's gates took the service when the instance
 * booted, so for that door the gates are built without it, as a boot without
 * the service builds them.
 *
 * **One dialect per file.** Each dialect runs in a file of its own, which
 * Vitest gives a fresh module graph, and shares one booted instance across
 * every row, so the cases of one dialect are seeded once and a failure names
 * the dialect it came from.
 *
 * **What a cell says.** `A` allowed, `R` refused, an HTTP status for a refusal
 * or failure that carried one, `E` a failure that carried none, `=<value>` a
 * check that answered something other than a boolean, `S` a media row
 * populated with its internal columns taken off, which presents a refusal,
 * and `.` not asked.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { DEVIATIONS, type Deviation } from "../../access/deviations";

import {
  getConfiguredTestDialects,
  type TestDialect,
} from "../../../plugins/test-nextly";

import { ask, targetSlug } from "./doors";
import { renderRefusals, type Refusal } from "./refusals";
import {
  doorsAsking,
  oneAnswerAt,
  renderAnswers,
  rowKey,
  rows,
  verdictOf,
  type Answer,
  type Door,
  type Row,
} from "./table";
import { boot, type World } from "./world";

/**
 * The ways in that do not yet give the one answer.
 *
 * A door is removed from this list when it moves onto the one decision; from
 * then on every row it asks must give the one answer. Until then, each of its
 * rows that disagrees is an expected failure named `NOT YET ONE ANSWER`.
 */
const NOT_YET_ONE_ANSWER: ReadonlySet<Door> = new Set<Door>(["rest", "bulk"]);

/**
 * The ways in that ask the one decision, keeping today's answer through named
 * deviations where it still differs. A door moves here from
 * {@link NOT_YET_ONE_ANSWER} when it starts asking the decision, and leaves
 * when no listed cell remains at it.
 */
const ASKS_THE_DECISION: ReadonlySet<Door> = new Set<Door>([
  "direct",
  "service",
  "website",
  "route",
  "lock",
  "system",
  "entity",
  "population",
  "can",
  "schema",
  "widget",
  "capabilities",
  "sample",
  "direct-default",
  "service-default",
]);

const ANSWERS_FILE = join(__dirname, "answers-today.txt");
const DISAGREEMENTS_FILE = join(__dirname, "known-disagreements.txt");
const REFUSALS_FILE = join(__dirname, "refusals-today.txt");

/** An answer that is a refusal's status, rather than a verdict or no answer. */
const isStatus = (answer: Answer) => /^\d{3}$/.test(answer);

/** One cell of the table: a row at a door, as the disagreements file names it. */
const cellKey = (row: Row, door: Door) => `${rowKey(row)} at ${door}`;

/**
 * The cells allowed to disagree with the one answer for now, as listed by hand,
 * each with the deviations named after its `#`, if any. Blank lines and lines
 * starting with `#` are ignored.
 */
function knownDisagreements(): Map<string, string[]> {
  return new Map(
    readFileSync(DISAGREEMENTS_FILE, "utf8")
      .split("\n")
      .map(line => line.trim())
      .filter(line => line !== "" && !line.startsWith("#"))
      .map(line => {
        const [cell = "", named = ""] = line.split("#");
        const deviations = named
          .split(",")
          .map(name => name.trim())
          .filter(name => name !== "");
        return [cell.trim(), deviations];
      })
  );
}

const doorOf = (cell: string) => cell.slice(cell.lastIndexOf(" ") + 1) as Door;

/** The whole suite for one dialect, skipped when that dialect is not set up. */
export function describeEveryWayIn(dialect: TestDialect): void {
  const configured = getConfiguredTestDialects().includes(dialect);
  const title = `every way in, one table of access cases (${dialect})`;
  (configured ? describe : describe.skip)(title, () => {
    const known = knownDisagreements();
    let world: World | undefined;
    const answers = new Map<string, Map<Door, Answer>>();
    // The deviations that changed each cell's answer, by cell.
    const deviated = new Map<string, Deviation[]>();
    // How each refused cell at a door with a status was answered, by cell.
    const refused = new Map<string, { refusal: Refusal; slug: string }>();
    // For each write a door was asked to make: the cell, its answer, and
    // whether the write reached the database.
    const writes: {
      cell: string;
      answer: Answer;
      landed: boolean;
      done: boolean;
      outsideKept?: boolean;
    }[] = [];

    beforeAll(async () => {
      // A rule that throws is reported by the doors that catch it.
      vi.spyOn(console, "error").mockImplementation(() => {});
      world = await boot(dialect);
      for (const row of rows()) {
        const byDoor = new Map<Door, Answer>();
        for (const door of doorsAsking(row)) {
          const {
            answer,
            deviations,
            refusal,
            landed,
            done,
            outsideKept,
            outside,
          } = await ask(world, row, door);
          byDoor.set(door, answer);
          deviated.set(cellKey(row, door), deviations);
          // Every answer that is a status is a refusal some door answered with,
          // so every one is recorded: no list of doors to fall out of date.
          if (isStatus(answer)) {
            // A status with nothing noted is recorded as such, so a door
            // that stops noting its refusals shows rather than drops out.
            refused.set(cellKey(row, door), {
              refusal: refusal ?? {
                status: Number(answer),
                code: "?",
                shape: "other",
                message: "",
              },
              slug: targetSlug(row),
            });
          }
          // A filtered write's twin outside the filter is refused as its own
          // cell is, so how it was refused is recorded beside the cell: an
          // unreadable twin must read as a missing entry, not a 403.
          if (outside && isStatus(outside.answer)) {
            refused.set(`${cellKey(row, door)} outside`, {
              refusal: outside.refusal ?? {
                status: Number(outside.answer),
                code: "?",
                shape: "other",
                message: "",
              },
              slug: targetSlug(row),
            });
          }
          if (landed !== undefined && done !== undefined) {
            writes.push({
              cell: cellKey(row, door),
              answer,
              landed,
              done,
              outsideKept,
            });
          }
        }
        answers.set(rowKey(row), byDoor);
      }
    }, 900_000);

    afterAll(async () => {
      vi.restoreAllMocks();
      await world?.t.destroy();
    });

    describe("today's answers", () => {
      it("are the answers the file records, for every row at every door", async () => {
        await expect(renderAnswers(answers)).toMatchFileSnapshot(ANSWERS_FILE);
      });

      it("refuse as the refusals file records: status, code, body and message", async () => {
        // POPULATION CONTROL: refusals were recorded, so the file is not
        // vacuously empty.
        expect(refused.size).toBeGreaterThan(0);
        await expect(renderRefusals(refused)).toMatchFileSnapshot(
          REFUSALS_FILE
        );
      });
    });

    describe("what a write leaves behind", () => {
      // Where a door writes, its answer is compared with the target's table,
      // read whole before and after: a door that refuses after the write has
      // happened would otherwise pass on its answer alone.
      const allowed = () => writes.filter(w => w.answer === "A");
      // A filtered write let through for the entry inside the rule's filter
      // alone, and refused for its twin outside it.
      const matching = () => writes.filter(w => w.answer === "M");
      const notAllowed = () =>
        writes.filter(w => w.answer !== "A" && w.answer !== "M");

      it("is nothing, wherever the write was not allowed", () => {
        // POPULATION CONTROL: refusals were watched, so `[]` is not vacuous.
        expect(notAllowed().length).toBeGreaterThan(0);
        // A filtered write's twin is held to the same: refused both ways,
        // its ask of the twin left the table as it was too.
        expect(
          notAllowed().filter(w => w.landed || w.outsideKept === false)
        ).toEqual([]);
      });

      it("is the write, wherever it was allowed", () => {
        // The control for the check above: a write that lands is seen, so
        // the comparison can tell a written table from an untouched one.
        expect(allowed().length).toBeGreaterThan(0);
        expect(allowed().filter(w => !w.done)).toEqual([]);
      });

      it("is the matching entry's write alone, wherever a filter limited it", () => {
        // POPULATION CONTROL: filtered writes were let through, so `[]` is
        // not vacuous. Each changed the entry inside the filter, and its
        // refused twin outside it was left as it was: the answer alone would
        // pass a door that refused the twin after writing it.
        expect(matching().length).toBeGreaterThan(0);
        expect(
          matching().filter(w => !w.done || w.outsideKept !== true)
        ).toEqual([]);
      });
    });

    describe("one answer", () => {
      it("lists only disagreements of cells this table asks, at doors not yet moved", () => {
        const asked = new Set(
          rows().flatMap(row =>
            doorsAsking(row).map(door => cellKey(row, door))
          )
        );
        const stale = [...known.keys()].filter(
          cell =>
            !asked.has(cell) ||
            !(
              NOT_YET_ONE_ANSWER.has(doorOf(cell)) ||
              ASKS_THE_DECISION.has(doorOf(cell))
            )
        );
        expect(stale).toEqual([]);
      });

      it("names deviations on every listed cell at a door asking the decision, and only there", () => {
        const misnamed = [...known].filter(([cell, named]) =>
          ASKS_THE_DECISION.has(doorOf(cell))
            ? named.length === 0 ||
              named.some(name => !DEVIATIONS.includes(name as Deviation))
            : named.length > 0
        );
        expect(misnamed).toEqual([]);
      });

      for (const row of rows()) {
        for (const door of doorsAsking(row)) {
          const expected = oneAnswerAt(row, door);
          const cell = cellKey(row, door);
          const name = `${cell} is ${expected}`;
          const named = known.get(cell);
          const check = () => {
            const answer = answers.get(rowKey(row))?.get(door);
            expect(answer, "the door was asked").toBeDefined();
            expect(verdictOf(answer ?? ".")).toBe(expected);
          };
          if (ASKS_THE_DECISION.has(door) && named) {
            it(`DEVIATES (${named.join(", ")}): ${name}`, () => {
              // A listed cell names the deviation that explains it, or it
              // would pass here having recorded none.
              expect(
                named.length,
                "a disagreement here names its deviation"
              ).toBeGreaterThan(0);
              const answer = answers.get(rowKey(row))?.get(door);
              expect(answer, "the door was asked").toBeDefined();
              expect(verdictOf(answer ?? ".")).not.toBe(expected);
              expect(deviated.get(cell)).toEqual(
                DEVIATIONS.filter(deviation => named.includes(deviation))
              );
            });
          } else if (NOT_YET_ONE_ANSWER.has(door) && named) {
            it.fails(`NOT YET ONE ANSWER: ${name}`, check);
          } else {
            it(name, check);
          }
        }
      }
    });
  });
}
