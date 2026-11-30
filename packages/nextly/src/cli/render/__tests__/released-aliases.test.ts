/**
 * The release check of old command names: every old name core declares is recorded in
 * `released-aliases.json`, and one recorded there keeps working until the release its record
 * names. Removing an old name, or bringing its removal forward, before that release fails here,
 * so a script that still types the old name is never broken earlier than it was promised.
 *
 * The first case reads the real record, core's real list and this package's version; the rest
 * show the check on fixtures, since core declares no old name yet.
 */
import { describe, expect, it } from "vitest";

import { CORE_OPERATIONS } from "../../../operations/core";
import { getCoreVersion } from "../../../plugins/core-version";
import released from "../released-aliases.json";
import { releasedAliasProblems, type ReleasedAliases } from "../aliases";

/** An operation declaring one old name, kept until `removableFrom`. */
const renamed = (removableFrom = "0.1.0") => ({
  id: "migrations.create",
  aliases: [
    {
      command: ["migrate:create"],
      addedIn: "0.0.2-alpha.90",
      removableFrom,
    },
  ],
});

const RECORDED: ReleasedAliases = {
  "migrate:create": { operation: "migrations.create", removableFrom: "0.1.0" },
};

describe("the record of released old names", () => {
  it("holds every old name core declares, and every one it holds is still kept", () => {
    expect(
      releasedAliasProblems({
        released,
        operations: CORE_OPERATIONS,
        version: getCoreVersion(),
      })
    ).toEqual([]);
  });
});

describe("releasedAliasProblems", () => {
  it("passes an old name that is declared and recorded", () => {
    expect(
      releasedAliasProblems({
        released: RECORDED,
        operations: [renamed()],
        version: "0.0.2-alpha.95",
      })
    ).toEqual([]);
  });

  it("refuses an old name declared but not recorded", () => {
    expect(
      releasedAliasProblems({
        released: {},
        operations: [renamed()],
        version: "0.0.2-alpha.95",
      })
    ).toEqual([
      'The old name "nextly migrate:create" of "migrations.create" is not in released-aliases.json. Record it there, so a later release cannot drop it early.',
    ]);
  });

  it("refuses removing a recorded old name before its release", () => {
    expect(
      releasedAliasProblems({
        released: RECORDED,
        operations: [{ id: "migrations.create", aliases: [] }],
        version: "0.0.2-alpha.95",
      })
    ).toEqual([
      'The old name "nextly migrate:create" of "migrations.create" was removed in 0.0.2-alpha.95, but it was promised until 0.1.0.',
    ]);
  });

  it("refuses bringing a recorded old name's removal forward", () => {
    expect(
      releasedAliasProblems({
        released: RECORDED,
        operations: [renamed("0.0.2-beta.0")],
        version: "0.0.2-alpha.95",
      })
    ).toEqual([
      'The old name "nextly migrate:create" of "migrations.create" may now be removed from 0.0.2-beta.0, but it was promised until 0.1.0.',
    ]);
  });

  it("refuses moving a recorded old name to another operation", () => {
    expect(
      releasedAliasProblems({
        released: RECORDED,
        operations: [
          { id: "migrations.create", aliases: [] },
          { ...renamed(), id: "migrations.new" },
        ],
        version: "0.0.2-alpha.95",
      })
    ).toEqual([
      'The old name "nextly migrate:create" is recorded for "migrations.create", but "migrations.new" now declares it.',
    ]);
  });

  it.each(["0.1.0", "0.1.4"])(
    "lets a recorded old name go from its release on: %s",
    version => {
      expect(
        releasedAliasProblems({
          released: RECORDED,
          operations: [{ id: "migrations.create", aliases: [] }],
          version,
        })
      ).toEqual([]);
    }
  );
});
