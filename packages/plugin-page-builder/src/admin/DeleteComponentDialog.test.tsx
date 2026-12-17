// @vitest-environment jsdom

/**
 * The Delete component dialog: what the author is shown for each answer of
 * the routes, that only a component nothing uses is offered a delete, that a
 * used one is refused with where it is used, that the delete is carried on by
 * calling the route again until it is finished, and that closing stops
 * calling it. Opened to show where a component is used, it offers no delete.
 *
 * The route is replaced by a recorder; what the route answers on a real site
 * is the integration suite's, and the dialog in a browser is the e2e suite's.
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, type JSX } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DELETE_BUSY_REASON,
  type ComponentDeleteResult,
  type DeletePlan,
  type DocumentList,
} from "../component-delete/contract";
import { SOMEONE_ELSE_IS_DELETING } from "../component-delete/words";

/** A request body, as the dialog sends it. */
interface Body {
  readonly dryRun?: true;
  readonly after?: string;
}

/** An error as the admin's API client throws it. */
class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly data?: { errors: { code: string; message: string }[] }
  ) {
    super(message);
  }
}

const calls: Body[] = [];
let answer: (body: Body) => Promise<unknown> = async () => undefined;

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  writePluginRoute: (args: { body: Body }) => {
    calls.push(args.body);
    return answer(args.body);
  },
  isApiError: (error: unknown) =>
    error instanceof Error &&
    typeof (error as { status?: unknown }).status === "number",
  apiErrorMessage: (error: Error, fallback: string) =>
    error.message === "" ? fallback : error.message,
  // The issues as the admin's helper reads them, from `data.errors`.
  validationIssues: (error: unknown) =>
    (error as { data?: { errors?: { code: string }[] } }).data?.errors ?? [],
  usePluginRouteMutation: () => ({}),
}));

const { DeleteComponentDialog, checkedFace } = await import(
  "./DeleteComponentDialog"
);
const { addSlice, EMPTY_TALLY, tallyUses } = await import(
  "./component-delete-client"
);

const NONE: DocumentList = { named: [], unreadable: 0, more: 0 };

/** A dry run's plan: the whole site in one slice, unless said otherwise. */
function planOf(rest: Partial<DeletePlan> = {}): DeletePlan {
  return { complete: true, next: null, using: NONE, ...rest };
}

const HOME = {
  kind: "collection",
  slug: "pages",
  id: "p1",
  title: "Home",
} as const;
const PRICING = {
  kind: "collection",
  slug: "pages",
  id: "p2",
  title: "Pricing",
} as const;

/** An answer of the routes, with what a case does not say left empty. */
function result(
  rest: Partial<ComponentDeleteResult> & Pick<ComponentDeleteResult, "status">
): ComponentDeleteResult {
  return {
    componentId: "c1",
    mayDelete: true,
    run: null,
    ...rest,
  };
}

/** The envelope the route wraps an answer in. */
function envelope(item: ComponentDeleteResult) {
  return Promise.resolve({ message: "", item });
}

const USED = result({
  status: "used",
  pages: { count: 2, complete: true },
  plan: planOf({
    using: {
      named: [HOME, { kind: "single", slug: "site-footer", title: "Footer" }],
      unreadable: 1,
      more: 0,
    },
  }),
});

const UNUSED = result({ status: "none", plan: planOf() });

const handlers = { onClose: vi.fn(), onDeleted: vi.fn() };

/**
 * Whether `text` is on screen. The dialog's live region says some states in
 * the same words as the visible sentence, so more than one match is right.
 */
async function shown(text: string | RegExp): Promise<void> {
  expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
}

/** The dialog as a screen holds it: closing it closes it. */
function Host(): JSX.Element {
  const [open, setOpen] = useState(true);
  return (
    <DeleteComponentDialog
      componentId="c1"
      name="Hero"
      open={open}
      onClose={() => {
        handlers.onClose();
        setOpen(false);
      }}
      onDeleted={handlers.onDeleted}
      leaveLabel="Back to Components"
    />
  );
}

function show(
  name: string | null = "Hero",
  intent?: "delete" | "where-used"
): void {
  render(
    <DeleteComponentDialog
      componentId="c1"
      name={name}
      open
      onClose={handlers.onClose}
      onDeleted={handlers.onDeleted}
      leaveLabel="Back to Components"
      {...(intent === undefined ? {} : { intent })}
    />
  );
}

/** Open the dialog on an unused component and confirm its delete. */
async function confirmDelete(): Promise<void> {
  fireEvent.click(
    await screen.findByRole("button", { name: "Delete component" })
  );
}

