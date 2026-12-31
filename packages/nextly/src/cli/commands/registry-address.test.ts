/**
 * A registry's address in a message never holds the name and password its
 * settings may give it, and one that can't be asked says why without them.
 */
import { describe, expect, it } from "vitest";

import { registryAddressFault, shownRegistry } from "./registry-address";

// Made up for the test: nothing real is ever written here.
const WORD = "fixture-word";

describe("a registry's address, as a message shows it", () => {
  it.each([
    [`https://sam:${WORD}@npm.acme.example/a/`, "https://npm.acme.example/a/"],
    [`https://${WORD}@npm.acme.example/`, "https://npm.acme.example/"],
    [`HTTP://sam:${WORD}@npm.acme.example/`, "http://npm.acme.example/"],
    // Not readable as an address: a `/` in the password, and no scheme.
    [`https://sam:a/${WORD}@npm.acme.example/`, "https://npm.acme.example/"],
    [`sam:${WORD}@npm.acme.example/`, "npm.acme.example/"],
  ])("leaves out the name and password (%#)", (address, shown) => {
    expect(shownRegistry(address)).toBe(shown);
    const why = registryAddressFault(address);
    expect(why).toBeDefined();
    expect(why).not.toContain(WORD);
  });

  it.each([
    "https://registry.npmjs.org/",
    "http://localhost:4873/",
    "https://npm.acme.example/@team/",
  ])("shows %s as it is, and has nothing against asking it", address => {
    expect(shownRegistry(address)).toBe(address);
    expect(registryAddressFault(address)).toBeUndefined();
  });
});
