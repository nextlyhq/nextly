// @vitest-environment jsdom

/**
 * The Instructions page: the brand voice's counter, which counts as the
 * server does (code points, as stored) and says by how much to shorten past
 * 2,000; the protected terms, checked by the server's own rule; the
 * instructions for collections and fields, added, edited and removed in one
 * form; the never-send list beside the three items always left out; and one
 * Save changes that sends only the parts that changed, each to its own
 * route, says a refusal beside its part and keeps what saved. The brand
 * voice's history, with an older version restored. In both modes' tokens.
 */
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  usePluginRoute: vi.fn(),
  writePluginRoute: vi.fn(),
  toastMutationResult: vi.fn(),
  // The guard asks before leaving; here it shows whether it would.
  LeaveGuard: ({
    isDirty,
    children,
  }: {
    isDirty: boolean;
    children: ReactNode;
  }) => <div data-leave-guard={isDirty ? "asks" : "quiet"}>{children}</div>,
}));

import {
  toastMutationResult,
  usePluginRoute,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";

import type {
  ContentView,
  InstructionHistoryAnswer,
  InstructionsAnswer,
  NeverSendAnswer,
} from "../contract";

import { expectThemeColours, MODES, renderIn } from "./__tests__/theme";
import { AIInstructionsPage } from "./InstructionsPage";

const read = vi.mocked(usePluginRoute);
/** Each read asked for again, by its path. */
const refetched: string[] = [];
const write = vi.mocked(writePluginRoute);
const toast = vi.mocked(toastMutationResult);

const VOICE = "Warm, plain and brief.";

const CONTENT: ContentView = {
  types: [
    {
      slug: "menu-items",
      label: "Menu items",
      kind: "collection",
      fields: ["name", "supplierCost"],
    },
    {
      slug: "posts",
      label: "Blog posts",
      kind: "collection",
      fields: ["title", "excerpt"],
    },
    { slug: "contact", label: "Contact", kind: "single", fields: ["phone"] },
  ],
};

const HISTORY: InstructionHistoryAnswer = {
  items: [
    { version: 3, savedBy: "u1", savedAt: "2026-12-20T10:12:00.000Z" },
    { version: 2, savedBy: "u1", savedAt: "2026-11-12T09:00:00.000Z" },
    { version: 1, savedBy: null, savedAt: "2026-11-01T09:00:00.000Z" },
  ],
};

const OLDER_VERSION = {
  version: 2,
  savedBy: "u1",
  savedAt: "2026-11-12T09:00:00.000Z",
  text: "An older voice.",
  terms: null,
};

function answers(
  options: {
    instructions?: Partial<InstructionsAnswer>;
    neverSend?: NeverSendAnswer["fields"];
    neverSendFails?: boolean;
    /** A version's cached answer, still being read again. */
    versionStale?: boolean;
    /** The site's collections not yet read. */
    contentPending?: boolean;
  } = {}
): void {
  const instructions: InstructionsAnswer = {
    access: "all",
    brandVoice: VOICE,
    protectedTerms: ["Harbor Café", "Flat white"],
    instructions: [
      {
        collection: "menu-items",
        field: null,
        text: "Name dishes exactly as the menu does.",
      },
    ],
    ...options.instructions,
  };
  const neverSend: NeverSendAnswer = {
    fields: options.neverSend ?? [{ collection: "contact", field: "phone" }],
  };
  // Each route's answer, by the start of its path: a list read in order, so
  // the brand voice's history is found before any other part's.
  const routes: [string, unknown][] = [
    ["/instructions/history?part=brand-voice", HISTORY],
    ["/instructions/history", { items: [] }],
    ["/instructions/version", OLDER_VERSION],
    ["/instructions", instructions],
    [
      "/never-send",
      options.neverSendFails === true
        ? new Error("The never-send list can’t be read.")
        : neverSend,
    ],
    [
      "/admin-view/content",
      options.contentPending === true ? undefined : CONTENT,
    ],
    ["/admin-view/people", { people: { u1: "Ada Lovelace" } }],
  ];
  read.mockImplementation(({ path, enabled }) => {
    const found = routes.find(([start]) => path.startsWith(start));
    const answer = enabled === false ? undefined : found?.[1];
    const failed = answer instanceof Error;
    return {
      data: failed ? undefined : answer,
      pending: answer === undefined && !failed,
      error: failed ? answer : null,
      // A new function on every render, as the admin's own read hands back.
      refetch: () => {
        refetched.push(path);
      },
      fetching:
        options.versionStale === true &&
        path.startsWith("/instructions/version"),
    } as unknown as ReturnType<typeof usePluginRoute>;
  });
}

/** The writes sent, as method, path and body. */
function sent(): { method: unknown; path: unknown; body: unknown }[] {
  return write.mock.calls.map(([call]) => ({
    method: call.method,
    path: call.path,
    body: call.body,
  }));
}

const voiceBox = () =>
  screen.getByRole("textbox", { name: "Brand voice" }) as HTMLTextAreaElement;

const saveChanges = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  });
};