beforeEach(() => {
  calls.length = 0;
  handlers.onClose.mockReset();
  handlers.onDeleted.mockReset();
  answer = () => envelope(USED);
});

describe("the dry run", () => {
  it("asks the route for a dry run on opening, and focus starts on the safe button", async () => {
    show();
    expect(await screen.findByText("Home")).toBeTruthy();
    expect(calls).toEqual([{ dryRun: true }]);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Close" })
    );
  });

  it("refuses a used component: says on how many pages, lists where, and offers no delete", async () => {
    show();
    await shown(/is used on 2 pages, so it can.t be deleted/);
    const home = screen.getByRole("link", { name: /^Home\b/ });
    expect(home.getAttribute("href")).toBe("/admin/collections/pages/p1");
    expect(
      screen.getByRole("link", { name: /^Footer\b/ }).getAttribute("href")
    ).toBe("/admin/singles/site-footer");
    expect(screen.getByText("and 1 document you can't view")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Delete component" })
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /plain blocks/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
  });

  it("counts the documents where the host counts no pages", async () => {
    answer = () =>
      envelope(
        result({
          status: "used",
          plan: planOf({
            using: { named: [HOME, PRICING], unreadable: 0, more: 0 },
          }),
        })
      );
    show();
    await shown(/is used in 2 documents, so it can.t be deleted/);
  });

  it("checks again on Check again", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    await waitFor(() =>
      expect(calls).toEqual([{ dryRun: true }, { dryRun: true }])
    );
  });

  it("offers a plain delete when nothing uses it", async () => {
    answer = () => envelope(UNUSED);
    show();
    await shown(/Nothing uses/);
    expect(
      screen.getByRole("button", { name: "Delete component" })
    ).toBeTruthy();
  });

  it("never says nothing uses it before the last slice, and asks for each slice from where the last stopped", async () => {
    // The second slice is held until the first has been read on screen.
    let release: () => void = () => {};
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    answer = async body => {
      if (body.after === undefined) {
        return envelope(
          result({
            status: "counting",
            plan: planOf({ complete: false, next: "slice-2" }),
          })
        );
      }
      await held;
      return envelope(UNUSED);
    };
    show();
    await shown(/Still checking where/);
    expect(screen.queryByText(/Nothing uses/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete component" })
    ).toBeNull();
    release();
    await shown(/Nothing uses/);
    expect(calls).toEqual([
      { dryRun: true },
      { dryRun: true, after: "slice-2" },
    ]);
  });

  it("refuses as soon as a slice finds a use, reading no further", async () => {
    answer = () =>
      envelope(
        result({
          status: "used",
          plan: planOf({
            complete: false,
            next: "slice-2",
            using: { named: [HOME], unreadable: 0, more: 0 },
          }),
        })
      );
    show();
    await shown(/is used in at least 1 document, so it can.t be deleted/);
    expect(calls).toEqual([{ dryRun: true }]);
  });

  it("refuses with the Layouts that use it, and offers nothing to confirm", async () => {
    answer = () =>
      envelope(
        result({
          status: "refused",
          plan: planOf({ complete: false, next: "slice-2" }),
          layouts: {
            named: [
              { kind: "collection", slug: "layouts", id: "l1", title: "Main" },
            ],
            unreadable: 0,
            more: 0,
          },
        })
      );
    show();
    expect(await screen.findByText(/A header & footer uses/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Main\b/ })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Delete component" })
    ).toBeNull();
    expect(calls).toEqual([{ dryRun: true }]);
  });

  it("refuses with each document that stops it, in the words the route gives", async () => {
    answer = () =>
      envelope(
        result({
          status: "refused",
          plan: planOf(),
          left: [
            {
              document: {
                kind: "single",
                slug: "page-builder-settings",
                title: "Settings",
              },
              reason: "site-default",
              words: "The site uses the component as its default header.",
            },
            { document: null, reason: "unreadable", words: "Can't be read." },
          ],
          // The route lists 50 at most and counts the rest.
          leftMore: 60,
        })
      );
    show();
    expect(
      await screen.findByText(
        "The site uses the component as its default header."
      )
    ).toBeTruthy();
    expect(screen.getByText(/A document you can.t view/)).toBeTruthy();
    expect(screen.getByText("Can't be read.")).toBeTruthy();
    expect(screen.getByText("and 60 more")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Delete component" })
    ).toBeNull();
  });

  it("tells an author without the right to delete so, beside the usage, and offers only Close", async () => {
    answer = () => envelope({ ...UNUSED, mayDelete: false });
    show();
    await shown(/You don't have permission to delete/);
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Delete component" })
    ).toBeNull();
  });

  it("says someone else is deleting it, and offers nothing to start", async () => {
    answer = () =>
      envelope({ ...UNUSED, run: { yours: false, step: "preflight" } });
    show();
    await shown(SOMEONE_ELSE_IS_DELETING);
    expect(
      screen.queryByRole("button", { name: "Delete component" })
    ).toBeNull();
  });

  it("offers to resume the author's own paused delete", async () => {
    answer = () =>
      envelope({ ...UNUSED, run: { yours: true, step: "preflight" } });
    show();
    expect(
      await screen.findByRole("button", { name: "Resume delete" })
    ).toBeTruthy();
  });

  it("says the check failed in the refusal's own words, and checks again on Try again", async () => {
    let asked = 0;
    answer = () => {
      asked += 1;
      return asked === 1
        ? Promise.reject(new ApiError("The site is busy.", 500))
        : envelope(USED);
    };
    show();
    await shown("The site is busy.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Home")).toBeTruthy();
  });
});

