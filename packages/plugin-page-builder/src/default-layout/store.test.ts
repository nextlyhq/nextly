/**
 * The settings store: its one write sends the version it was read at, and the
 * defaults' fingerprint changes exactly when what a part's default names does.
 */
import { describe, expect, it } from "vitest";

import {
  defaultsFingerprint,
  readLayoutSettings,
  writeLayoutSettings,
  type DefaultLayoutDirectApi,
} from "./store";

const SLUGS = { settings: "page-builder-settings" };

/** A Direct API that answers every `find` with `rows` and records the asks. */
function recording(rows: { id: string }[]) {
  const asked: Record<string, unknown>[] = [];
  const nextly = {
    find: async (args: Record<string, unknown>) => {
      asked.push(args);
      return { items: rows, meta: { hasNext: false } };
    },
  } as unknown as Pick<DefaultLayoutDirectApi, "find">;
  return { nextly, asked };
}

describe("writing the settings from a read of them", () => {
  // A write decided on a read sends that read's version, so a default chosen
  // by someone else in between refuses it instead of being overwritten.
  function settingsApi(stored: Record<string, unknown> | null) {
    const written: Record<string, unknown>[] = [];
    const nextly = {
      findSingle: async () => stored,
      updateSingle: async ({ data }: { data: Record<string, unknown> }) => {
        written.push(data);
        return { item: data };
      },
    } as unknown as Pick<DefaultLayoutDirectApi, "findSingle" | "updateSingle">;
    return { nextly, written };
  }

  it("sends the version the settings were read at", async () => {
    const { nextly, written } = settingsApi({ defaultHeader: "a", _rev: "4" });
    const read = await readLayoutSettings(nextly, SLUGS);
    expect(read.rev).toBe("4");

    await writeLayoutSettings(nextly, SLUGS, read, { defaultHeader: "b" });

    expect(written).toEqual([{ defaultHeader: "b", _rev: "4" }]);
  });

  it("sets settings never stored whatever is there, since there is nothing to be out of date with", async () => {
    const { nextly, written } = settingsApi(null);
    const read = await readLayoutSettings(nextly, SLUGS);
    expect(read.rev).toBeUndefined();

    await writeLayoutSettings(nextly, SLUGS, read, { defaultHeader: "b" });

    expect(written).toEqual([{ defaultHeader: "b", _overwrite: true }]);
  });

  // A write decided on no read of the settings, such as choosing a default,
  // sets its values over whatever they hold, version or not.
  it("sets the values whatever the settings hold when the write says so", async () => {
    const { nextly, written } = settingsApi({ defaultHeader: "a", _rev: "4" });

    await writeLayoutSettings(nextly, SLUGS, "overwrite", {
      defaultHeader: "b",
    });

    expect(written).toEqual([{ defaultHeader: "b", _overwrite: true }]);
  });
});

describe("defaultsFingerprint", () => {
  const settings = (parts: Record<string, unknown>) => ({
    parts,
    rev: undefined,
  });

  it("changes when the site's default header or footer changes", () => {
    const before = defaultsFingerprint(
      settings({ defaultHeader: "site-header", defaultFooter: "site-footer" })
    );
    expect(
      defaultsFingerprint(
        settings({
          defaultHeader: "promo-header",
          defaultFooter: "site-footer",
        })
      )
    ).not.toBe(before);
    expect(
      defaultsFingerprint(
        settings({ defaultHeader: "site-header", defaultFooter: "new-footer" })
      )
    ).not.toBe(before);
    expect(
      defaultsFingerprint(
        settings({ noDefaultHeader: true, defaultFooter: "site-footer" })
      )
    ).not.toBe(before);
  });

  it("stays the same while nothing the defaults name changes", () => {
    const parts = {
      defaultHeader: "site-header",
      defaultFooter: "site-footer",
    };
    expect(defaultsFingerprint(settings(parts))).toBe(
      defaultsFingerprint(settings({ ...parts }))
    );
  });

  it("reads each part as the rule does, so settings that draw the same give the same string", () => {
    // A blank id names nothing, and an id behind a None draws nothing: the
    // rule reads both as the bare choice, so no cached report goes stale
    // over a difference no page shows.
    expect(defaultsFingerprint(settings({ defaultHeader: "  " }))).toBe(
      defaultsFingerprint(settings({}))
    );
    expect(
      defaultsFingerprint(
        settings({ noDefaultFooter: true, defaultFooter: "old-footer" })
      )
    ).toBe(defaultsFingerprint(settings({ noDefaultFooter: true })));
  });

  it("tells None apart from a part that names nothing yet", () => {
    expect(defaultsFingerprint(settings({ noDefaultHeader: true }))).not.toBe(
      defaultsFingerprint(settings({}))
    );
  });
});
