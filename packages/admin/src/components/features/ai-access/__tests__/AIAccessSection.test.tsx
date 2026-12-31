/**
 * Settings › AI › Access, "What agents may do": who may change the level and
 * who reads it; a choice saved at once, and only a choice (the arrow keys
 * move between the levels and save nothing); Full asked about first, by a
 * dialog no double click or held key can confirm; what a refused change says,
 * another person's change among them; and no level shown until the server has
 * answered one, when it can't be read, or while AI is turned off.
 */
import {
  act,
  createTestQueryClient,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@admin/__tests__/utils";
import userEvent from "@testing-library/user-event";
import type { AIAccessLevel } from "nextly/ai-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { read, change, toastSuccess, reader } = vi.hoisted(() => ({
  read: vi.fn(),
  change: vi.fn(),
  toastSuccess: vi.fn(),
  reader: { granted: [] as string[], isLoading: false },
}));

vi.mock("@admin/services/aiAccessApi", () => ({
  getAIAccess: read,
  changeAIAccess: change,
}));
vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: (slug: string) => reader.granted.includes(slug),
    isLoading: reader.isLoading,
  }),
}));
// The list under it is its own subject (`ConnectedSection.test.tsx`).
vi.mock("@admin/components/features/connected/ConnectedSection", () => ({
  ConnectedSection: () => null,
}));
vi.mock("@admin/components/ui/toaster", () => ({
  toast: { success: toastSuccess, error: vi.fn() },
}));

// The setting under the level has a file of its own; here it says only that it
// is drawn.
vi.mock("../WhoMayConnect", () => ({
  WhoMayConnect: () => <p>who may connect</p>,
}));

import { AI_ACCESS_LEVEL_LINES } from "../ai-access-words";
import * as AI_ACCESS_WORDS from "../ai-access-words";
import { AIAccessSection } from "../AIAccessSection";
import { CONFIRM_ANSWERS_AFTER_MS } from "../useAnswersAfterAMoment";

const at = (level: AIAccessLevel) => ({ level, turnedOff: false });

/** A refusal as the admin's fetcher throws it. */
const refusal = (status: number, message: string) =>
  Object.assign(new Error(message), { status });

const radio = (name: string) => screen.getByRole("radio", { name });
const chosen = () =>
  screen
    .getAllByRole("radio")
    .filter(each => each.getAttribute("aria-checked") === "true")
    .map(each => document.getElementById(each.getAttribute("aria-labelledby")!))
    .map(name => name?.textContent);

/** The section as someone who manages AI access sees it, at `level`. */
async function manageAt(level: AIAccessLevel): Promise<void> {
  read.mockResolvedValue(at(level));
  render(<AIAccessSection />);
  await screen.findByRole("radiogroup", { name: AI_ACCESS_WORDS.label });
}

