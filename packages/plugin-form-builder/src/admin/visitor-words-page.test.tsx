// @vitest-environment jsdom
/**
 * The Visitor words screen: each word with where it shows and its default,
 * an empty box meaning the default, a word that drops a placeholder refused
 * beside its box, a save of the language shown, someone else's save named,
 * and a language switch that asks before dropping unsaved words.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const toastMutationResult = vi.hoisted(() => vi.fn());
vi.mock("@nextlyhq/plugin-sdk/admin", async original => ({
  ...(await original<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  toastMutationResult,
}));

import { BUILT_IN_VISITOR_WORDS } from "../utils/visitor-words";
import type {
  VisitorWordsRead,
  VisitorWordsSave,
} from "../visitor-words-contract";

import { VisitorWordsPage } from "./components/visitor-words/VisitorWordsPage";
import { WORD_GROUPS } from "./components/visitor-words/word-rows";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  toastMutationResult.mockReset();
});

const answer = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })
  );

/** One language's read, its saved words `saved`. */
function readOf(
  language: "en" | "fr",
  saved: Partial<Record<string, string>> = {},
  version: string | null = "r1"
): VisitorWordsRead {
  const shipped = BUILT_IN_VISITOR_WORDS[language] ?? BUILT_IN_VISITOR_WORDS.en;
  return {
    languages: ["en", "fr"],
    language,
    version,
    words: (Object.keys(shipped) as (keyof typeof shipped)[]).map(key => ({
      key,
      // The site's developer named the send button in code.
      fallback: key === "submit" ? "Send it" : shipped[key],
      fromCode: key === "submit",
      saved: saved[key] ?? "",
    })),
  };
}

/** How the route answers a save. */
interface Answered {
  status: number;
  body: unknown;
}

/** The admin's routes; `put` answers each save. */
function server(
  reads: Record<
    string,
    | VisitorWordsRead
    | { status: number; body: unknown }
    | (() => Promise<VisitorWordsRead>)
  >,
  put: (body: VisitorWordsSave) => Answered | Promise<Answered> = body => ({
    status: 200,
    body: {
      message: "Visitor words saved.",
      item: readOf(body.language as "en" | "fr", body.words, "r2"),
    },
  })
) {
  const saves: VisitorWordsSave[] = [];
  const fetch = vi.fn((url: string, init?: RequestInit) => {
    if (url.includes("/visitor-words")) {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as VisitorWordsSave;
        saves.push(body);
        return Promise.resolve(put(body)).then(answered =>
          answer(answered.status, answered.body)
        );
      }
      const language = new URL(url, "http://x").searchParams.get("language");
      const read = reads[language ?? "default"];
      // A read held back until the test lets it answer.
      if (typeof read === "function") {
        return read().then(held => answer(200, held));
      }
      if (read !== undefined && "status" in read) {
        return answer(read.status, read.body);
      }
      return answer(200, read);
    }
    return answer(200, {});
  });
  return { fetch, saves };
}

function screenWith(
  reads: Parameters<typeof server>[0],
  put?: Parameters<typeof server>[1]
) {
  const routes = server(reads, put);
  vi.stubGlobal("fetch", routes.fetch);
  const user = userEvent.setup();
  render(
    // No retries: the admin's own client answers a refusal at once too.
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <VisitorWordsPage />
    </QueryClientProvider>
  );
  return { user, saves: routes.saves };
}

const box = (label: string) => screen.findByRole("textbox", { name: label });

