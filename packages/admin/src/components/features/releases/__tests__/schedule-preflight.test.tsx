/**
 * Asking what would stop a release, before committing it to an instant.
 *
 * The server refuses a release whose members cannot run, so this is not the
 * only guard — it is the one that can say WHICH documents. "Fix the documents
 * blocking it" is not an instruction anybody can follow without that list, and
 * the refusal cannot carry it.
 *
 * @module components/features/releases/__tests__/schedule-preflight.test
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

import { fireEvent, render, screen } from "@admin/__tests__/utils";

const { blockersMock, scheduleMock } = vi.hoisted(() => ({
  blockersMock: vi.fn(),
  scheduleMock: vi.fn(),
}));

vi.mock("@admin/hooks/queries/useReleases", () => ({
  useReleaseBlockers: (...args: unknown[]) => blockersMock(...args),
  useScheduleRelease: () => ({
    mutate: scheduleMock,
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
  }),
}));

const { scheduledWork } = vi.hoisted(() => ({
  scheduledWork: { answer: undefined as unknown },
}));
vi.mock("@admin/hooks/queries/useScheduledWork", async importOriginal => ({
  ...(await importOriginal<object>()),
  useScheduledWork: () => ({ data: scheduledWork.answer }),
}));

import { readerZone } from "../release-timezone";
import { ScheduleReleaseDialog } from "../ScheduleReleaseDialog";

const RELEASE = {
  id: "r1",
  title: "Autumn launch",
  description: null,
  scheduledAt: null,
  timezone: null,
  state: "draft",
  publishedAt: null,
} as never;

const BLOCKER = {
  memberId: "m1",
  reason: "AUTHOR_GONE",
  action: "publish",
  scopeKind: "collection",
  scopeSlug: "posts",
  entryId: "e1",
};

function answer(over: Record<string, unknown> = {}) {
  return {
    data: { items: [], meta: { total: 0, hasNext: false } },
    isPending: false,
    isFetching: false,
    isError: false,
    ...over,
  };
}

const submit = () =>
  screen.getByRole("button", {
    name: /schedule release/i,
  }) as HTMLButtonElement;

/**
 * Give the dialog a valid instant, so the submit button's state is decided by
 * the PREFLIGHT rather than by an empty form.
 *
 * Without this every assertion below passes on an unmodified component: the
 * button starts disabled because no date has been typed, which is a state that
 * predates the mechanism under test entirely. Found by breaking the preflight
 * and watching all four cases stay green.
 */
function withAnInstant() {
  fireEvent.change(screen.getByLabelText("Date"), {
    target: { value: "2027-01-15" },
  });
  fireEvent.change(screen.getByLabelText("Time"), {
    target: { value: "09:00" },
  });
}

beforeEach(() => {
  blockersMock.mockReset();
  scheduleMock.mockReset();
  blockersMock.mockReturnValue(answer());
  scheduledWork.answer = undefined;
});

describe("the schedule preflight", () => {
  it("lets a clean release through, which is the control", async () => {
    // Without this, every case below is satisfied by a dialog that refuses
    // everything — including the empty-form state they would otherwise be
    // measuring rather than the preflight.
    render(
      <ScheduleReleaseDialog release={RELEASE} open onOpenChange={() => {}} />
    );
    withAnInstant();
    expect(submit().disabled).toBe(false);
  });

  it("NAMES the documents that would stop the release", async () => {
    // A count is not actionable. The whole reason this asks before scheduling
    // is that the server's refusal cannot say which documents.
    blockersMock.mockReturnValue(
      answer({
        data: { items: [BLOCKER], meta: { total: 1, hasNext: false } },
      })
    );
    render(
      <ScheduleReleaseDialog release={RELEASE} open onOpenChange={() => {}} />
    );
    withAnInstant();
    expect(screen.getByText(/one document would stop/i)).toBeTruthy();
    expect(screen.getByText("posts / e1")).toBeTruthy();
    expect(submit().disabled).toBe(true);
  });

  it("refuses a release blocked only by documents the reader cannot view, and says why", async () => {
    // The server names none of them, so the list is empty; a dialog that
    // judged by the list alone would offer a schedule the server refuses.
    blockersMock.mockReturnValue(
      answer({
        data: {
          items: [],
          meta: {
            total: 0,
            hasNext: false,
            hidden: [
              { scopeKind: "collection", scopeSlug: "secrets", count: 1 },
            ],
          },
        },
      })
    );
    render(
      <ScheduleReleaseDialog release={RELEASE} open onOpenChange={() => {}} />
    );
    withAnInstant();
    expect(screen.getByText(/one document would stop/i)).toBeTruthy();
    expect(
      screen.getByText("1 document you can't view needs a fix.")
    ).toBeTruthy();
    expect(submit().disabled).toBe(true);
  });

  it("refuses to schedule while the check has FAILED", async () => {
    // Unknown is not clean. A preflight that lets the write through on a failed
    // lookup is not a preflight.
    blockersMock.mockReturnValue(answer({ isError: true, data: undefined }));
    render(
      <ScheduleReleaseDialog release={RELEASE} open onOpenChange={() => {}} />
    );
    withAnInstant();
    expect(screen.getByText(/could not be checked/i)).toBeTruthy();
    expect(submit().disabled).toBe(true);
  });

  it("refuses while a REFETCH is running over a cached clean answer", async () => {
    // The state React Query reports as `isFetching` and not `isPending`: the
    // dialog was opened before, so the previous answer is still in cache while
    // the new request runs. Reading only `isPending` calls that clean, and a
    // release whose author disappeared in between becomes submittable.
    blockersMock.mockReturnValue(
      answer({
        isFetching: true,
        data: { items: [], meta: { total: 0, hasNext: false } },
      })
    );
    render(
      <ScheduleReleaseDialog release={RELEASE} open onOpenChange={() => {}} />
    );
    withAnInstant();
    expect(submit().disabled).toBe(true);
  });

  it("refuses while the check is still running", async () => {
    // The third state. Pending is neither clean nor blocked, and folding it
    // into clean is how a release with a dead author gets scheduled anyway.
    // A first load is BOTH: React Query reports `isPending` while there is no
    // data and `isFetching` while a request is in flight, and a first load is
    // both at once. The mock says so rather than modelling a state the library
    // never produces.
    blockersMock.mockReturnValue(
      answer({ isPending: true, isFetching: true, data: undefined })
    );
    render(
      <ScheduleReleaseDialog release={RELEASE} open onOpenChange={() => {}} />
    );
    withAnInstant();
    expect(submit().disabled).toBe(true);
  });

  it("does not ask at all while the dialog is closed", async () => {
    // The answer costs an identity lookup over every member. Asking on every
    // detail render to say "nothing is wrong" is what this route exists to
    // avoid.
    render(
      <ScheduleReleaseDialog
        release={RELEASE}
        open={false}
        onOpenChange={() => {}}
      />
    );
    expect(blockersMock).toHaveBeenCalledWith("r1", false);
  });
});