describe("where it's used", () => {
  it("lists where it is used, on how many pages, with no delete and no refusal", async () => {
    show("Hero", "where-used");
    expect(
      await screen.findByRole("heading", { name: "Where it's used" })
    ).toBeTruthy();
    await shown(/is used on 2 pages\./);
    expect(screen.getByRole("link", { name: /^Home\b/ })).toBeTruthy();
    expect(screen.queryByText(/can.t be deleted/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete component" })
    ).toBeNull();
  });

  it("says nothing uses it, offering no delete", async () => {
    answer = () => envelope(UNUSED);
    show("Hero", "where-used");
    await shown(/Nothing uses/);
    expect(
      screen.queryByRole("button", { name: "Delete component" })
    ).toBeNull();
  });
});

describe("the delete", () => {
  it("calls the route again while the delete checks, then says it is done", async () => {
    const steps = [
      result({ status: "preflight", run: { yours: true, step: "preflight" } }),
      result({ status: "preflight", run: { yours: true, step: "preflight" } }),
      result({ status: "done", run: { yours: true, step: "deleted" } }),
    ];
    answer = body =>
      body.dryRun === true
        ? envelope(UNUSED)
        : envelope(steps.shift() ?? UNUSED);
    show();
    await confirmDelete();
    expect(
      await screen.findByText("Component deleted", undefined, {
        timeout: 4000,
      })
    ).toBeTruthy();
    expect(calls).toEqual([{ dryRun: true }, {}, {}, {}]);
    fireEvent.click(screen.getByRole("button", { name: "Back to Components" }));
    expect(handlers.onDeleted).toHaveBeenCalled();
  });

  it("refuses a delete whose check finds a use since, listing where, with nothing changed", async () => {
    answer = body =>
      body.dryRun === true
        ? envelope(UNUSED)
        : envelope({ ...USED, run: null });
    show();
    await confirmDelete();
    await shown(/is used on 2 pages, so it can.t be deleted/);
    expect(screen.getByText(/Nothing was changed\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Home\b/ })).toBeTruthy();
  });

  it("says it is checking while it runs, and Pause stops calling the route", async () => {
    let stepped = 0;
    answer = body => {
      if (body.dryRun === true) return envelope(UNUSED);
      stepped += 1;
      return envelope(
        result({ status: "preflight", run: { yours: true, step: "preflight" } })
      );
    };
    render(<Host />);
    await confirmDelete();
    await shown(/Checking every document once more/);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    // Between requests: once the step on its way has answered.
    await waitFor(() => expect(handlers.onClose).toHaveBeenCalled());
    // A step already sent may land; none is sent after it. Calling on would
    // send one every quarter second.
    const atPause = stepped;
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 900));
    });
    expect(stepped).toBeLessThanOrEqual(atPause + 1);
  });

  it("waits for the step on its way when paused, and shows the delete done when that step finished it", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let stepped = 0;
    answer = async body => {
      if (body.dryRun === true) return envelope(UNUSED);
      stepped += 1;
      if (stepped === 1) {
        return envelope(
          result({
            status: "preflight",
            run: { yours: true, step: "preflight" },
          })
        );
      }
      await held;
      return envelope(
        result({ status: "done", run: { yours: true, step: "deleted" } })
      );
    };
    render(<Host />);
    await confirmDelete();
    await waitFor(() => expect(stepped).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    const pausing = await screen.findByRole("button", { name: "Pausing…" });
    expect((pausing as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      release();
      await held;
    });
    expect(
      await screen.findByRole("heading", { name: "Component deleted" })
    ).toBeTruthy();
    expect(handlers.onClose).not.toHaveBeenCalled();
  });

  it("says the author may not delete it when the start is refused with 403", async () => {
    answer = body =>
      body.dryRun === true
        ? envelope(UNUSED)
        : Promise.reject(new ApiError("Forbidden", 403));
    show();
    await confirmDelete();
    await shown("You don't have permission to delete this component.");
  });

  it("says the component is still here when a step part way fails, and offers to try again", async () => {
    let stepped = 0;
    answer = body => {
      if (body.dryRun === true) return envelope(UNUSED);
      stepped += 1;
      if (stepped === 1) {
        return envelope(
          result({
            status: "preflight",
            run: { yours: true, step: "preflight" },
          })
        );
      }
      return Promise.reject(new ApiError("The site is busy.", 500));
    };
    show();
    await confirmDelete();
    await shown("The site is busy.");
    expect(screen.getByText(/The component is still here/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("treats any other 409 as a failure to retry, in its own words", async () => {
    const refusal =
      "Components are deleted with Delete component, which first checks that nothing uses them. Use it instead.";
    answer = body =>
      body.dryRun === true
        ? envelope(UNUSED)
        : Promise.reject(new ApiError(refusal, 409));
    show();
    await confirmDelete();
    await shown(refusal);
    expect(
      screen.queryByRole("heading", { name: "Delete in progress" })
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("tells someone else's delete by the refusal's code, not its words", async () => {
    // The busy words with no busy code: an ordinary conflict, to retry.
    answer = body =>
      body.dryRun === true
        ? envelope(UNUSED)
        : Promise.reject(new ApiError(SOMEONE_ELSE_IS_DELETING, 409));
    show();
    await confirmDelete();
    expect(
      await screen.findByRole("button", { name: "Try again" })
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Delete in progress" })
    ).toBeNull();
  });

  it("says someone else is deleting it when the start is refused with the busy code", async () => {
    answer = body =>
      body.dryRun === true
        ? envelope(UNUSED)
        : Promise.reject(
            new ApiError(SOMEONE_ELSE_IS_DELETING, 409, {
              errors: [
                { code: DELETE_BUSY_REASON, message: SOMEONE_ELSE_IS_DELETING },
              ],
            })
          );
    show();
    await confirmDelete();
    expect(
      await screen.findByRole("heading", {
        name: "Delete in progress",
      })
    ).toBeTruthy();
  });

  it("moves focus to the dialog's first button when the delete starts", async () => {
    answer = body =>
      body.dryRun === true
        ? envelope(UNUSED)
        : envelope(
            result({
              status: "preflight",
              run: { yours: true, step: "preflight" },
            })
          );
    show();
    // Found before `act`: an update inside it waits for it to end, so the
    // dry run's answer could never draw the button being waited for.
    const start = await screen.findByRole("button", {
      name: "Delete component",
    });
    await act(async () => {
      fireEvent.click(start);
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Pause" })
      )
    );
  });
});

describe("tallyUses", () => {
  it("counts a document two slices both name once", () => {
    const slice = result({
      status: "used",
      plan: planOf({
        complete: false,
        next: "slice-2",
        using: { named: [HOME], unreadable: 0, more: 0 },
      }),
    });
    const last = result({
      status: "used",
      plan: planOf({
        using: { named: [HOME, PRICING], unreadable: 0, more: 0 },
      }),
    });
    expect(tallyUses(addSlice(addSlice(EMPTY_TALLY, slice), last))).toBe(2);
  });
});

describe("checkedFace", () => {
  it("puts someone else's delete before every other answer", () => {
    const answered = {
      ...USED,
      mayDelete: false,
      status: "refused" as const,
      run: { yours: false, step: "preflight" },
    };
    expect(checkedFace(answered, addSlice(EMPTY_TALLY, answered))).toBe(
      "someone-else"
    );
  });

  it("reads slices that found nothing as counting until the last, never as nothing used", () => {
    const first = result({
      status: "counting",
      plan: planOf({ complete: false, next: "slice-2" }),
    });
    const tally = addSlice(EMPTY_TALLY, first);
    expect(checkedFace(first, tally)).toBe("counting");
    expect(checkedFace(UNUSED, addSlice(tally, UNUSED))).toBe("none");
  });

  it("reads a used earlier slice as used, though the last slice found nothing", () => {
    const first = result({
      status: "used",
      plan: planOf({
        complete: false,
        next: "slice-2",
        using: { named: [HOME], unreadable: 0, more: 0 },
      }),
    });
    expect(
      checkedFace(UNUSED, addSlice(addSlice(EMPTY_TALLY, first), UNUSED))
    ).toBe("used");
  });

  it("reads the page count from the first slice that says it", () => {
    const tally = addSlice(addSlice(EMPTY_TALLY, USED), UNUSED);
    expect(tally.pages).toEqual({ count: 2, complete: true });
  });
});
