/**
 * The judgement of a run's deletions asks the host's check where a consent is honoured: a consent
 * given by flag or variable, or a question about to be asked, before either is acted on. A run
 * with no consent and nobody to ask honours none; nothing to delete, or deletions a run writes into
 * a file for a later run to make, ask nothing. A consent honoured with no check installed yet is
 * remembered, for a host that installs its check later in the run.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  judgeDataLoss,
  NO_CONSENT,
  resolveDataLossConsent,
} from "../data-loss-consent";
import {
  dataLossConsentHonoured,
  forgetDataLossConsent,
  holdDataLossConsentTo,
} from "../data-loss-consent-check";

const refused = new Error("may not consent");
const asked: string[] = [];

/** `deletions` judged with a terminal that answers yes, as a run that could ask. */
const judged = (
  deletesNow?: boolean,
  deletions = [DROP],
  how: { interactive: boolean; consent: typeof NO_CONSENT } = {
    interactive: true,
    consent: NO_CONSENT,
  }
) =>
  judgeDataLoss({
    deletions,
    consent: how.consent,
    interactive: how.interactive,
    ask: async question => {
      asked.push(question);
      return true;
    },
    print: () => {},
    ...(deletesNow === undefined ? {} : { deletesNow }),
  });

const DROP = { kind: "table" as const, table: "dc_posts" };

/** `--accept-data-loss` with no list: a consent to every deletion. */
const GIVEN = resolveDataLossConsent({ flag: true, env: {} });

afterEach(() => {
  forgetDataLossConsent();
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

  it("refuses a consent given by flag, with nobody to ask", async () => {
    holdDataLossConsentTo(() => {
      throw refused;
    });

    await expect(
      judged(undefined, [DROP], { interactive: false, consent: GIVEN })
    ).rejects.toBe(refused);
  });

  it("asks nothing of the check where no consent is given and nobody can be asked", async () => {
    holdDataLossConsentTo(() => {
      throw refused;
    });

    await expect(
      judged(undefined, [DROP], { interactive: false, consent: NO_CONSENT })
    ).resolves.toMatchObject({ kind: "refused", reason: "needs-consent" });
    expect(dataLossConsentHonoured()).toBe(false);
  });

  it("remembers a consent honoured before any check is held", async () => {
    await expect(
      judged(undefined, [DROP], { interactive: false, consent: GIVEN })
    ).resolves.toEqual({ kind: "proceed" });
    expect(dataLossConsentHonoured()).toBe(true);

    forgetDataLossConsent();
    expect(dataLossConsentHonoured()).toBe(false);
  });

  it("judges as before where no check is held", async () => {
    await expect(judged()).resolves.toEqual({ kind: "proceed" });
    expect(asked).toEqual(["Delete this data?"]);
  });
});