describe("the moment control", () => {
  it("asks for a date, a time, the searchable time zone and the quick choices, with no zone box to type in", () => {
    render(
      <ScheduleReleaseDialog release={RELEASE} open onOpenChange={() => {}} />
    );
    expect((screen.getByLabelText("Date") as HTMLInputElement).type).toBe(
      "date"
    );
    expect((screen.getByLabelText("Time") as HTMLInputElement).type).toBe(
      "time"
    );
    expect(screen.getByRole("button", { name: /^Time zone/ })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: /time ?zone/i })).toBeNull();
    expect(screen.queryByPlaceholderText("Europe/Berlin")).toBeNull();
    expect(screen.getByRole("button", { name: "Tomorrow 09:00" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Monday 09:00" })).toBeTruthy();
  });

  it("starts in the reader's zone for a release with none, and leaves past days open", () => {
    render(
      <ScheduleReleaseDialog release={RELEASE} open onOpenChange={() => {}} />
    );
    expect(
      screen.getByRole("button", { name: /^Time zone/ }).textContent
    ).toContain(readerZone().replace(/_/g, " "));
    // A missed launch window may be corrected: a past date is warned about,
    // never refused by the browser.
    expect((screen.getByLabelText("Date") as HTMLInputElement).min).toBe("");
  });

  it("says when the zone has no such time, as the field's problem", () => {
    render(
      <ScheduleReleaseDialog
        release={{ ...(RELEASE as object), timezone: "Europe/Berlin" } as never}
        open
        onOpenChange={() => {}}
      />
    );
    fireEvent.change(screen.getByLabelText("Date"), {
      target: { value: "2027-03-28" },
    });
    fireEvent.change(screen.getByLabelText("Time"), {
      target: { value: "02:30" },
    });
    expect(screen.getByRole("status").textContent).toMatch(
      /no such time on that date/
    );
    expect(screen.getByLabelText("Date").getAttribute("aria-invalid")).toBe(
      "true"
    );
    expect(submit().disabled).toBe(true);
  });

  it("starts in the release's own zone when it is rescheduled", () => {
    render(
      <ScheduleReleaseDialog
        release={{ ...(RELEASE as object), timezone: "Asia/Karachi" } as never}
        open
        onOpenChange={() => {}}
      />
    );
    expect(
      screen.getByRole("button", { name: /^Time zone/ }).textContent
    ).toContain("Asia/Karachi");
  });

  it("fills the date and time from a quick choice, ready to schedule", () => {
    render(
      <ScheduleReleaseDialog release={RELEASE} open onOpenChange={() => {}} />
    );
    expect(submit().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Tomorrow 09:00" }));
    expect((screen.getByLabelText("Time") as HTMLInputElement).value).toBe(
      "09:00"
    );
    expect((screen.getByLabelText("Date") as HTMLInputElement).value).not.toBe(
      ""
    );
    expect(submit().disabled).toBe(false);
  });
});

describe("while scheduled work isn't running", () => {
  const line = () => screen.queryByTestId("scheduled-work-schedule-note");

  it("says so before the release is confirmed, without blocking it", () => {
    scheduledWork.answer = { access: "releases", level: "not-running" };
    render(
      <ScheduleReleaseDialog release={RELEASE} open onOpenChange={() => {}} />
    );
    withAnInstant();
    expect(line()).toHaveTextContent(
      "Scheduled publishing isn’t running right now, so this won’t go out on time until it’s fixed. You can still schedule it.Ask an administrator to fix it."
    );
    expect(submit().disabled).toBe(false);
    fireEvent.click(submit());
    expect(scheduleMock).toHaveBeenCalledTimes(1);
  });

  it("tells someone who can fix it when the queue last ran, and leads to Background Jobs", () => {
    scheduledWork.answer = {
      access: "manage",
      level: "late",
      lastPassStartedAt: null,
      missedReleases: 0,
    };
    render(
      <ScheduleReleaseDialog release={RELEASE} open onOpenChange={() => {}} />
    );
    expect(line()).toHaveTextContent("Never ran.");
    expect(
      screen.getByRole("link", { name: "Open Background Jobs" })
    ).toBeTruthy();
  });

  it("says nothing while scheduled work is running", () => {
    scheduledWork.answer = { access: "releases", level: "none" };
    render(
      <ScheduleReleaseDialog release={RELEASE} open onOpenChange={() => {}} />
    );
    expect(line()).toBeNull();
  });
});
