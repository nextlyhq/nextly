/**
 * A listener that ends the run on Ctrl+C only when nothing else handles it:
 * with only such listeners it may end the run, and with any other listener
 * (a schema lock letting go, a stopped command's wait) it must not.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { endsRunWhenAlone, nothingElseHandlesInterrupt } from "../interrupt";

const added: (() => void)[] = [];
function listen(listener: () => void): void {
  added.push(listener);
  process.on("SIGINT", listener);
}

// The test runner's own listeners, taken off for each test and put back, so
// each test sees only the listeners it adds.
let runners: NodeJS.SignalsListener[] = [];
beforeEach(() => {
  runners = process.listeners("SIGINT");
  for (const listener of runners) process.off("SIGINT", listener);
});
afterEach(() => {
  for (const listener of added.splice(0)) process.off("SIGINT", listener);
  for (const listener of runners) process.on("SIGINT", listener);
});

describe("who ends a run on Ctrl+C", () => {
  it("a marked listener, when every listener is marked", () => {
    listen(endsRunWhenAlone(() => {}));
    listen(endsRunWhenAlone(() => {}));
    expect(nothingElseHandlesInterrupt()).toBe(true);
  });

  it("not a marked listener while another listener handles it", () => {
    listen(endsRunWhenAlone(() => {}));
    listen(() => {});
    expect(nothingElseHandlesInterrupt()).toBe(false);
  });

  it("marks the listener itself, so an unmarked copy is not taken for it", () => {
    const marked = endsRunWhenAlone(() => {});
    listen(marked);
    listen(() => marked());
    expect(nothingElseHandlesInterrupt()).toBe(false);
  });
});