beforeEach(() => {
  refetched.length = 0;
  read.mockReset();
  write.mockReset();
  toast.mockReset();
  write.mockResolvedValue({});
});

describe("the brand voice's counter", () => {
  it("counts the text as typed and says by how much it is over 2,000", () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    expect(screen.getByText(`${VOICE.length} / 2,000`)).toBeTruthy();
    fireEvent.change(voiceBox(), { target: { value: "a".repeat(2_001) } });
    const counter = screen.getByText("2,001 / 2,000 · shorten it by 1");
    // Tied to the box, which is marked invalid past the limit.
    expect(voiceBox().getAttribute("aria-describedby")).toContain(counter.id);
    expect(voiceBox().getAttribute("aria-invalid")).toBe("true");
    expect(
      screen.getByText("Brand voice is over 2,000 characters.")
    ).toBeTruthy();
    fireEvent.change(voiceBox(), { target: { value: "a".repeat(2_000) } });
    expect(screen.getByText("2,000 / 2,000")).toBeTruthy();
    expect(voiceBox().getAttribute("aria-invalid")).toBeNull();
  });

  it("counts as the server does: an emoji is one character, and the ends' spaces are not kept", () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    // 2,000 emoji are 4,000 UTF-16 units, and fit.
    fireEvent.change(voiceBox(), {
      target: { value: `  ${"😀".repeat(2_000)}  ` },
    });
    expect(screen.getByText("2,000 / 2,000")).toBeTruthy();
    expect(voiceBox().getAttribute("aria-invalid")).toBeNull();
  });

  it("refuses to save a brand voice over 2,000 characters, sending nothing", async () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    fireEvent.change(voiceBox(), { target: { value: "a".repeat(2_001) } });
    await saveChanges();
    expect(write).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe(
      "Brand voice can be at most 2,000 characters. Shorten it by 1."
    );
    expect(document.activeElement).toBe(voiceBox());
    expect(
      screen.getByText("Not saved: the brand voice is over 2,000 characters.")
    ).toBeTruthy();
  });
});

