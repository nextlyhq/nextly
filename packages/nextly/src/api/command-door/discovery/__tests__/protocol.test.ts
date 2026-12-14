/**
 * The command door's protocol versions: a site serves its current version
 * and the one before it, and refuses any other, naming the versions it
 * serves and which side to upgrade.
 *
 * Release one's current version is 1, which has no version before it; the
 * window is shown here on a site whose current version is 3, so the
 * previous one (2) is served and the one before that (1) is not.
 */
import { describe, expect, it } from "vitest";

import {
  CURRENT_PROTOCOL_VERSION,
  protocolVersionRefusal,
  servedProtocolVersions,
} from "../protocol";

describe("the protocol versions a site serves", () => {
  it("are the current one and the one before it, newest first", () => {
    expect(servedProtocolVersions(3)).toEqual([3, 2]);
    expect(servedProtocolVersions(1)).toEqual([1]);
    expect(servedProtocolVersions()).toEqual([CURRENT_PROTOCOL_VERSION]);
  });

  it("takes the current and the previous version", () => {
    const served = servedProtocolVersions(3);
    expect(protocolVersionRefusal("3", served)).toBeNull();
    expect(protocolVersionRefusal("2", served)).toBeNull();
  });

  it("refuses an older version, asking for the command line to be upgraded", () => {
    const refusal = protocolVersionRefusal("1", servedProtocolVersions(3));
    expect(refusal?.code).toBe("PROTOCOL_VERSION_UNSUPPORTED");
    expect(refusal?.statusCode).toBe(400);
    expect(refusal?.publicMessage).toBe(
      "This site serves command protocol 3 and 2, and the request speaks 1, which is older. Upgrade the command line (nextly) and try again."
    );
    expect(refusal?.publicData).toEqual({ served: [3, 2], asked: 1 });
  });

  it("refuses a newer version, asking for the site to be upgraded", () => {
    const refusal = protocolVersionRefusal("4", servedProtocolVersions(3));
    expect(refusal?.publicMessage).toBe(
      "This site serves command protocol 3 and 2, and the request speaks 4, which is newer. Upgrade Nextly on the site, or use a command line of the site's Nextly version."
    );
    expect(refusal?.publicData).toEqual({ served: [3, 2], asked: 4 });
  });

  it("refuses a call naming no version, or one that is not a whole number", () => {
    for (const header of [null, "", "two", "2.0", "-1"]) {
      const refusal = protocolVersionRefusal(header, servedProtocolVersions(3));
      expect(refusal?.publicData, String(header)).toEqual({
        served: [3, 2],
        asked: null,
      });
    }
  });
});
