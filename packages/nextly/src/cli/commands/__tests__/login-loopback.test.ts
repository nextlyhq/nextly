/**
 * The listener a browser sign-in returns to binds this machine's loopback
 * address alone and takes only the answer carrying its own state.
 */
import { networkInterfaces } from "node:os";

import { afterEach, describe, expect, it } from "vitest";

import { listenForRedirect, type LoopbackListener } from "../login-loopback";

const state = "state-of-this-sign-in-0123";
let listener: LoopbackListener | undefined;

afterEach(async () => {
  await listener?.close();
  listener = undefined;
});

/** An address of this machine that is not loopback, if it has one. */
function networkAddress(): string | undefined {
  return Object.values(networkInterfaces())
    .flat()
    .find(entry => entry && entry.family === "IPv4" && !entry.internal)
    ?.address;
}

describe("the sign-in's loopback listener", () => {
  it("is reached at 127.0.0.1, on a port the system picked", async () => {
    listener = await listenForRedirect({ state, timeoutMs: 60_000 });
    expect(listener.redirectUri).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/callback$/
    );
  });

  it("cannot be reached from this machine's network address", async () => {
    const address = networkAddress();
    if (!address) return;
    listener = await listenForRedirect({ state, timeoutMs: 60_000 });
    const port = new URL(listener.redirectUri).port;
    await expect(
      fetch(`http://${address}:${port}/callback?state=${state}&code=x`)
    ).rejects.toThrow();
  });

  it("takes the code brought back with its own state", async () => {
    listener = await listenForRedirect({ state, timeoutMs: 60_000 });
    const response = await fetch(
      `${listener.redirectUri}?code=the-code&state=${state}`
    );
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("the-code");
    expect(await listener.answer).toEqual({ kind: "code", code: "the-code" });
  });

  it("ignores an answer with another state, and still takes the real one", async () => {
    listener = await listenForRedirect({ state, timeoutMs: 60_000 });
    const forged = await fetch(
      `${listener.redirectUri}?code=planted&state=guessed-state`
    );
    expect(forged.status).toBe(404);
    await fetch(`${listener.redirectUri}?code=real&state=${state}`);
    expect(await listener.answer).toEqual({ kind: "code", code: "real" });
  });

  it("brings back the person's denial", async () => {
    listener = await listenForRedirect({ state, timeoutMs: 60_000 });
    await fetch(`${listener.redirectUri}?error=access_denied&state=${state}`);
    expect(await listener.answer).toEqual({ kind: "denied" });
  });

  it("gives up when the person does not answer in time", async () => {
    listener = await listenForRedirect({ state, timeoutMs: 20 });
    expect(await listener.answer).toEqual({ kind: "timed-out" });
  });
});