describe("saving", () => {
  it("sends only the brand voice when only it changed, then says it is saved", async () => {
    answers();
    const { container } = renderIn("light", <AIInstructionsPage />);
    expect(
      container
        .querySelector("[data-leave-guard]")
        ?.getAttribute("data-leave-guard")
    ).toBe("quiet");
    fireEvent.change(voiceBox(), { target: { value: "Short and kind." } });
    expect(screen.getByText("You have unsaved changes")).toBeTruthy();
    expect(
      container
        .querySelector("[data-leave-guard]")
        ?.getAttribute("data-leave-guard")
    ).toBe("asks");
    await saveChanges();
    expect(sent()).toEqual([
      {
        method: "PUT",
        path: "/instructions/brand-voice",
        body: { text: "Short and kind." },
      },
    ]);
    expect(toast).toHaveBeenCalledWith(
      "Instructions saved. Kept as a new version in their history. Recorded in the activity log.",
      undefined
    );
  });

  it("calls nothing unsaved once saved, while the parts are still being read again", async () => {
    answers();
    const { container } = renderIn("light", <AIInstructionsPage />);
    fireEvent.change(voiceBox(), { target: { value: "Short and kind." } });
    fireEvent.click(screen.getByRole("button", { name: "Remove Flat white" }));
    await saveChanges();
    expect(write).toHaveBeenCalledTimes(2);
    // The reads still answer as before the save: what saved is kept as saved.
    expect(screen.queryByText("You have unsaved changes")).toBeNull();
    expect(
      container
        .querySelector("[data-leave-guard]")
        ?.getAttribute("data-leave-guard")
    ).toBe("quiet");
    expect(voiceBox().value).toBe("Short and kind.");
    write.mockClear();
    await saveChanges();
    expect(write).not.toHaveBeenCalled();
    expect(
      screen.getByText("Nothing has changed since the last save.")
    ).toBeTruthy();
  });

  it("shows what another manager saved to a part left untouched, rather than undo it on the next save", async () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    fireEvent.change(voiceBox(), { target: { value: "Short and kind." } });
    // Meanwhile another manager adds a never-send field and changes the
    // terms; the reads asked for after this save bring both.
    write.mockImplementation(() => {
      answers({
        instructions: {
          brandVoice: "Short and kind.",
          protectedTerms: ["Harbor Café", "Flat white", "Night Shift"],
        },
        neverSend: [
          { collection: "contact", field: "phone" },
          { collection: "posts", field: "excerpt" },
        ],
      });
      return Promise.resolve({});
    });
    await saveChanges();
    expect(sent().map(each => each.path)).toEqual([
      "/instructions/brand-voice",
    ]);
    const listed = screen.getByRole("list", {
      name: "Also left out on this site",
    });
    expect(within(listed).getByText("Blog posts › Excerpt")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Remove Night Shift" })
    ).toBeTruthy();
    expect(screen.queryByText("You have unsaved changes")).toBeNull();
    write.mockClear();
    await saveChanges();
    expect(write).not.toHaveBeenCalled();
  });

  it("merges a list edited here with a fresh read item by item, keeping what was edited here", async () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Flat white" }));
    fireEvent.change(voiceBox(), { target: { value: "Short and kind." } });
    // The terms are refused, while someone else's new term reaches the next read.
    write.mockImplementation(({ path }) => {
      answers({
        instructions: {
          brandVoice: "Short and kind.",
          protectedTerms: ["Harbor Café", "Flat white", "Night Shift"],
        },
      });
      return path === "/instructions/protected-terms"
        ? Promise.reject(new Error("The terms couldn’t be saved."))
        : Promise.resolve({});
    });
    await saveChanges();
    // Flat white stays removed, as edited here; Night Shift is shown.
    expect(
      screen.queryByRole("button", { name: "Remove Flat white" })
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Remove Night Shift" })
    ).toBeTruthy();
    write.mockClear();
    write.mockResolvedValue({});
    await saveChanges();
    expect(sent()).toEqual([
      {
        method: "PUT",
        path: "/instructions/protected-terms",
        body: { terms: ["Harbor Café", "Night Shift"] },
      },
    ]);
  });

  it("merges the instructions by target: saving one edited here never undoes another changed elsewhere", async () => {
    const both = [
      {
        collection: "menu-items",
        field: null,
        text: "Name dishes exactly as the menu does.",
      },
      { collection: "posts", field: "excerpt", text: "One sentence." },
    ];
    answers({ instructions: { instructions: both } });
    renderIn("light", <AIInstructionsPage />);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Edit the instruction for Menu items",
      })
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Instruction" }), {
      target: { value: "Never change a price." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Update instruction" }));
    // Its save is refused; meanwhile another manager changes the excerpt's.
    write.mockImplementation(() => {
      answers({
        instructions: {
          instructions: [
            both[0] as (typeof both)[number],
            {
              collection: "posts",
              field: "excerpt",
              text: "Changed elsewhere.",
            },
          ],
        },
      });
      return Promise.reject(new Error("Not now."));
    });
    await saveChanges();
    expect(screen.getByText("Changed elsewhere.")).toBeTruthy();
    write.mockClear();
    write.mockResolvedValue({});
    await saveChanges();
    expect(sent()).toEqual([
      {
        method: "PUT",
        path: "/instructions/item",
        body: { collection: "menu-items", text: "Never change a price." },
      },
    ]);
  });

  it("keeps the writes that were taken when another instruction's is refused, so a retry sends what is still owed", async () => {
    const both = [
      {
        collection: "menu-items",
        field: null,
        text: "Name dishes exactly as the menu does.",
      },
      { collection: "posts", field: "excerpt", text: "One sentence." },
    ];
    answers({ instructions: { instructions: both } });
    renderIn("light", <AIInstructionsPage />);
    // Remove Menu items, and change the excerpt's instruction.
    fireEvent.click(
      screen.getByRole("button", {
        name: "Edit the instruction for Menu items",
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove instruction" }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Edit the instruction for Blog posts › Excerpt",
      })
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Instruction" }), {
      target: { value: "Two sentences." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Update instruction" }));
    // The removal is taken, the save refused; the reads stay as they were.
    write.mockImplementation(({ method }) =>
      method === "DELETE"
        ? Promise.resolve({})
        : Promise.reject(new Error("Not now."))
    );
    await saveChanges();
    // Menu items is added back with its old text: it is gone on the server.
    fireEvent.click(screen.getByRole("button", { name: "Add instruction" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Instruction" }), {
      target: { value: "Name dishes exactly as the menu does." },
    });
    const rules = screen.getByRole("region", {
      name: "Instructions for collections and fields",
    });
    fireEvent.click(
      within(rules).getByRole("button", { name: "Add instruction" })
    );
    write.mockClear();
    write.mockResolvedValue({});
    await saveChanges();
    expect(sent()).toEqual([
      {
        method: "PUT",
        path: "/instructions/item",
        body: { collection: "posts", field: "excerpt", text: "Two sentences." },
      },
      {
        method: "PUT",
        path: "/instructions/item",
        body: {
          collection: "menu-items",
          text: "Name dishes exactly as the menu does.",
        },
      },
    ]);
  });

  it("sends nothing for spaces added at the ends, which the server doesn't keep", async () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    fireEvent.change(voiceBox(), { target: { value: `  ${VOICE}\n` } });
    await saveChanges();
    expect(write).not.toHaveBeenCalled();
  });

  it("says a part's refusal beside it, and keeps what the other parts saved", async () => {
    answers();
    write.mockImplementation(({ path }) =>
      path === "/never-send"
        ? Promise.reject(
            new Error(
              '"Contact" has no field "phone", so nothing would be held back.'
            )
          )
        : Promise.resolve({})
    );
    renderIn("light", <AIInstructionsPage />);
    fireEvent.change(voiceBox(), { target: { value: "Short and kind." } });
    fireEvent.click(screen.getByRole("button", { name: "Add field" }));
    await saveChanges();
    expect(sent().map(each => each.path)).toEqual([
      "/instructions/brand-voice",
      "/never-send",
    ]);
    const never = screen.getByRole("region", { name: "What AI never sees" });
    expect(within(never).getByRole("alert").textContent).toContain(
      "has no field"
    );
    expect(
      within(
        screen.getByRole("region", { name: "What AI is told" })
      ).queryByRole("alert")
    ).toBeNull();
    expect(toast).not.toHaveBeenCalled();
    expect(
      screen.getByText("Some changes weren’t saved. Each part says why.")
    ).toBeTruthy();
  });
});

