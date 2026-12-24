/**
 * The notice a schema change raises: one toast however many responses carry the change, saying the
 * editor can keep working, which lets clicks through to the panel under it.
 */
import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const info = vi.hoisted(() => vi.fn());
vi.mock("@nextlyhq/ui", () => ({ toast: { info } }));

import {
  announceSchemaRefresh,
  SCHEMA_REFRESH_MESSAGE,
} from "../schema-refresh-notice";

describe("announceSchemaRefresh", () => {
  beforeEach(() => info.mockClear());

  it("shows one toast for a burst of changes, each under the same id", () => {
    const client = new QueryClient();
    announceSchemaRefresh(client);
    announceSchemaRefresh(client);
    announceSchemaRefresh(client);
    const ids = info.mock.calls.map(
      ([, options]) => (options as { id?: unknown }).id
    );
    expect(ids).toEqual(["schema-updated", "schema-updated", "schema-updated"]);
  });

  it("says the editor can keep working, and lets clicks through", () => {
    announceSchemaRefresh(new QueryClient());
    const [message, options] = info.mock.calls[0] as [
      string,
      { style?: { pointerEvents?: unknown } },
    ];
    expect(message).toBe(SCHEMA_REFRESH_MESSAGE);
    expect(message).toContain("you can keep working");
    expect(options.style?.pointerEvents).toBe("none");
  });

  it("asks the content caches again", () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    announceSchemaRefresh(client);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["entries"] });
  });
});
