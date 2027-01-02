/**
 * The two command line sign-in pages: each shows that a command line on
 * another device is asking, with its machine, system, approximate place and
 * time, and the phone page the code to compare, once the person continues
 * with the code it opened on; Approve and Deny send the person's choice, and
 * the browser page then sends the browser on to the command line. The service
 * is a stand-in recording what each page asked.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CliSignInDetails } from "@admin/services/cliSignInApi";

const calls: string[] = [];
/** What an approval answers; by default at once. */
let approval: () => Promise<void>;
/** What a lookup of a request or code answers; by default the same sign-in. */
let details: (key: string) => Promise<CliSignInDetails>;

vi.mock("@admin/services/cliSignInApi", () => ({
  describeBrowserSignIn: (id: string) => {
    calls.push(`describe ${id}`);
    return details(id);
  },
  approveBrowserSignIn: async (id: string) => {
    calls.push(`approve ${id}`);
    await approval();
    return "http://127.0.0.1:49152/callback?code=c&state=s";
  },
  denyBrowserSignIn: (id: string) => {
    calls.push(`deny ${id}`);
    return Promise.resolve(
      "http://127.0.0.1:49152/callback?error=access_denied&state=s"
    );
  },
  findPhoneSignIn: (code: string) => {
    calls.push(`find ${code}`);
    return details(code);
  },
  approvePhoneSignIn: async (code: string) => {
    calls.push(`approve-code ${code}`);
    await approval();
  },
  denyPhoneSignIn: (code: string) => {
    calls.push(`deny-code ${code}`);
    return Promise.resolve();
  },
}));

// These cases are about what a taken press does. Which presses are taken is
// `approve-press.test.tsx`'s.
vi.mock("@admin/hooks/usePersonsPress", () => ({
  usePersonsPress: (_name: string, onPress: () => void) => ({
    buttonRef: { current: null },
    onClick: () => onPress(),
    note: null,
  }),
}));

import CliSignInPage from "../index";
import CliSignInCodePage from "../code";

const asking: CliSignInDetails = {
  flow: "browser",
  machine: "work-laptop",
  system: "Darwin 25.6.0",
  place: "Lahore, PK",
  userCode: null,
  startedAt: "2026-11-30T10:00:00.000Z",
  expiresAt: "2026-11-30T10:10:00.000Z",
};

/** Continue with the code the phone page holds. */
const continueWithCode = (): void => {
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
};

let assigned: string[];

beforeEach(() => {
  details = () => Promise.resolve(asking);
  approval = () => Promise.resolve();
  assigned = [];
  vi.spyOn(window, "location", "get").mockReturnValue({
    ...window.location,
    assign: (address: string) => {
      assigned.push(address);
    },
  } as Location);
});

afterEach(() => {
  cleanup();
  calls.length = 0;
  vi.restoreAllMocks();
});

