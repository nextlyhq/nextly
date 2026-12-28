/**
 * The plugin options a run of `nextly plugins add` started by
 * `nextly plugins update` reads from its standard input, so no option value
 * is ever on its command line, where any process on the machine can read it.
 *
 * What would separate a correct reader from a broken one: one that reads
 * its input where it was not told to, one that leaves the marker for the
 * processes it starts, or one that takes a document of another shape.
 */
import { Readable } from "node:stream";

import { describe, expect, it } from "vitest";

import { OPTIONS_ON_STDIN, optionsFromParent } from "./options-from-parent";

const input = (text: string) => Readable.from([text]);

describe("the options a parent run passes on standard input", () => {
  it("are read where the run was told they come there, and the marker is taken away", async () => {
    const env: Record<string, string | undefined> = { [OPTIONS_ON_STDIN]: "1" };
    expect(
      await optionsFromParent(
        input(
          JSON.stringify({ options: ["color=teal", "site=https://x.example"] })
        ),
        env
      )
    ).toEqual(["color=teal", "site=https://x.example"]);
    expect(env[OPTIONS_ON_STDIN]).toBeUndefined();
  });

  it("are not read where the run was not told so", async () => {
    expect(
      await optionsFromParent(input(JSON.stringify({ options: ["a=b"] })), {})
    ).toBeUndefined();
  });

  it("refuse a document of another shape", async () => {
    await expect(
      optionsFromParent(input(JSON.stringify({ options: [1] })), {
        [OPTIONS_ON_STDIN]: "1",
      })
    ).rejects.toThrow();
  });
});