describe("a brand voice over the limit beside other changes", () => {
  it("is refused beside it, and the other parts are still sent", async () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    fireEvent.change(voiceBox(), { target: { value: "a".repeat(2_001) } });
    fireEvent.click(screen.getByRole("button", { name: "Remove Flat white" }));
    await saveChanges();
    expect(sent()).toEqual([
      {
        method: "PUT",
        path: "/instructions/protected-terms",
        body: { terms: ["Harbor Café"] },
      },
    ]);
    const told = screen.getByRole("region", { name: "What AI is told" });
    expect(within(told).getByRole("alert").textContent).toBe(
      "Brand voice can be at most 2,000 characters. Shorten it by 1."
    );
    expect(document.activeElement).toBe(voiceBox());
    expect(
      screen.getByText("Some changes weren’t saved. Each part says why.")
    ).toBeTruthy();
  });
});

describe("the protected terms", () => {
  it("adds a term and saves the whole list, and removes one by its button", async () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    const box = screen.getByRole("textbox", { name: "Add a protected term" });
    fireEvent.change(box, { target: { value: " Harbor Roast " } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Remove Flat white" }));
    expect(document.activeElement).toBe(box);
    await saveChanges();
    expect(sent()).toEqual([
      {
        method: "PUT",
        path: "/instructions/protected-terms",
        body: { terms: ["Harbor Café", "Harbor Roast"] },
      },
    ]);
  });

  it("asks before leaving while a term is typed but not yet added", () => {
    answers();
    const { container } = renderIn("light", <AIInstructionsPage />);
    const guard = () =>
      container
        .querySelector("[data-leave-guard]")
        ?.getAttribute("data-leave-guard");
    const box = screen.getByRole("textbox", { name: "Add a protected term" });
    fireEvent.change(box, { target: { value: "   " } });
    expect(guard()).toBe("quiet");
    fireEvent.change(box, { target: { value: "Night Shift" } });
    expect(guard()).toBe("asks");
    fireEvent.change(box, { target: { value: "" } });
    expect(guard()).toBe("quiet");
  });

  it("refuses a term listed already, in the server's words, adding nothing", () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    const box = screen.getByRole("textbox", { name: "Add a protected term" });
    fireEvent.change(box, { target: { value: "harbor café" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByRole("alert").textContent).toBe(
      'The protected term "harbor café" is listed twice.'
    );
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByText("You have unsaved changes")).toBeNull();
  });

  it("says the server's refusal of the terms beside them", async () => {
    answers();
    write.mockRejectedValue(
      new Error("The protected terms can be at most 2,000 characters together.")
    );
    renderIn("light", <AIInstructionsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Flat white" }));
    await saveChanges();
    expect(screen.getByRole("alert").textContent).toContain(
      "The protected terms can be at most 2,000 characters together."
    );
  });
});

describe("the instructions for collections and fields", () => {
  it("adds an instruction for a field, counted as it is typed, and saves it to its route", async () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Add instruction" }));
    const target = screen.getByRole("combobox", { name: "For" });
    // The form opens on its first control, and offers no target that has one.
    expect(document.activeElement).toBe(target);
    const offered = within(target)
      .getAllByRole("option")
      .map(option => option.textContent);
    expect(offered).not.toContain("Menu items");
    expect(offered).toContain("Blog posts › Excerpt");
    fireEvent.change(target, {
      target: { value: JSON.stringify(["posts", "excerpt"]) },
    });
    const text = screen.getByRole("textbox", { name: "Instruction" });
    fireEvent.change(text, { target: { value: "One sentence." } });
    expect(screen.getByText("13 / 2,000")).toBeTruthy();
    fireEvent.click(
      within(text.closest("div.grid.gap-3") as HTMLElement).getByRole(
        "button",
        {
          name: "Add instruction",
        }
      )
    );
    const rules = screen.getByRole("region", {
      name: "Instructions for collections and fields",
    });
    // The form closes, and the new instruction is a row of the list.
    expect(within(rules).queryByRole("combobox", { name: "For" })).toBeNull();
    expect(
      within(rules).getByRole("button", {
        name: "Edit the instruction for Blog posts › Excerpt",
      })
    ).toBeTruthy();
    await saveChanges();
    expect(sent()).toEqual([
      {
        method: "PUT",
        path: "/instructions/item",
        body: { collection: "posts", field: "excerpt", text: "One sentence." },
      },
    ]);
  });

  it("asks before leaving while the open form holds text not yet added", () => {
    answers();
    const { container } = renderIn("light", <AIInstructionsPage />);
    const guard = () =>
      container
        .querySelector("[data-leave-guard]")
        ?.getAttribute("data-leave-guard");
    fireEvent.click(screen.getByRole("button", { name: "Add instruction" }));
    expect(guard()).toBe("quiet");
    fireEvent.change(screen.getByRole("textbox", { name: "Instruction" }), {
      target: { value: "One sentence." },
    });
    expect(guard()).toBe("asks");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(guard()).toBe("quiet");
    // Editing: the text it opened with is nothing new; a change is.
    fireEvent.click(
      screen.getByRole("button", {
        name: "Edit the instruction for Menu items",
      })
    );
    expect(guard()).toBe("quiet");
    fireEvent.change(screen.getByRole("textbox", { name: "Instruction" }), {
      target: { value: "Never change a price." },
    });
    expect(guard()).toBe("asks");
  });

  it("keeps a form holding typed text open when another is asked for, saying so", () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Add instruction" }));
    const text = screen.getByRole("textbox", { name: "Instruction" });
    fireEvent.change(text, { target: { value: "One sentence." } });
    fireEvent.click(
      screen.getByRole("button", {
        name: "Edit the instruction for Menu items",
      })
    );
    // Still the add form, its text kept, with focus back in it.
    const kept = screen.getByRole("textbox", {
      name: "Instruction",
    }) as HTMLTextAreaElement;
    expect(kept.value).toBe("One sentence.");
    expect(screen.getByRole("combobox", { name: "For" })).toBeTruthy();
    expect(document.activeElement).toBe(kept);
    expect(
      screen.getByText("Finish this instruction first, or cancel it.")
    ).toBeTruthy();
    // With nothing typed, Edit opens the other form at once.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Edit the instruction for Menu items",
      })
    );
    const editing = screen.getByRole("textbox", {
      name: "Instruction",
    }) as HTMLTextAreaElement;
    expect(editing.value).toBe("Name dishes exactly as the menu does.");
    expect(
      screen.queryByText("Finish this instruction first, or cancel it.")
    ).toBeNull();
    // An edit holding a change keeps Add instruction from replacing it.
    fireEvent.change(editing, { target: { value: "Never change a price." } });
    fireEvent.click(screen.getByRole("button", { name: "Add instruction" }));
    expect(
      (
        screen.getByRole("textbox", {
          name: "Instruction",
        }) as HTMLTextAreaElement
      ).value
    ).toBe("Never change a price.");
    expect(
      screen.getByRole("button", { name: "Remove instruction" })
    ).toBeTruthy();
  });

  it("keeps an edit form, and what is typed in it, when a fresh read no longer has its instruction", async () => {
    const both = [
      {
        collection: "menu-items",
        field: null,
        text: "Name dishes exactly as the menu does.",
      },
      { collection: "posts", field: "excerpt", text: "One sentence." },
    ];
    answers({ instructions: { instructions: both } });
    renderIn("light", <AIInstructionsPage />);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Edit the instruction for Blog posts › Excerpt",
      })
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Instruction" }), {
      target: { value: "Two sentences." },
    });
    // Another manager removes it; a save of the brand voice reads it again.
    fireEvent.change(voiceBox(), { target: { value: "Short and kind." } });
    write.mockImplementation(() => {
      answers({
        instructions: {
          brandVoice: "Short and kind.",
          instructions: [both[0] as (typeof both)[number]],
        },
      });
      return Promise.resolve({});
    });
    await saveChanges();
    expect(
      (
        screen.getByRole("textbox", {
          name: "Instruction",
        }) as HTMLTextAreaElement
      ).value
    ).toBe("Two sentences.");
    expect(
      screen.getByText(
        "This instruction was removed while you were editing it. Update instruction adds it back."
      )
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Update instruction" }));
    write.mockClear();
    write.mockResolvedValue({});
    await saveChanges();
    expect(sent()).toEqual([
      {
        method: "PUT",
        path: "/instructions/item",
        body: { collection: "posts", field: "excerpt", text: "Two sentences." },
      },
    ]);
  });

  it("keeps the target shown when a fresh read takes it, and says so rather than add the text elsewhere", async () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Add instruction" }));
    const shown = (
      screen.getByRole("combobox", { name: "For" }) as HTMLSelectElement
    ).selectedOptions[0]?.textContent;
    expect(shown).toBe("Menu items › Name");
    fireEvent.change(screen.getByRole("textbox", { name: "Instruction" }), {
      target: { value: "One sentence." },
    });
    // Another manager adds one for that field; a brand-voice save reads it.
    fireEvent.change(voiceBox(), { target: { value: "Short and kind." } });
    write.mockImplementation(() => {
      answers({
        instructions: {
          brandVoice: "Short and kind.",
          instructions: [
            {
              collection: "menu-items",
              field: null,
              text: "Name dishes exactly as the menu does.",
            },
            { collection: "menu-items", field: "name", text: "Theirs." },
          ],
        },
      });
      return Promise.resolve({});
    });
    await saveChanges();
    const picker = screen.getByRole("combobox", {
      name: "For",
    }) as HTMLSelectElement;
    expect(picker.selectedOptions[0]?.textContent).toBe("Menu items › Name");
    const rules = screen.getByRole("region", {
      name: "Instructions for collections and fields",
    });
    fireEvent.click(
      within(rules).getByRole("button", { name: "Add instruction" })
    );
    expect(within(rules).getByRole("alert").textContent).toBe(
      "An instruction for Menu items › Name was added meanwhile. Choose another, or cancel and edit that one."
    );
    expect(screen.getByText("Theirs.")).toBeTruthy();
    expect(screen.queryByText("You have unsaved changes")).toBeNull();
  });

  it("says the site's collections are still being read, rather than that none is left", () => {
    answers({ contentPending: true });
    renderIn("light", <AIInstructionsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Add instruction" }));
    const target = screen.getByRole("combobox", { name: "For" });
    expect(target.textContent).toBe(
      "Reading the site’s collections and fields…"
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Instruction" }), {
      target: { value: "One sentence." },
    });
    const rules = screen.getByRole("region", {
      name: "Instructions for collections and fields",
    });
    fireEvent.click(
      within(rules).getByRole("button", { name: "Add instruction" })
    );
    expect(within(rules).getByRole("alert").textContent).toBe(
      "The site’s collections and fields are still being read."
    );
    expect(
      screen.getByRole("combobox", { name: "A field to never send" })
        .textContent
    ).toBe("Reading the site’s fields…");
  });

  it("refuses an instruction over 2,000 characters, or an empty one, in the server's words", () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Add instruction" }));
    const form = screen
      .getByRole("combobox", { name: "For" })
      .closest("div.grid.gap-3") as HTMLElement;
    const add = within(form).getByRole("button", { name: "Add instruction" });
    fireEvent.click(add);
    expect(within(form).getByRole("alert").textContent).toBe(
      "An instruction can't be empty. Remove it instead."
    );
    const text = within(form).getByRole("textbox", { name: "Instruction" });
    fireEvent.change(text, { target: { value: "b".repeat(2_002) } });
    expect(
      within(form).getByText("2,002 / 2,000 · shorten it by 2")
    ).toBeTruthy();
    fireEvent.click(add);
    expect(within(form).getByRole("alert").textContent).toBe(
      "An instruction can be at most 2,000 characters. Shorten it by 2."
    );
    expect(document.activeElement).toBe(text);
    expect(screen.queryByText("You have unsaved changes")).toBeNull();
  });

  it("edits an instruction in place and saves its new text", async () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Edit the instruction for Menu items",
      })
    );
    const text = screen.getByRole("textbox", { name: "Instruction" });
    expect((text as HTMLTextAreaElement).value).toBe(
      "Name dishes exactly as the menu does."
    );
    expect(document.activeElement).toBe(text);
    fireEvent.change(text, { target: { value: "Never change a price." } });
    fireEvent.click(screen.getByRole("button", { name: "Update instruction" }));
    await saveChanges();
    expect(sent()).toEqual([
      {
        method: "PUT",
        path: "/instructions/item",
        body: { collection: "menu-items", text: "Never change a price." },
      },
    ]);
  });

  it("removes an instruction from the edit form, sent as a removal on save", async () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Edit the instruction for Menu items",
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove instruction" }));
    expect(
      screen.queryByRole("button", {
        name: "Edit the instruction for Menu items",
      })
    ).toBeNull();
    await saveChanges();
    expect(sent()).toEqual([
      {
        method: "DELETE",
        path: "/instructions/item?collection=menu-items",
        body: undefined,
      },
    ]);
  });

  it("says a refused instruction beside the list, naming it", async () => {
    answers();
    write.mockRejectedValue(new Error('"posts" has no field named "excerpt".'));
    renderIn("light", <AIInstructionsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Add instruction" }));
    fireEvent.change(screen.getByRole("combobox", { name: "For" }), {
      target: { value: JSON.stringify(["posts", "excerpt"]) },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Instruction" }), {
      target: { value: "One sentence." },
    });
    const form = screen
      .getByRole("combobox", { name: "For" })
      .closest("div.grid.gap-3") as HTMLElement;
    fireEvent.click(
      within(form).getByRole("button", { name: "Add instruction" })
    );
    await saveChanges();
    const rules = screen.getByRole("region", {
      name: "Instructions for collections and fields",
    });
    expect(within(rules).getByRole("alert").textContent).toBe(
      'The instruction for Blog posts › Excerpt: "posts" has no field named "excerpt".'
    );
  });
});