describe("the browser sign-in page", () => {
  it("shows that a command line on another device is asking, with its machine, system, place and time", async () => {
    render(<CliSignInPage searchParams={{ request: "ncr_1" }} />);
    expect(
      await screen.findByText(/a command line on another device is asking/i)
    ).toBeTruthy();
    expect(screen.getByText("work-laptop")).toBeTruthy();
    expect(screen.getByText("Darwin 25.6.0")).toBeTruthy();
    expect(screen.getByText("Lahore, PK")).toBeTruthy();
    expect(screen.getByText("Asked")).toBeTruthy();
    expect(
      screen.getByText(
        new Date(asking.startedAt).toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        })
      )
    ).toBeTruthy();
    expect(calls).toEqual(["describe ncr_1"]);
  });

  it("says the place is unknown when the site cannot tell", async () => {
    details = () => Promise.resolve({ ...asking, place: null });
    render(<CliSignInPage searchParams={{ request: "ncr_1" }} />);
    expect(await screen.findByText("Place unknown")).toBeTruthy();
  });

  it("approves, then sends the browser on to the command line", async () => {
    render(<CliSignInPage searchParams={{ request: "ncr_1" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await screen.findByText("Command line signed in");
    expect(calls).toContain("approve ncr_1");
    expect(assigned).toEqual([
      "http://127.0.0.1:49152/callback?code=c&state=s",
    ]);
  });

  it("denies, and sends the denial on to the command line", async () => {
    render(<CliSignInPage searchParams={{ request: "ncr_1" }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Deny" }));
    await screen.findByText("Sign-in denied");
    expect(calls).toContain("deny ncr_1");
    expect(assigned[0]).toContain("error=access_denied");
  });

  it("shows the site's words for a sign-in that ended, and offers no choice", async () => {
    details = () =>
      Promise.reject(new Error("This sign-in has ended or does not exist."));
    render(<CliSignInPage searchParams={{ request: "ncr_1" }} />);
    expect(
      await screen.findByText("This sign-in cannot continue")
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("asks nothing without a request in its address", async () => {
    render(<CliSignInPage searchParams={{}} />);
    expect(
      await screen.findByText("This sign-in cannot continue")
    ).toBeTruthy();
    expect(calls).toEqual([]);
  });
});

describe("the phone sign-in page", () => {
  beforeEach(() => {
    details = () =>
      Promise.resolve({ ...asking, flow: "phone", userCode: "BCDF-GHJK" });
  });

  it("opens on its link's code, and looks nothing up until the person continues", async () => {
    render(<CliSignInCodePage searchParams={{ code: "BCDF-GHJK" }} />);
    expect(screen.getByLabelText("Code")).toHaveValue("BCDF-GHJK");
    expect(
      screen.getByText(/check that this is the code your terminal shows/i)
    ).toBeTruthy();
    // Long enough for a lookup made as the page opened to be seen.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls).toEqual([]);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("finds the sign-in by the code in its link and shows the code to compare", async () => {
    render(<CliSignInCodePage searchParams={{ code: "BCDF-GHJK" }} />);
    continueWithCode();
    expect(await screen.findByText("BCDF-GHJK")).toBeTruthy();
    expect(
      screen.getByText(/check that it matches the code in your terminal/i)
    ).toBeTruthy();
    expect(
      screen.getByText(/a command line on another device is asking/i)
    ).toBeTruthy();
    expect(screen.getByText("work-laptop")).toBeTruthy();
    expect(calls).toEqual(["find BCDF-GHJK"]);
  });

  it("asks for the code when its link carried none, then approves with it", async () => {
    render(<CliSignInCodePage searchParams={{}} />);
    fireEvent.change(screen.getByLabelText("Code"), {
      target: { value: "bcdf-ghjk" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await screen.findByText("Command line signed in");
    expect(calls).toEqual(["find bcdf-ghjk", "approve-code bcdf-ghjk"]);
  });

  it("says when no sign-in waits for the code, and lets the person try again", async () => {
    details = () =>
      Promise.reject(new Error("No sign-in is waiting for that code."));
    render(<CliSignInCodePage searchParams={{ code: "BCDF-GHJX" }} />);
    continueWithCode();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByLabelText("Code")).toBeTruthy();
  });

  it("denies with the code", async () => {
    render(<CliSignInCodePage searchParams={{ code: "BCDF-GHJK" }} />);
    continueWithCode();
    fireEvent.click(await screen.findByRole("button", { name: "Deny" }));
    expect(await screen.findByText("Sign-in denied")).toBeTruthy();
    expect(calls).toContain("deny-code BCDF-GHJK");
  });
});

/** A sign-in on the machine named `machine`, to tell two apart on the page. */
const on = (machine: string): CliSignInDetails => ({ ...asking, machine });

/** A lookup that answers only when `settle` is called. */
function later(): {
  promise: Promise<CliSignInDetails>;
  settle: (answer: CliSignInDetails) => void;
} {
  let settle: (answer: CliSignInDetails) => void = () => {};
  const promise = new Promise<CliSignInDetails>(resolve => {
    settle = resolve;
  });
  return { promise, settle };
}

describe("a decision is about the sign-in the page shows", () => {
  it("shows no request's card, and so takes no decision, while the page looks up another", async () => {
    const second = later();
    details = id =>
      id === "ncr_1" ? Promise.resolve(on("first-laptop")) : second.promise;
    const { rerender } = render(
      <CliSignInPage searchParams={{ request: "ncr_1" }} />
    );
    expect(await screen.findByText("first-laptop")).toBeTruthy();
    rerender(<CliSignInPage searchParams={{ request: "ncr_2" }} />);
    expect(screen.queryByText("first-laptop")).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    second.settle(on("second-laptop"));
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    await screen.findByText(/command line signed in/i);
    expect(calls).toContain("approve ncr_2");
    expect(calls).not.toContain("approve ncr_1");
  });

  it("approves the code whose sign-in it shows, after the link's code changes", async () => {
    details = code =>
      Promise.resolve(
        on(code === "BCDF-GHJK" ? "first-laptop" : "second-laptop")
      );
    const { rerender } = render(
      <CliSignInCodePage searchParams={{ code: "BCDF-GHJK" }} />
    );
    continueWithCode();
    expect(await screen.findByText("first-laptop")).toBeTruthy();
    rerender(<CliSignInCodePage searchParams={{ code: "LMNP-QRST" }} />);
    expect(screen.queryByText("first-laptop")).toBeNull();
    expect(screen.getByLabelText("Code")).toHaveValue("LMNP-QRST");
    continueWithCode();
    expect(await screen.findByText("second-laptop")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await screen.findByText(/command line signed in/i);
    expect(calls).toContain("approve-code LMNP-QRST");
    expect(calls).not.toContain("approve-code BCDF-GHJK");
  });

  it("keeps the sign-in a later lookup found when an earlier one answers late", async () => {
    const first = later();
    details = code =>
      code === "BCDF-GHJK"
        ? first.promise
        : Promise.resolve(on("second-laptop"));
    const { rerender } = render(
      <CliSignInCodePage searchParams={{ code: "BCDF-GHJK" }} />
    );
    continueWithCode();
    rerender(<CliSignInCodePage searchParams={{ code: "LMNP-QRST" }} />);
    expect(screen.queryByText("first-laptop")).toBeNull();
    expect(screen.getByLabelText("Code")).toHaveValue("LMNP-QRST");
    continueWithCode();
    expect(await screen.findByText("second-laptop")).toBeTruthy();
    first.settle(on("first-laptop"));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(screen.queryByText("first-laptop")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await screen.findByText(/command line signed in/i);
    expect(calls).toContain("approve-code LMNP-QRST");
  });
});

describe("an approval that answers after the page has moved on", () => {
  it("never shows the code page's earlier sign-in as approved over the one it now shows", async () => {
    const answer = later();
    approval = () => answer.promise.then(() => undefined);
    details = code =>
      Promise.resolve(
        on(code === "BCDF-GHJK" ? "first-laptop" : "second-laptop")
      );
    const { rerender } = render(
      <CliSignInCodePage searchParams={{ code: "BCDF-GHJK" }} />
    );
    continueWithCode();
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    rerender(<CliSignInCodePage searchParams={{ code: "LMNP-QRST" }} />);
    expect(screen.queryByText("first-laptop")).toBeNull();
    expect(screen.getByLabelText("Code")).toHaveValue("LMNP-QRST");
    continueWithCode();
    expect(await screen.findByText("second-laptop")).toBeTruthy();
    answer.settle(on("first-laptop"));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(screen.queryByText(/command line signed in/i)).toBeNull();
    expect(screen.getByText("second-laptop")).toBeTruthy();
  });

  it("never takes the browser page's newer request off the screen", async () => {
    const answer = later();
    approval = () => answer.promise.then(() => undefined);
    details = id =>
      Promise.resolve(on(id === "ncr_1" ? "first-laptop" : "second-laptop"));
    const { rerender } = render(
      <CliSignInPage searchParams={{ request: "ncr_1" }} />
    );
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    rerender(<CliSignInPage searchParams={{ request: "ncr_2" }} />);
    expect(await screen.findByText("second-laptop")).toBeTruthy();
    answer.settle(on("first-laptop"));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(screen.getByText("second-laptop")).toBeTruthy();
  });
});
