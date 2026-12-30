/**
 * Which operations the command line reaches: any on one of its own doors, and none only chat apps
 * reach. What separates it from a plausible broken rule: a door left out, so an operation loses
 * its command, or a chat app's door taken for one of the command line's.
 */
import { describe, expect, it } from "vitest";

import { DOORS } from "../definition";
import { commandLineDoors, onCommandLine } from "../doors";

describe("the command line's doors", () => {
  it("are every door but a chat app's, in the operation's order", () => {
    expect(commandLineDoors({ doors: DOORS })).toEqual([
      "local",
      "deploy",
      "site",
    ]);
  });

  it.each(["local", "deploy", "site"] as const)(
    "reach an operation on %s alone",
    door => {
      expect(onCommandLine({ doors: [door] })).toBe(true);
    }
  );

  it("reach none only chat apps reach", () => {
    expect(onCommandLine({ doors: ["chat"] })).toBe(false);
    expect(onCommandLine({ doors: [] })).toBe(false);
  });
});
