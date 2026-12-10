/**
 * The CLI's notice: shown once per notice version, recorded as shown, never
 * shown again for a version already seen, and saying exactly what the docs
 * page says is never sent.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { NOTICE_LINES, showNoticeOnce } from "../notice";

/** A machine that has shown `shown`, recording what is written and marked. */
function machine(shown: number) {
  const record = { written: [] as string[], marked: [] as number[] };
  return {
    record,
    machine: {
      shown,
      markShown: (version: number) => void record.marked.push(version),
      write: (text: string) => void record.written.push(text),
    },
  };
}

describe("the notice", () => {
  it.each([0, 1])(
    "is shown, and recorded, on a machine that has shown version %i",
    shown => {
      const { record, machine: m } = machine(shown);
      expect(showNoticeOnce(2, m)).toBe(true);
      expect(record.written).toEqual([`${NOTICE_LINES.join("\n")}\n`]);
      expect(record.marked).toEqual([2]);
    }
  );

  it.each([2, 3])(
    "is not shown again on a machine that has shown version %i",
    shown => {
      const { record, machine: m } = machine(shown);
      expect(showNoticeOnce(2, m)).toBe(false);
      expect(record).toEqual({ written: [], marked: [] });
    }
  );

  it("says what is never sent in the docs page's own words", () => {
    const page = readFileSync(
      fileURLToPath(
        new URL("../../../../../../docs/telemetry.mdx", import.meta.url)
      ),
      "utf8"
    );
    const neverSent = /^Never sent: .*$/m.exec(page)?.[0];
    expect(neverSent).toBeDefined();
    const notice = NOTICE_LINES.join(" ").replace(/\s+/g, " ");
    expect(notice).toContain(neverSent);
  });

  it("names the way to turn it off and the page that lists what is sent", () => {
    const notice = NOTICE_LINES.join("\n");
    expect(notice).toContain("nextly telemetry disable");
    expect(notice).toContain("NEXTLY_TELEMETRY_DISABLED=1");
    expect(notice).toContain("https://nextlyhq.com/docs/telemetry");
  });
});