describe("the never-send list", () => {
  it("shows the three items always left out, fixed, and nothing it doesn't hold back", () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    const fixed = screen.getByRole("list", { name: "Always left out" });
    expect(
      within(fixed)
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual([
      "Passwords, keys and tokens, always left out",
      "People’s email addresses, always left out",
      "Form submissions, always left out",
    ]);
    expect(within(fixed).queryAllByRole("button")).toEqual([]);
    expect(screen.queryByText(/marked personal/)).toBeNull();
  });

  it("adds a field from the site's own, and sends one again by its button, saving the whole list", async () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    const listed = screen.getByRole("list", {
      name: "Also left out on this site",
    });
    expect(within(listed).getByText("Contact › Phone")).toBeTruthy();
    const picker = screen.getByRole("combobox", {
      name: "A field to never send",
    });
    // A field listed already isn't offered again.
    expect(
      within(picker)
        .getAllByRole("option")
        .map(option => option.textContent)
    ).not.toContain("Contact › Phone");
    fireEvent.change(picker, {
      target: { value: JSON.stringify(["menu-items", "supplierCost"]) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add field" }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Send Contact › Phone again when a task asks",
      })
    );
    expect(document.activeElement).toBe(picker);
    await saveChanges();
    expect(sent()).toEqual([
      {
        method: "PUT",
        path: "/never-send",
        body: { fields: [{ collection: "menu-items", field: "supplierCost" }] },
      },
    ]);
  });

  it("says when the list can't be read, offers to read it again, and never saves a list it hasn't read", async () => {
    answers({ neverSendFails: true });
    renderIn("light", <AIInstructionsPage />);
    expect(screen.getByText("The never-send list can’t be read.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(
      screen.queryByRole("combobox", { name: "A field to never send" })
    ).toBeNull();
    fireEvent.change(voiceBox(), { target: { value: "Short and kind." } });
    await saveChanges();
    expect(sent().map(each => each.path)).toEqual([
      "/instructions/brand-voice",
    ]);
  });
});