beforeEach(() => {
  vi.clearAllMocks();
  read.mockReset();
  change.mockReset();
  reader.granted = ["manage-ai-access"];
  reader.isLoading = false;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("for someone who may not change it", () => {
  it("shows the level, what it lets agents do and who may change it, and no control", async () => {
    // Every grant but the one that changes it.
    reader.granted = ["read-settings", "update-settings"];
    read.mockResolvedValue({ ...at("drafts"), aiAppsCanConnect: true });
    render(<AIAccessSection />);

    expect(await screen.findByText("Drafts")).toBeTruthy();
    expect(screen.getByText(AI_ACCESS_LEVEL_LINES.drafts)).toBeTruthy();
    expect(screen.getByText(AI_ACCESS_WORDS.readOnly)).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Full")).toBeNull();
    // Nor who may connect AI apps, though the answer said that they can.
    expect(screen.queryByText("who may connect")).toBeNull();
  });
});

describe("for someone who manages AI access", () => {
  it("has who may connect AI apps under the level where they can connect, also once the level is changed", async () => {
    const view = { ...at("drafts"), aiAppsCanConnect: true };
    read.mockResolvedValue(view);
    render(<AIAccessSection />);
    expect(await screen.findByText("who may connect")).toBeTruthy();
    change.mockResolvedValue({ ...view, level: "read-only" });
    fireEvent.click(radio("Read only"));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledOnce());
    expect(screen.getByText("who may connect")).toBeTruthy();
  });

  it.each([
    ["says they can't", { aiAppsCanConnect: false }],
    ["doesn't say", {}],
  ])(
    "has only the level where AI apps can't connect: the server %s",
    async (_, said) => {
      read.mockResolvedValue({ ...at("drafts"), ...said });
      render(<AIAccessSection />);
      await screen.findByRole("radiogroup", { name: AI_ACCESS_WORDS.label });
      expect(screen.queryByText("who may connect")).toBeNull();
    }
  );

  it("lists the four levels, each described by its line, the stored one chosen", async () => {
    await manageAt("read-only");
    const names = ["Off", "Read only", "Drafts", "Full"];
    expect(screen.getAllByRole("radio")).toHaveLength(names.length);
    const lines = names.map(name => {
      const id = radio(name).getAttribute("aria-describedby") ?? "";
      return document.getElementById(id)?.textContent;
    });
    expect(lines).toEqual([
      AI_ACCESS_LEVEL_LINES.off,
      AI_ACCESS_LEVEL_LINES["read-only"],
      AI_ACCESS_LEVEL_LINES.drafts,
      AI_ACCESS_LEVEL_LINES.full,
    ]);
    expect(chosen()).toEqual(["Read only"]);
  });

  it("saves a choice at once, from the level shown, once, and says so", async () => {
    await manageAt("off");
    let answer: (view: unknown) => void = () => undefined;
    change.mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    // A double click, and another level while the first is being saved.
    fireEvent.click(radio("Drafts"));
    fireEvent.click(radio("Drafts"));
    fireEvent.click(radio("Read only"));

    await waitFor(() => expect(change).toHaveBeenCalled());
    expect(change.mock.calls.map(([asked]) => asked)).toEqual([
      { from: "off", to: "drafts" },
    ]);
    // Shown as asked while it is being saved.
    await waitFor(() => expect(chosen()).toEqual(["Drafts"]));
    expect(toastSuccess).not.toHaveBeenCalled();

    answer(at("drafts"));
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith("AI access set to Drafts", {
        description: "Changed from Off. Every owner gets an email.",
      })
    );
    expect(chosen()).toEqual(["Drafts"]);
  });

  it("saves nothing for the level already chosen", async () => {
    await manageAt("drafts");
    fireEvent.click(radio("Drafts"));
    expect(change).not.toHaveBeenCalled();
  });
});

describe("from the keyboard", () => {
  it("moves between the levels with the arrow keys and saves none on the way; Space chooses", async () => {
    const user = userEvent.setup();
    await manageAt("off");
    change.mockResolvedValue(at("drafts"));
    radio("Off").focus();

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(radio("Read only"));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(radio("Drafts"));
    // Past the ends and back, through Full, which must not ask either.
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement).toBe(radio("Off"));
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(document.activeElement).toBe(radio("Drafts"));
    expect(chosen()).toEqual(["Off"]);
    expect(change).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();

    await user.keyboard(" ");
    await waitFor(() => expect(change).toHaveBeenCalledTimes(1));
    expect(change.mock.calls[0]?.[0]).toEqual({ from: "off", to: "drafts" });
  });

  it("does nothing on Enter, on Full too", async () => {
    const user = userEvent.setup();
    await manageAt("off");
    radio("Full").focus();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(change).not.toHaveBeenCalled();
  });
});