describe("the Visitor words screen", () => {
  it("names every word the plugin ships", () => {
    const listed = WORD_GROUPS.flatMap(group => group.rows.map(row => row.key));
    expect([...listed].sort()).toEqual(
      Object.keys(BUILT_IN_VISITOR_WORDS.en).sort()
    );
  });

  it("shows each word with where it shows and its default, an empty box using it", async () => {
    screenWith({ default: readOf("en") });
    const choose = await box("Dropdown's empty choice");
    expect(choose).toHaveProperty("value", "");
    expect(choose.getAttribute("placeholder")).toBe("Choose…");
    // The default and when the word shows are read with the box.
    const described = (choose.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map(id => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    expect(described).toContain("before anything is chosen");
    expect(described).toContain("Default: “Choose…”");
    // Nothing to put back while the box is empty.
    expect(
      screen
        .getByRole("button", {
          name: "Use default for Dropdown's empty choice",
        })
        .hasAttribute("disabled")
    ).toBe(true);
    // A word the developer set in code says so.
    const submit = await box("Send button");
    expect(submit.getAttribute("placeholder")).toBe("Send it");
    expect(screen.getByText("Set in code")).toBeTruthy();
    // No save while nothing changed.
    expect(
      screen
        .getByRole("button", { name: "Save changes" })
        .hasAttribute("disabled")
    ).toBe(true);
  });

  it("saves the language shown, counting its changes, and says so", async () => {
    const { user, saves } = screenWith({ default: readOf("en") });
    await user.type(await box("Dropdown's empty choice"), "Pick one…");
    expect(screen.getByText("1 word changed in English")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toMatchObject({
      language: "en",
      version: "r1",
      words: { choose: "Pick one…" },
    });
    await waitFor(() =>
      expect(toastMutationResult).toHaveBeenCalledWith(
        "Visitor words saved for English.",
        undefined
      )
    );
    // The save's answer is the new starting point: nothing left to save.
    await waitFor(() =>
      expect(screen.queryByText("1 word changed in English")).toBeNull()
    );
  });

  it("puts a word back to its default with Use default, a button", async () => {
    const { user, saves } = screenWith({
      default: readOf("en", { other: "Something else" }),
    });
    const other = await box("Other choice");
    expect(other).toHaveProperty("value", "Something else");
    await user.click(
      screen.getByRole("button", { name: "Use default for Other choice" })
    );
    expect(other).toHaveProperty("value", "");
    expect(other.getAttribute("placeholder")).toBe("Other");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]?.words.other).toBe("");
  });

  it("refuses beside the box a word that drops a placeholder", async () => {
    const { user } = screenWith({ default: readOf("en") });
    const hint = await box("Hint for a range");
    await user.type(hint, "Choose {{min} to some.");
    expect(hint.getAttribute("aria-invalid")).toBe("true");
    const described = (hint.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map(id => document.getElementById(id)?.textContent ?? "");
    expect(described).toContain("Keep {max}: it shows the most picks.");
    expect(
      screen
        .getByRole("button", { name: "Save changes" })
        .hasAttribute("disabled")
    ).toBe(true);
  });

  it("holds the words and the language still while a save is under way", async () => {
    let release: () => void = () => undefined;
    const { user } = screenWith(
      { default: readOf("en") },
      body =>
        new Promise<Answered>(resolve => {
          release = () =>
            resolve({
              status: 200,
              body: {
                message: "Visitor words saved.",
                item: readOf("en", body.words, "r2"),
              },
            });
        })
    );
    const other = await box("Other choice");
    await user.type(other, "Else");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    // Nothing typed now could be kept: the save's answer replaces the words.
    await waitFor(() => expect(other.hasAttribute("readonly")).toBe(true));
    expect(
      screen
        .getByRole("combobox", { name: "Words in English (en)" })
        .hasAttribute("disabled")
    ).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Use default for Other choice" })
        .hasAttribute("disabled")
    ).toBe(true);
    release();
    await waitFor(() => expect(other.hasAttribute("readonly")).toBe(false));
    expect(other).toHaveProperty("value", "Else");
  });

  it("says when someone else saved first, and reads the words again", async () => {
    const { user } = screenWith(
      {
        default: readOf("en"),
        en: readOf("en", { other: "Theirs" }, "r3"),
      },
      () => ({
        status: 409,
        body: {
          error: {
            code: "CONFLICT",
            message:
              "Someone else saved these words; reload to see their changes.",
          },
        },
      })
    );
    await user.type(await box("Other choice"), "Mine");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(
      await screen.findByText(
        "Someone else saved these words; reload to see their changes."
      )
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(async () =>
      expect(await box("Other choice")).toHaveProperty("value", "Theirs")
    );
  });

  it("holds the words and the language still while a reload is under way", async () => {
    let release: () => void = () => undefined;
    const { user } = screenWith(
      {
        default: readOf("en"),
        en: () =>
          new Promise<VisitorWordsRead>(resolve => {
            release = () => resolve(readOf("en", { other: "Theirs" }, "r3"));
          }),
      },
      () => ({
        status: 409,
        body: {
          error: {
            code: "CONFLICT",
            message:
              "Someone else saved these words; reload to see their changes.",
          },
        },
      })
    );
    const other = await box("Other choice");
    await user.type(other, "Mine");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await user.click(await screen.findByRole("button", { name: "Reload" }));
    // The read's answer replaces the words: nothing typed now could be kept,
    // and no other language can be opened under it.
    await waitFor(() => expect(other.hasAttribute("readonly")).toBe(true));
    expect(
      screen
        .getByRole("combobox", { name: "Words in English (en)" })
        .hasAttribute("disabled")
    ).toBe(true);
    release();
    await waitFor(() => expect(other).toHaveProperty("value", "Theirs"));
    expect(other.hasAttribute("readonly")).toBe(false);
  });

  it("asks before a language switch drops unsaved words, and keeps them when told to", async () => {
    const { user } = screenWith({
      default: readOf("en"),
      fr: readOf("fr", { choose: "Faites votre choix…" }),
    });
    await user.type(await box("Other choice"), "Else");
    await user.click(
      screen.getByRole("combobox", { name: "Words in English (en)" })
    );
    await user.click(
      await screen.findByRole("option", { name: "French (fr)" })
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Discard your changes to the English words?")
    ).toBeTruthy();
    // Escape keeps the work.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await box("Other choice")).toHaveProperty("value", "Else");
    // Asked again, Discard changes goes to French.
    await user.click(
      screen.getByRole("combobox", { name: "Words in English (en)" })
    );
    await user.click(
      await screen.findByRole("option", { name: "French (fr)" })
    );
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Discard changes",
      })
    );
    expect(await box("Dropdown's empty choice")).toHaveProperty(
      "value",
      "Faites votre choix…"
    );
  });

  it("asks before a link inside the admin leaves unsaved words", async () => {
    window.history.pushState(null, "", "/admin/plugins/forms/visitor-words");
    const { user } = screenWith({ default: readOf("en") });
    await user.type(await box("Other choice"), "Else");
    // A sidebar link moves the way the admin's own router does.
    window.history.pushState(null, "", "/admin/collections/posts");
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(window.location.pathname).toBe("/admin/plugins/forms/visitor-words");
  });

  it("says plainly when the person may not change the words", async () => {
    screenWith({
      default: {
        status: 403,
        body: { error: { code: "FORBIDDEN", message: "Forbidden." } },
      },
    });
    expect(
      await screen.findByText(
        "You can't change the words visitors see on forms."
      )
    ).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
