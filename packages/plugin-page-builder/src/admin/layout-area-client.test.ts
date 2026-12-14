/**
 * What "Create a header" on the canvas's band says when its write answers
 * without what it made.
 *
 * The band shows a refused create's own message to the author, so that
 * message is shown text: it names the header or footer, in plain words, and
 * never the route behind it. The write goes through the SDK's
 * `writePluginRoute`, stood in for here.
 *
 * @module admin/layout-area-client.test
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const writePluginRoute = vi.hoisted(() => vi.fn());
vi.mock("@nextlyhq/plugin-sdk/admin", () => ({ writePluginRoute }));

import { createInDefaultArea } from "./layout-area-client";

beforeEach(() => {
  writePluginRoute.mockReset();
});

describe("creating a header or footer in the site default", () => {
  it("answers what it wrote and the route's sentence", async () => {
    const item = { id: "c/1" };
    writePluginRoute.mockResolvedValue({ message: "Header added.", item });

    expect(await createInDefaultArea("header")).toEqual({
      message: "Header added.",
      item,
    });
  });

  it.each(["header", "footer"] as const)(
    "names the %s, in plain words, when the answer holds nothing it wrote",
    async area => {
      writePluginRoute.mockResolvedValue({ message: "Done." });

      await expect(createInDefaultArea(area)).rejects.toThrow(
        `The ${area} could not be created. Try again.`
      );
    }
  );
});