describe("choosing Full", () => {
  const question = () => screen.getByRole("alertdialog");
  const confirm = () =>
    within(question()).getByRole("button", {
      name: AI_ACCESS_WORDS.fullConfirm,
    });

  /** Lets the confirm start answering, as a person who read the question. */
  const wait = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(CONFIRM_ANSWERS_AFTER_MS);
    });

  it("asks first, and is saved only once confirmed", async () => {
    await manageAt("drafts");
    change.mockResolvedValue(at("full"));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(radio("Full"));

    expect(within(question()).getByText(AI_ACCESS_WORDS.fullBody)).toBeTruthy();
    expect(change).not.toHaveBeenCalled();
    // The page still shows the level in force behind the question.
    await wait();
    fireEvent.click(confirm());

    await waitFor(() => expect(change).toHaveBeenCalledTimes(1));
    expect(change.mock.calls[0]?.[0]).toEqual({ from: "drafts", to: "full" });
    await waitFor(() => expect(chosen()).toEqual(["Full"]));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("is not confirmed by the second click of a double click", async () => {
    await manageAt("off");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(radio("Full"));
    // The confirm, drawn where the pointer already is.
    fireEvent.click(confirm());
    expect(question()).toBeTruthy();
    expect(change).not.toHaveBeenCalled();
  });

  it.each([
    ["the confirm", () => confirm()],
    ["beside the dialog", () => document.body],
  ])(
    "keeps the focus on Cancel while the second click of a double click lands on %s",
    async (_where, under) => {
      await manageAt("off");
      vi.useFakeTimers({ shouldAdvanceTime: true });
      fireEvent.click(radio("Full"));
      const cancel = within(question()).getByRole("button", { name: "Cancel" });
      await waitFor(() => expect(document.activeElement).toBe(cancel));
      // A press moves the focus unless it is prevented, which `mouseDown` answers.
      expect(fireEvent.mouseDown(under())).toBe(false);

      await wait();
      expect(fireEvent.mouseDown(under())).toBe(true);
    }
  );

  it("is saved from the level it was asked about, though another is read meanwhile", async () => {
    read.mockResolvedValueOnce(at("off")).mockResolvedValue(at("read-only"));
    change.mockRejectedValue(
      refusal(409, "AI access was changed to Read only by someone else.")
    );
    const queryClient = createTestQueryClient();
    render(<AIAccessSection />, { queryClient });
    await screen.findByRole("radiogroup");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(radio("Full"));
    // Read again behind the question, as a reconnect does.
    await act(() => queryClient.invalidateQueries());
    expect(read).toHaveBeenCalledTimes(2);

    await wait();
    fireEvent.click(confirm());
    await waitFor(() => expect(change).toHaveBeenCalledTimes(1));
    expect(change.mock.calls[0]?.[0]).toEqual({ from: "off", to: "full" });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(AI_ACCESS_WORDS.overtaken("read-only"));
  });

  it("opens on Cancel, so a key pressed again leaves the level as it was, focus back on Full", async () => {
    const user = userEvent.setup();
    await manageAt("off");
    radio("Full").focus();
    await user.keyboard(" ");
    const cancel = within(question()).getByRole("button", { name: "Cancel" });
    await waitFor(() => expect(document.activeElement).toBe(cancel));

    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(change).not.toHaveBeenCalled();
    expect(chosen()).toEqual(["Off"]);
    await waitFor(() => expect(document.activeElement).toBe(radio("Full")));
  });
});

