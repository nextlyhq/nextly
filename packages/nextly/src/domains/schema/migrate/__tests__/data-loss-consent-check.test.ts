/**
 * The judgement of a run's deletions asks the host's check before any consent is read or any
 * question asked, and only where the run deletes something now: nothing to delete, or deletions a
 * run writes into a file for a later run to make, ask nothing.
 */
import { afterEach, describe, expect, it } from "vitest";

import { judgeDataLoss, NO_CONSENT } from "../data-loss-consent";
import { holdDataLossConsentTo } from "../data-loss-consent-check";

const refused = new Error("may not consent");
const asked: string[] = [];

/** `deletions` judged with a terminal that answers yes, as a run that could ask. */
const judged = (deletesNow?: boolean, deletions = [DROP]) =>
  judgeDataLoss({
    deletions,
    consent: NO_CONSENT,
    interactive: true,
    ask: async question => {
      asked.push(question);
      return true;
    },
    print: () => {},
    ...(deletesNow === undefined ? {} : { deletesNow }),
  });

const DROP = { kind: "table" as const, table: "dc_posts" };

afterEach(() => {
  holdDataLossConsentTo(undefined);
  asked.length = 0;
});

describe("who may consent to deleting data", () => {
  it("refuses before asking, where the check refuses", async () => {
    holdDataLossConsentTo(() => {
      throw refused;
    });

    await expect(judged()).rejects.toBe(refused);
    expect(asked).toEqual([]);
  });

  it("asks nothing of the check where nothing is deleted now", async () => {
    holdDataLossConsentTo(() => {
      throw refused;
    });

    await expect(judged(undefined, [])).resolves.toEqual({ kind: "proceed" });
    await expect(judged(false)).resolves.toEqual({ kind: "proceed" });
  });

  it("judges as before where no check is held", async () => {
    await expect(judged()).resolves.toEqual({ kind: "proceed" });
    expect(asked).toEqual(["Delete this data?"]);
  });
});
