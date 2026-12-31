/**
 * Which versions are the author's own writes, as the lock asks before telling them of someone
 * else's change: a save on its way, the version their save stored, or a change they made outside
 * the form. Anything else is someone else's.
 */
import { describe, expect, it } from "vitest";

import { isOwnWrite } from "../entry-reset";

describe("isOwnWrite", () => {
  it("takes any version for the author's own while their save is on its way", () => {
    expect(isOwnWrite("7", { inFlight: true })).toBe(true);
  });

  it("takes the version the author's last save stored, and a change they made, as their own", () => {
    const ownSave = {
      inFlight: false,
      storedVersion: "5",
      ownChange: { id: "e1", over: "5", made: "6" },
    };
    expect(isOwnWrite("5", ownSave)).toBe(true);
    expect(isOwnWrite("6", ownSave)).toBe(true);
  });

  it("takes any other version for someone else's", () => {
    expect(isOwnWrite("8", { inFlight: false, storedVersion: "5" })).toBe(
      false
    );
  });
});