describe("a change that was not made", () => {
  it("shows the level somebody else set meanwhile, and says so", async () => {
    read.mockResolvedValueOnce(at("off")).mockResolvedValue(at("read-only"));
    change.mockRejectedValue(
      refusal(409, "AI access was changed to Read only by someone else.")
    );
    render(<AIAccessSection />);
    await screen.findByRole("radiogroup");
    fireEvent.click(radio("Drafts"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(AI_ACCESS_WORDS.overtaken("read-only"));
    expect(chosen()).toEqual(["Read only"]);
    expect(
      screen.getByRole("radiogroup").getAttribute("aria-describedby")
    ).toContain(alert.id);
    // Nothing was tried again by itself.
    expect(change).toHaveBeenCalledTimes(1);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("goes back to the level in force and says why, for any other refusal", async () => {
    await manageAt("off");
    change.mockRejectedValue(refusal(403, "You can't do that."));
    fireEvent.click(radio("Drafts"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Not saved. You can't do that.");
    expect(chosen()).toEqual(["Off"]);
  });

  it("says a refusal as one, though the level was changed meanwhile", async () => {
    read.mockResolvedValueOnce(at("off")).mockResolvedValue(at("read-only"));
    change.mockRejectedValue(refusal(403, "You can't do that."));
    render(<AIAccessSection />);
    await screen.findByRole("radiogroup");
    fireEvent.click(radio("Drafts"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Not saved. You can't do that.");
    expect(chosen()).toEqual(["Read only"]);
  });
});

describe("a change whose answer was lost", () => {
  it.each([
    ["the network", () => new TypeError("Failed to fetch")],
    ["a server error", () => refusal(502, "Bad gateway")],
  ])(
    "names the level in force and never says it was not saved: %s",
    async (_, lost) => {
      read.mockResolvedValueOnce(at("off")).mockResolvedValue(at("drafts"));
      change.mockRejectedValue(lost());
      render(<AIAccessSection />);
      await screen.findByRole("radiogroup");
      fireEvent.click(radio("Drafts"));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(
        "Your change could not be confirmed. AI access is now Drafts."
      );
      expect(chosen()).toEqual(["Drafts"]);
    }
  );

  it("says it was not saved when the level is still the one before", async () => {
    await manageAt("off");
    change.mockRejectedValue(new TypeError("Failed to fetch"));
    fireEvent.click(radio("Drafts"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(AI_ACCESS_WORDS.notSaved);
    expect(chosen()).toEqual(["Off"]);
  });
});

describe("leaving while a change is being saved", () => {
  it("reads the level again on the next visit", async () => {
    // Fresh for five minutes, as the admin's own client keeps a read.
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { staleTime: 300_000 } });
    read.mockResolvedValue(at("off"));
    let answer: (view: unknown) => void = () => undefined;
    change.mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      })
    );
    const visit = render(<AIAccessSection />, { queryClient });
    await screen.findByRole("radiogroup");
    fireEvent.click(radio("Drafts"));
    await waitFor(() => expect(change).toHaveBeenCalled());
    visit.unmount();
    await waitFor(() =>
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0)
    );
    await act(async () => answer(at("drafts")));

    // Somebody else's change since.
    read.mockResolvedValue(at("read-only"));
    render(<AIAccessSection />, { queryClient });
    await screen.findByRole("radiogroup");
    expect(chosen()).toEqual(["Read only"]);
  });
});

describe("while no level can be shown", () => {
  it("says it is loading until the level and the reader's grants are in", async () => {
    reader.isLoading = true;
    read.mockResolvedValue(at("full"));
    render(<AIAccessSection />);
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(screen.getByRole("status").textContent).toBe(
      AI_ACCESS_WORDS.loading
    );
    expect(screen.queryByText("Full")).toBeNull();
  });

  it("says the level could not be loaded, never that it is Off, and asks again", async () => {
    read.mockRejectedValueOnce(new Error("down"));
    render(<AIAccessSection />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(AI_ACCESS_WORDS.loadFailed);
    expect(screen.queryByText("Off")).toBeNull();

    read.mockResolvedValueOnce(at("drafts"));
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await screen.findByRole("radiogroup");
    expect(chosen()).toEqual(["Drafts"]);
  });

  it("says AI is turned off, with no level and nothing to change", async () => {
    read.mockResolvedValue({ level: "off", turnedOff: true });
    render(<AIAccessSection />);
    expect(
      await screen.findByText("AI is turned off where this site is deployed.")
    ).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText("Off")).toBeNull();
  });
});
