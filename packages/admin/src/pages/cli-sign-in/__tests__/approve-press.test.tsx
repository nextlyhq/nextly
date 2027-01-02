/**
 * Approve on both command line sign-in pages takes a press only from a person
 * with the page in front of them, and Deny answers at once. Which presses
 * those are is `usePersonsPress`'s, with tests of its own; these hold the
 * pages to asking it, from when the sign-in is on screen.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { JSX } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  comeToPage,
  leavePage,
  moveMouse,
  press,
  wait,
} from "@admin/__tests__/helpers/person-at-page";
import { IN_FRONT_MS } from "@admin/hooks/usePersonsPress";
import type { CliSignInDetails } from "@admin/services/cliSignInApi";

const calls: string[] = [];

const asking: CliSignInDetails = {
  flow: "phone",
  machine: "work-laptop",
  system: "Darwin 25.6.0",
  place: "Lahore, PK",
  userCode: "BCDF-GHJK",
  startedAt: "2026-11-30T10:00:00.000Z",
  expiresAt: "2026-11-30T10:10:00.000Z",
};

vi.mock("@admin/services/cliSignInApi", () => {
  const answers = (what: string) => (): Promise<void> => {
    calls.push(what);
    return Promise.resolve();
  };
  return {
    describeBrowserSignIn: () => Promise.resolve(asking),
    findPhoneSignIn: () => Promise.resolve(asking),
    approveBrowserSignIn: answers("approve"),
    approvePhoneSignIn: answers("approve"),
    denyBrowserSignIn: answers("deny"),
    denyPhoneSignIn: answers("deny"),
  };
});

import CliSignInPage from "../index";
import CliSignInCodePage from "../code";

/** Let what the service answered reach the page. */
const settle = () => act(async () => {});

/** Open `page` and stay on it, then bring its sign-in on screen. */
async function openLongBefore(
  page: JSX.Element,
  toSignIn?: () => void
): Promise<void> {
  render(page);
  await settle();
  if (toSignIn === undefined) return;
  wait(60_000);
  toSignIn();
  await settle();
}

const button = (name: string) => screen.getByRole("button", { name });

beforeEach(comeToPage);

afterEach(() => {
  leavePage();
  calls.length = 0;
});

describe.each([
  [
    "the browser sign-in page",
    () => openLongBefore(<CliSignInPage searchParams={{ request: "ncr_1" }} />),
  ],
  [
    "the phone sign-in page",
    () =>
      openLongBefore(
        <CliSignInCodePage searchParams={{ code: "BCDF-GHJK" }} />,
        () => fireEvent.click(button("Continue"))
      ),
  ],
])("on %s", (_page, open) => {
  it("Approve sends nothing as the sign-in appears, says so, and approves a moment later", async () => {
    await open();
    moveMouse();
    press(button("Approve"));
    await settle();
    expect(calls).toEqual([]);
    expect(
      screen.getByText(/^Nothing was sent: .* press “Approve” again\.$/)
    ).toBeInTheDocument();

    wait(IN_FRONT_MS);
    moveMouse();
    press(button("Approve"));
    await settle();
    expect(calls).toEqual(["approve"]);
    expect(screen.getByText("Command line signed in")).toBeInTheDocument();
  });

  it("Deny answers at once", async () => {
    await open();
    press(button("Deny"));
    await settle();
    expect(calls).toEqual(["deny"]);
  });
});