describe("the brand voice's history", () => {
  it("lists the versions with who saved each, and restores an older one into the box", async () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    const button = screen.getByRole("button", { name: "History (3)" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const list = document.getElementById(
      button.getAttribute("aria-controls") ?? ""
    ) as HTMLElement;
    const items = within(list).getAllByRole("listitem");
    expect(items[0]?.textContent).toContain("Ada Lovelace · this version");
    expect(items[2]?.textContent).toContain("the site · first version");
    fireEvent.click(
      within(items[1] as HTMLElement).getByRole("button", {
        name: /View the version of/,
      })
    );
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("An older voice.")).toBeTruthy();
    expect(within(dialog).getByText(VOICE)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(voiceBox().value).toBe("An older voice.");
    await saveChanges();
    expect(sent()).toEqual([
      {
        method: "PUT",
        path: "/instructions/brand-voice",
        body: { text: "An older voice." },
      },
    ]);
  });
});

describe("an older version", () => {
  it("is read afresh each time it opens, and never restored from an answer still being read again", () => {
    answers({ versionStale: true });
    renderIn("light", <AIInstructionsPage />);
    // Found first: the page behind an open dialog leaves the accessibility tree.
    const box = voiceBox();
    fireEvent.click(screen.getByRole("button", { name: "History (3)" }));
    fireEvent.click(
      screen.getAllByRole("button", {
        name: /View the version of/,
      })[0] as HTMLElement
    );
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        path: expect.stringMatching(/^\/instructions\/version\?/) as unknown,
        staleTime: 0,
      })
    );
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByText("An older voice.")).toBeNull();
    expect(within(dialog).getByText("Reading…")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Restore" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(box.value).toBe(VOICE);
  });
});

describe("the brand voice's history after a save", () => {
  it("is read again once for each save, not on every later draw", async () => {
    answers();
    renderIn("light", <AIInstructionsPage />);
    const historyReads = () =>
      refetched.filter(path =>
        path.startsWith("/instructions/history?part=brand-voice")
      ).length;
    expect(historyReads()).toBe(0);
    fireEvent.change(voiceBox(), { target: { value: "Short and kind." } });
    await saveChanges();
    expect(historyReads()).toBe(1);
    // Later draws, each handing the history a new refetch, ask nothing more.
    for (const value of ["Short.", "Short and", "Short and warm."]) {
      fireEvent.change(voiceBox(), { target: { value } });
    }
    expect(historyReads()).toBe(1);
    await saveChanges();
    expect(historyReads()).toBe(2);
  });
});

describe("the page in both modes", () => {
  it.each(MODES)("takes every colour from the theme's tokens in %s", mode => {
    answers();
    const { container } = renderIn(mode, <AIInstructionsPage />);
    fireEvent.click(screen.getByRole("button", { name: "Add instruction" }));
    expect(
      screen.getByRole("heading", { level: 1, name: "AI instructions" })
    ).toBeTruthy();
    expectThemeColours(container);
  });
});
