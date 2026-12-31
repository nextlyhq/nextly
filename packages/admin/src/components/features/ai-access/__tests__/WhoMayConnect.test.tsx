/**
 * Settings › AI › Access, "Who may connect AI apps": the three choices with
 * whom each leaves out; the simple ones saved as they are chosen, the ticks
 * together and only by their button; the version the person saw sent with every
 * change, and somebody else's change in between told and not overwritten; and
 * no role ticked by the page itself, a customers' role made since included.
 *
 * What would separate a correct page from a plausible broken one: ticks that
 * start with the built-in roles whatever is in force, so that saving without
 * looking lets them in where only super admins could connect; ticks taken from
 * "every role but the ones unticked", which lets a new role in; and a read after
 * a refused change that throws the person's ticks away.
 */
import {
  act,
  createTestQueryClient,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@admin/__tests__/utils";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  WhoMayConnectChoice,
  WhoMayConnectView,
} from "@admin/services/aiAccessApi";

const { read, change, toastSuccess } = vi.hoisted(() => ({
  read: vi.fn(),
  change: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("@admin/services/aiAccessApi", () => ({
  getAIAccess: vi.fn(),
  changeAIAccess: vi.fn(),
  getWhoMayConnect: read,
  changeWhoMayConnect: change,
}));
vi.mock("@admin/hooks/queries/useAuthSession", () => ({
  useAuthSession: () => ({ data: { isAuthenticated: true } }),
}));
vi.mock("@admin/components/ui/toaster", () => ({
  toast: { success: toastSuccess, error: vi.fn() },
}));

import * as WORDS from "../who-may-connect-words";
import { WhoMayConnect } from "../WhoMayConnect";

const role = (name: string, builtIn = false) => ({
  id: `role-${name.toLowerCase().replace(" ", "-")}`,
  name,
  builtIn,
});
const BUILT_IN = ["Admin", "Author", "Editor", "Viewer"].map(name =>
  role(name, true)
);
const PARTS = role("Parts manager");
const CUSTOMER = role("Customer");
const idsOf = (roles: readonly { id: string }[]) => roles.map(({ id }) => id);
const chosenRoles = (
  ...roles: { id: string }[]
): Extract<WhoMayConnectChoice, { who: "chosen" }> => ({
  who: "chosen",
  roleIds: idsOf(roles),
});

/** The setting as the server answers it, whom it leaves out worked out as it does. */
function viewOf(
  choice: WhoMayConnectChoice | null,
  {
    version = "change-1",
    roles = [...BUILT_IN, CUSTOMER, PARTS],
  }: Partial<WhoMayConnectView> = {}
): WhoMayConnectView {
  const lets = (id: string) =>
    choice?.who === "chosen" && choice.roleIds.includes(id);
  return {
    choice,
    version,
    roles,
    leftOut: roles
      .filter(({ id, builtIn }) => !builtIn && !lets(id))
      .map(({ id, name }) => ({ id, name })),
  };
}

const refusal = (status: number, message: string) =>
  Object.assign(new Error(message), { status });

const radio = (name: string) => screen.getByRole("radio", { name });
const tickOf = (name: string) => screen.getByRole("checkbox", { name });
const saveRoles = () => screen.getByRole("button", { name: WORDS.save });
const inForce = () =>
  screen
    .getAllByRole("radio")
    .filter(each => each.getAttribute("aria-checked") === "true")
    .map(each => document.getElementById(each.getAttribute("aria-labelledby")!))
    .map(name => name?.textContent);
const ticked = () =>
  screen
    .getAllByRole("checkbox")
    .filter(each => each.getAttribute("aria-checked") === "true")
    .map(each => each.closest("label")?.textContent);

async function openAt(view: WhoMayConnectView): Promise<void> {
  read.mockResolvedValue(view);
  render(<WhoMayConnect />);
  await screen.findByRole("radiogroup", { name: WORDS.label });
}

beforeEach(() => {
  vi.clearAllMocks();
  read.mockReset();
  change.mockReset();
});

describe("what is in force", () => {
  it("is Built-in roles where nobody has chosen, by their names, and names the site's own roles as left out", async () => {
    await openAt(viewOf({ who: "default" }, { version: null }));
    expect(inForce()).toEqual(["Built-in roles"]);
    expect(screen.getByText("Admin, Author, Editor and Viewer.")).toBeTruthy();
    expect(
      screen.getByText("Left out: Customer and Parts manager.")
    ).toBeTruthy();
    expect(
      screen.getByText(/To let them, pick Chosen roles and tick theirs\./)
    ).toBeTruthy();
    // Nothing to tick or save until roles are to be chosen.
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is the chosen roles, ticked, and names the one role still left out", async () => {
    await openAt(viewOf(chosenRoles(...BUILT_IN, PARTS)));
    expect(inForce()).toEqual(["Chosen roles"]);
    expect(ticked()).toEqual([
      "Admin",
      "Author",
      "Editor",
      "Viewer",
      "Parts manager",
    ]);
    expect(screen.getByText("Left out: Customer.")).toBeTruthy();
    expect(
      screen.getByText(/People with only this role can’t connect an AI app/)
    ).toBeTruthy();
    expect(screen.getByText(WORDS.customers)).toBeTruthy();
    // Nothing has been changed, so there is nothing to save.
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is Super admins only, and says what becomes of others' apps", async () => {
    await openAt(viewOf({ who: "super-admins" }));
    expect(inForce()).toEqual(["Super admins only"]);
    expect(screen.getByText(WORDS.appsStop)).toBeTruthy();
    expect(screen.queryByText(/Left out/)).toBeNull();
  });

  it("names nobody left out on a site with no roles of its own", async () => {
    await openAt(viewOf({ who: "default" }, { roles: BUILT_IN }));
    expect(screen.queryByText(/Left out/)).toBeNull();
    expect(screen.getByText(WORDS.superAdminsAlways)).toBeTruthy();
    fireEvent.click(radio("Chosen roles"));
    expect(screen.queryByText(WORDS.ownRoles)).toBeNull();
    expect(screen.queryByText(WORDS.customers)).toBeNull();
  });

  it("names the built-in roles the site has, whichever they are", async () => {
    const [admin, , , viewer] = BUILT_IN;
    await openAt(viewOf({ who: "default" }, { roles: [admin!, viewer!] }));
    expect(screen.getByText("Admin and Viewer.")).toBeTruthy();
  });

  it("says who can connect on a site without built-in roles, and draws no empty group of them", async () => {
    await openAt(viewOf({ who: "default" }, { roles: [PARTS] }));
    expect(
      screen.getByText(
        "This site has no built-in roles, so only super admins can connect an AI app."
      )
    ).toBeTruthy();
    fireEvent.click(radio("Chosen roles"));
    expect(
      screen.queryByRole("group", { name: WORDS.builtInRoles })
    ).toBeNull();
    expect(screen.getByRole("group", { name: WORDS.ownRoles })).toBeTruthy();
    expect(ticked()).toEqual([]);
  });

  it("is said to be nobody's where the server can't read it, no choice shown as made, and choosing sets it", async () => {
    await openAt(viewOf(null));
    expect(inForce()).toEqual([]);
    expect(screen.getByText(WORDS.unreadable)).toBeTruthy();
    change.mockResolvedValue(viewOf({ who: "default" }, { version: "two" }));
    fireEvent.click(radio("Built-in roles"));
    await waitFor(() => expect(inForce()).toEqual(["Built-in roles"]));
    expect(change.mock.calls[0]?.[0]).toEqual({
      version: "change-1",
      to: { who: "default" },
    });
    expect(screen.queryByText(WORDS.unreadable)).toBeNull();
  });

  it("isn't shown until it is known, nor when it can't be loaded, which can be tried again", async () => {
    read.mockRejectedValueOnce(new Error("down"));
    render(<WhoMayConnect />);
    expect(screen.getByRole("status").textContent).toBe(WORDS.loading);
    expect((await screen.findByRole("alert")).textContent).toContain(
      WORDS.loadFailed
    );
    expect(screen.queryByRole("radio")).toBeNull();
    read.mockResolvedValue(viewOf({ who: "default" }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("radiogroup");
  });
});

describe("a choice", () => {
  it("of Super admins only is saved at once, once, from the version seen", async () => {
    await openAt(viewOf({ who: "default" }, { version: null }));
    change.mockResolvedValue(viewOf({ who: "super-admins" }));
    fireEvent.click(radio("Super admins only"));
    fireEvent.click(radio("Super admins only"));
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(
        "Who may connect AI apps set to Super admins only",
        { description: "Every owner gets an email." }
      )
    );
    expect(change.mock.calls.map(([asked]) => asked)).toEqual([
      { version: null, to: { who: "super-admins" } },
    ]);
    expect(inForce()).toEqual(["Super admins only"]);
  });

  it("of roles saves nothing until its button is pressed, and then all the ticks at once", async () => {
    await openAt(viewOf({ who: "default" }));
    fireEvent.click(radio("Chosen roles"));
    // Starts as things are: the built-in roles, and nobody else's.
    expect(ticked()).toEqual(["Admin", "Author", "Editor", "Viewer"]);
    expect(screen.getByText(WORDS.notSavedYet)).toBeTruthy();
    fireEvent.click(tickOf("Parts manager"));
    fireEvent.click(tickOf("Viewer"));
    expect(change).not.toHaveBeenCalled();

    const [admin, author, editor] = BUILT_IN;
    const to = chosenRoles(admin!, author!, editor!, PARTS);
    change.mockResolvedValue(viewOf(to, { version: "change-2" }));
    fireEvent.click(saveRoles());
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledOnce());
    const [asked] = change.mock.calls[0] as [
      { version: string; to: { who: string; roleIds: string[] } },
    ];
    expect(asked.version).toBe("change-1");
    expect(asked.to.who).toBe("chosen");
    expect([...asked.to.roleIds].sort()).toEqual([...to.roleIds].sort());
    expect(change).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Left out: Customer.")).toBeTruthy();
    // The button is gone, and focus is where it belonged.
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.activeElement).toBe(radio("Chosen roles"));
  });

  it("of roles can be given up, which saves nothing", async () => {
    await openAt(viewOf({ who: "default" }));
    fireEvent.click(radio("Chosen roles"));
    fireEvent.click(tickOf("Customer"));
    fireEvent.click(radio("Built-in roles"));
    expect(change).not.toHaveBeenCalled();
    expect(inForce()).toEqual(["Built-in roles"]);
    // Nor is what was ticked remembered for the next time.
    fireEvent.click(radio("Chosen roles"));
    expect(ticked()).not.toContain("Customer");
  });

  it("of no role at all isn't sent, and says what to do", async () => {
    await openAt(viewOf(chosenRoles(PARTS)));
    fireEvent.click(tickOf("Parts manager"));
    fireEvent.click(saveRoles());
    expect(screen.getByRole("alert").textContent).toBe(WORDS.tickOne);
    expect(saveRoles()).toHaveAccessibleDescription(WORDS.tickOne);
    expect(change).not.toHaveBeenCalled();
    fireEvent.click(tickOf("Editor"));
    expect(screen.queryByText(WORDS.tickOne)).toBeNull();
  });
});

describe("the ticks", () => {
  const NONE: string[] = [];
  const BUILT_IN_NAMES = BUILT_IN.map(({ name }) => name);

  it.each<[string, WhoMayConnectChoice | null, string[]]>([
    ["Built-in roles, those", { who: "default" }, BUILT_IN_NAMES],
    ["Super admins only, none", { who: "super-admins" }, NONE],
    ["a setting that can't be read, none", null, NONE],
  ])(
    "start with who may connect now: from %s, and never a customers' role",
    async (_, choice, start) => {
      await openAt(viewOf(choice));
      fireEvent.click(radio("Chosen roles"));
      expect(ticked()).toEqual(start);
      // Said from the start where none is ticked, and until one is.
      const said = screen.queryByText(WORDS.tickOne);
      expect(said !== null).toBe(start.length === 0);
      expect(screen.queryByRole("alert")).toBeNull();
      fireEvent.click(tickOf("Editor"));
      if (start.length === 0) {
        expect(screen.queryByText(WORDS.tickOne)).toBeNull();
      }
      expect(change).not.toHaveBeenCalled();
    }
  );

  it("start with the roles chosen before, and go back to them where a change to another choice fails", async () => {
    await openAt(viewOf(chosenRoles(PARTS)));
    expect(ticked()).toEqual(["Parts manager"]);
    change.mockRejectedValue(refusal(403, "You can't do that."));
    fireEvent.click(radio("Super admins only"));
    await screen.findByRole("alert");
    expect(ticked()).toEqual(["Parts manager"]);
  });

  it("start again from what is in force each time, not from what was last looked at", async () => {
    await openAt(viewOf({ who: "super-admins" }));
    for (let again = 0; again < 2; again += 1) {
      fireEvent.click(radio("Chosen roles"));
      expect(ticked()).toEqual(NONE);
      fireEvent.click(tickOf("Admin"));
      fireEvent.click(radio("Super admins only"));
    }
    expect(change).not.toHaveBeenCalled();
  });
});

describe("a role for customers", () => {
  it("made after the choice is unticked and left out, by name", async () => {
    const wholesale = role("Wholesale customer");
    await openAt(
      viewOf(chosenRoles(...BUILT_IN, CUSTOMER, PARTS), {
        roles: [...BUILT_IN, CUSTOMER, PARTS, wholesale],
      })
    );
    expect(tickOf("Wholesale customer")).toHaveAttribute(
      "aria-checked",
      "false"
    );
    expect(screen.getByText("Left out: Wholesale customer.")).toBeTruthy();
  });

  it("made while others are being ticked is unticked too, and isn't sent", async () => {
    const wholesale = role("Wholesale customer");
    const queryClient = createTestQueryClient();
    read.mockResolvedValueOnce(viewOf({ who: "default" }));
    render(<WhoMayConnect />, { queryClient });
    await screen.findByRole("radiogroup");
    fireEvent.click(radio("Chosen roles"));
    fireEvent.click(tickOf("Parts manager"));
    read.mockResolvedValue(
      viewOf(
        { who: "default" },
        { roles: [...BUILT_IN, CUSTOMER, PARTS, wholesale] }
      )
    );
    await act(() => queryClient.invalidateQueries());
    expect(ticked()).toEqual([
      "Admin",
      "Author",
      "Editor",
      "Viewer",
      "Parts manager",
    ]);
    change.mockResolvedValue(viewOf(chosenRoles(...BUILT_IN, PARTS)));
    fireEvent.click(saveRoles());
    await waitFor(() => expect(change).toHaveBeenCalledOnce());
    expect(change.mock.calls[0]?.[0].to.roleIds).not.toContain(wholesale.id);
  });
});

describe("ticks while they are being saved", () => {
  it("stay as they were sent, so none is lost when the answer comes", async () => {
    await openAt(viewOf({ who: "default" }));
    let answer: (view: WhoMayConnectView) => void = () => {};
    change.mockReturnValue(
      new Promise<WhoMayConnectView>(resolve => {
        answer = resolve;
      })
    );
    fireEvent.click(radio("Chosen roles"));
    fireEvent.click(tickOf("Parts manager"));
    fireEvent.click(saveRoles());
    await waitFor(() =>
      expect((tickOf("Admin") as HTMLButtonElement).disabled).toBe(true)
    );
    fireEvent.click(tickOf("Admin"));
    expect(ticked()).toContain("Admin");

    await act(async () => {
      answer(viewOf(chosenRoles(...BUILT_IN, PARTS), { version: "two" }));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect((tickOf("Admin") as HTMLButtonElement).disabled).toBe(false)
    );
    fireEvent.click(tickOf("Admin"));
    expect(ticked()).not.toContain("Admin");
  });
});

describe("somebody else's change in between", () => {
  it("is told and not overwritten, and the person's own ticks stay to be saved again", async () => {
    read
      .mockResolvedValueOnce(viewOf({ who: "default" }))
      .mockResolvedValue(
        viewOf({ who: "super-admins" }, { version: "theirs" })
      );
    change.mockRejectedValueOnce(refusal(409, "Changed by someone else."));
    render(<WhoMayConnect />);
    await screen.findByRole("radiogroup");
    fireEvent.click(radio("Chosen roles"));
    fireEvent.click(tickOf("Parts manager"));
    fireEvent.click(saveRoles());

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Not saved: somebody else set this to Super admins only meanwhile. Choose again if you still want to change it."
    );
    expect(
      screen.getByRole("radiogroup").getAttribute("aria-describedby")
    ).toContain(alert.id);
    expect(ticked()).toContain("Parts manager");
    expect(screen.getByText(WORDS.notSavedYet)).toBeTruthy();
    expect(change).toHaveBeenCalledTimes(1);

    // Saved again, it is from the version now seen.
    change.mockResolvedValue(viewOf(chosenRoles(...BUILT_IN, PARTS)));
    fireEvent.click(saveRoles());
    await waitFor(() => expect(change).toHaveBeenCalledTimes(2));
    expect(change.mock.calls[1]?.[0].version).toBe("theirs");
  });

  it("is refused though the page has read it silently since the ticks were made", async () => {
    const queryClient = createTestQueryClient();
    read
      .mockResolvedValueOnce(viewOf({ who: "default" }))
      .mockResolvedValue(
        viewOf({ who: "super-admins" }, { version: "theirs" })
      );
    render(<WhoMayConnect />, { queryClient });
    await screen.findByRole("radiogroup");
    fireEvent.click(radio("Chosen roles"));
    fireEvent.click(tickOf("Parts manager"));
    // Read again by itself, as when the connection comes back.
    await act(() => queryClient.refetchQueries());
    expect(read).toHaveBeenCalledTimes(2);
    fireEvent.click(tickOf("Customer"));

    change.mockRejectedValueOnce(refusal(409, "Changed by someone else."));
    fireEvent.click(saveRoles());
    expect((await screen.findByRole("alert")).textContent).toBe(
      WORDS.overtaken("super-admins")
    );
    expect(change.mock.calls[0]?.[0].version).toBe("change-1");
  });

  it("is refused after another refusal, which said nothing of it", async () => {
    read
      .mockResolvedValueOnce(viewOf({ who: "default" }))
      .mockResolvedValue(
        viewOf({ who: "super-admins" }, { version: "theirs" })
      );
    change
      .mockRejectedValueOnce(refusal(400, "A role isn't there any more."))
      .mockRejectedValueOnce(refusal(409, "Changed by someone else."));
    render(<WhoMayConnect />);
    await screen.findByRole("radiogroup");
    fireEvent.click(radio("Chosen roles"));
    fireEvent.click(tickOf("Parts manager"));
    fireEvent.click(saveRoles());
    expect((await screen.findByRole("alert")).textContent).toContain(
      "A role isn't there any more."
    );
    fireEvent.click(saveRoles());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        WORDS.overtaken("super-admins")
      )
    );
    expect(change.mock.calls.map(([asked]) => asked.version)).toEqual([
      "change-1",
      "change-1",
    ]);
  });

  it("shows their choice after a simple one was refused", async () => {
    read
      .mockResolvedValueOnce(viewOf({ who: "default" }))
      .mockResolvedValue(viewOf(chosenRoles(PARTS), { version: "theirs" }));
    change.mockRejectedValueOnce(refusal(409, "Changed by someone else."));
    render(<WhoMayConnect />);
    await screen.findByRole("radiogroup");
    fireEvent.click(radio("Super admins only"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      WORDS.overtaken("chosen")
    );
    expect(inForce()).toEqual(["Chosen roles"]);
    expect(ticked()).toEqual(["Parts manager"]);
  });
});

describe("a new read that fails", () => {
  it("is told, and leaves ticks not saved yet where they are", async () => {
    const queryClient = createTestQueryClient();
    read
      .mockResolvedValueOnce(viewOf({ who: "default" }))
      .mockRejectedValue(new TypeError("Failed to fetch"));
    render(<WhoMayConnect />, { queryClient });
    await screen.findByRole("radiogroup");
    fireEvent.click(radio("Chosen roles"));
    fireEvent.click(tickOf("Parts manager"));
    await act(() => queryClient.refetchQueries());
    expect(await screen.findByText(WORDS.loadFailed)).toBeTruthy();
    expect(ticked()).toContain("Parts manager");

    read.mockResolvedValue(viewOf({ who: "default" }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(screen.queryByText(WORDS.loadFailed)).toBeNull()
    );
    expect(ticked()).toContain("Parts manager");
  });
});

describe("a change that wasn't confirmed", () => {
  it("says so where the setting has changed since, and claims nothing", async () => {
    read
      .mockResolvedValueOnce(viewOf({ who: "default" }))
      .mockResolvedValue(viewOf({ who: "super-admins" }, { version: "new" }));
    change.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<WhoMayConnect />);
    await screen.findByRole("radiogroup");
    fireEvent.click(radio("Super admins only"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      WORDS.unconfirmed("super-admins")
    );
  });

  it("wasn't saved where the setting is as it was, or the server refused it", async () => {
    await openAt(viewOf({ who: "default" }));
    change.mockRejectedValue(refusal(403, "You can't do that."));
    fireEvent.click(radio("Super admins only"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Not saved. You can't do that."
    );
    expect(inForce()).toEqual(["Built-in roles"]);
  });
});

describe("from the keyboard", () => {
  it("moves between the choices without choosing, ticks with Space and saves with Enter", async () => {
    const user = userEvent.setup();
    await openAt(viewOf({ who: "default" }));
    radio("Built-in roles").focus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement).toBe(radio("Super admins only"));
    await user.keyboard("{ArrowUp}");
    expect(inForce()).toEqual(["Built-in roles"]);
    expect(change).not.toHaveBeenCalled();

    await user.keyboard(" ");
    expect(inForce()).toEqual(["Chosen roles"]);
    await user.tab();
    expect(document.activeElement).toBe(tickOf("Admin"));
    // Arrow keys belong to the choices, and leave a tick alone.
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(tickOf("Admin"));
    await user.keyboard(" ");
    expect(ticked()).toEqual(["Author", "Editor", "Viewer"]);

    change.mockResolvedValue(viewOf(chosenRoles(...BUILT_IN.slice(1))));
    saveRoles().focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(change).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(document.activeElement).toBe(radio("Chosen roles"))
    );
  });
});
