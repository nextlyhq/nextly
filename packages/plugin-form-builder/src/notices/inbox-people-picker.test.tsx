// @vitest-environment jsdom

/**
 * The people picker for a form's Inbox setting: it names the people already
 * chosen through `?ids=`, finds people to add through `?q=`, adds and removes
 * by id, stops adding at the most a form can tell, and turns read-only when
 * the people route refuses.
 *
 * Run against a stubbed `fetch` that answers as the route does, so a request
 * the picker builds wrongly finds nobody here.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { INBOX_RECIPIENTS_MAX } from "../utils/form-settings";

import type { InboxPerson } from "./inbox-people-route";
import {
  INBOX_PEOPLE_FAILED,
  INBOX_PEOPLE_READ_ONLY,
  INBOX_PEOPLE_URL,
  InboxPeoplePicker,
} from "./inbox-people-picker";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/** The site's active users, as a search answers them. */
const PEOPLE: InboxPerson[] = [
  { id: "u1", name: "Ada Lovelace", email: "ada@example.com" },
  { id: "u2", name: null, email: "grace@example.com" },
  { id: "u3", name: "Alan Turing", email: "alan@example.com" },
];

/**
 * The people route: `?q=` matches names and emails, `?ids=` names the ids it
 * still knows without their email, and `status` overrides both.
 */
function server(people: readonly InboxPerson[] = PEOPLE, status?: number) {
  const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
    if (status !== undefined) {
      return Promise.resolve(
        answer(status, { error: { code: "FORBIDDEN", message: "No" } })
      );
    }
    const params = new URL(url, "http://localhost").searchParams;
    const ids = params.get("ids");
    if (ids !== null) {
      const wanted = ids.split(",");
      const items = people
        .filter(person => wanted.includes(person.id))
        .map(person => ({ ...person, email: null }));
      return Promise.resolve(answer(200, { items, meta: {} }));
    }
    const text = (params.get("q") ?? "").toLowerCase();
    const items = people
      .filter(
        person =>
          (person.name ?? "").toLowerCase().includes(text) ||
          (person.email ?? "").toLowerCase().includes(text)
      )
      .slice(0, 20);
    return Promise.resolve(answer(200, { items, meta: {} }));
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** The URLs the picker requested, in order. */
const requested = (fetchMock: ReturnType<typeof server>) =>
  fetchMock.mock.calls.map(([url]) => url);

function picker(value: string[]) {
  const onChange = vi.fn<(ids: string[]) => void>();
  render(
    <InboxPeoplePicker id="inbox-people" value={value} onChange={onChange} />
  );
  return { onChange, user: userEvent.setup() };
}

/** The text of the chosen-people chips. */
const chips = () =>
  screen.getByRole("list", { name: "People chosen" }).textContent ?? "";

describe("InboxPeoplePicker", () => {
  it("shows no one chosen, and no chips, when the list is empty", async () => {
    const fetchMock = server();
    picker([]);
    expect(screen.getByText("No one chosen")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "People chosen" })).toBeNull();
    // The first people to add are listed without typing anything.
    expect(
      await screen.findByRole("list", { name: "People to add" })
    ).toBeTruthy();
    expect(requested(fetchMock).some(url => url.includes("ids="))).toBe(false);
  });

  it("names the people already chosen through ?ids=", async () => {
    const fetchMock = server([
      ...PEOPLE,
      { id: "u4", name: null, email: null },
    ]);
    picker(["u1", "u4", "gone"]);
    await waitFor(() => expect(chips()).toContain("Removed user"));
    expect(chips()).toContain("Ada Lovelace");
    // The lookup carries no email, and this person has no name.
    expect(chips()).toContain("Unnamed person");
    const lookup = fetchMock.mock.calls.find(([url]) => url.includes("ids="));
    expect(lookup?.[0]).toBe(`${INBOX_PEOPLE_URL}?ids=u1,u4,gone`);
    expect(lookup?.[1]?.credentials).toBe("include");
    expect(screen.queryByText("No one chosen")).toBeNull();
  });

  it("searches through ?q= and adds a result after the chosen ids", async () => {
    const fetchMock = server();
    const { onChange, user } = picker(["u2"]);
    // Before typing, the first people are listed, Ada among them.
    await screen.findByRole("button", { name: /Add Ada/ });
    await user.type(screen.getByRole("searchbox"), "alan");
    // Ada does not match the text: the list shown is this search's answer.
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /Add Ada/ })).toBeNull();
      expect(screen.getByRole("button", { name: /Add Alan/ })).toBeTruthy();
    });
    expect(requested(fetchMock)).toContain(`${INBOX_PEOPLE_URL}?q=alan`);
    await user.click(screen.getByRole("button", { name: /Add Alan/ }));
    expect(onChange).toHaveBeenCalledWith(["u2", "u3"]);
  });

  it("does not offer someone already chosen", async () => {
    server();
    picker(["u1"]);
    await screen.findByRole("button", { name: /Add Alan/ });
    expect(screen.queryByRole("button", { name: /Add Ada/ })).toBeNull();
  });

  it("removes a chip by its name, keeping the others", async () => {
    server();
    const { onChange, user } = picker(["u1", "u3"]);
    await user.click(
      await screen.findByRole("button", { name: "Remove Ada Lovelace" })
    );
    expect(onChange).toHaveBeenCalledWith(["u3"]);
  });

  it("removes a user the server no longer returns", async () => {
    server();
    const { onChange, user } = picker(["gone", "u1"]);
    await user.click(
      await screen.findByRole("button", { name: "Remove Removed user" })
    );
    expect(onChange).toHaveBeenCalledWith(["u1"]);
  });

  it("is read-only with the count when the route refuses", async () => {
    server(PEOPLE, 403);
    picker(["u1", "u3"]);
    expect(await screen.findByText(INBOX_PEOPLE_READ_ONLY)).toBeTruthy();
    expect(screen.getByText("2 people chosen")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says no one is chosen when read-only and empty", async () => {
    server(PEOPLE, 403);
    picker([]);
    expect(await screen.findByText(INBOX_PEOPLE_READ_ONLY)).toBeTruthy();
    expect(screen.getByText("No one chosen")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("stops adding at the most a form can tell", async () => {
    const chosen = Array.from(
      { length: INBOX_RECIPIENTS_MAX },
      (_, index) => `c${index}`
    );
    server([
      ...chosen.map(id => ({ id, name: `Person ${id}`, email: null })),
      ...PEOPLE,
    ]);
    picker(chosen);
    await waitFor(() => expect(chips()).toContain("Person c24"));
    const search = screen.getByRole<HTMLInputElement>("searchbox");
    expect(search.disabled).toBe(true);
    expect(
      screen.getByText(
        `Up to ${INBOX_RECIPIENTS_MAX} people. Remove someone to add another.`
      )
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "People to add" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
  });

  it("says when people could not be loaded, and tries again", async () => {
    const fetchMock = server(PEOPLE, 500);
    const { user } = picker(["u1"]);
    expect(await screen.findByText(INBOX_PEOPLE_FAILED)).toBeTruthy();
    const before = fetchMock.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.length).toBeGreaterThan(before)
    );
    expect(screen.queryByText(INBOX_PEOPLE_READ_ONLY)).toBeNull();
  });

  /**
   * A route whose `?ids=` lookup fails while its search answers `PEOPLE`, once
   * `searchAnswers` settles: held back, the failure is seen before any search
   * names anyone.
   */
  function lookupFails(searchAnswers: Promise<void> = Promise.resolve()) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const params = new URL(url, "http://localhost").searchParams;
        if (params.get("ids") !== null) {
          return answer(500, { error: { code: "INTERNAL", message: "No" } });
        }
        await searchAnswers;
        return answer(200, { items: PEOPLE, meta: {} });
      })
    );
  }

  it("stops saying people could not be loaded once no one chosen waits on it", async () => {
    lookupFails();
    const onChange = vi.fn<(ids: string[]) => void>();
    const { rerender } = render(
      <InboxPeoplePicker id="inbox-people" value={["u9"]} onChange={onChange} />
    );
    expect(await screen.findByText(INBOX_PEOPLE_FAILED)).toBeTruthy();
    // The one person the failed lookup was for is removed.
    rerender(
      <InboxPeoplePicker id="inbox-people" value={[]} onChange={onChange} />
    );
    await waitFor(() =>
      expect(screen.queryByText(INBOX_PEOPLE_FAILED)).toBeNull()
    );
    expect(screen.getByText("No one chosen")).toBeTruthy();
  });

  it("stops saying people could not be loaded once a search names everyone chosen", async () => {
    let release = () => {};
    lookupFails(
      new Promise<void>(resolve => {
        release = resolve;
      })
    );
    picker(["u1"]);
    // The lookup of Ada has failed, and no search has answered yet.
    expect(await screen.findByText(INBOX_PEOPLE_FAILED)).toBeTruthy();
    // The first search lists Ada, the one person chosen, by name.
    release();
    await waitFor(() => expect(chips()).toBe("Ada Lovelace"));
    expect(screen.queryByText(INBOX_PEOPLE_FAILED)).toBeNull();
  });

  it("stops saying a chip is loading once its lookup has failed", async () => {
    server(PEOPLE, 500);
    const { onChange, user } = picker(["u1"]);
    await screen.findByText(INBOX_PEOPLE_FAILED);
    // The failure is said once, by the status line; the chip no longer waits.
    expect(chips()).toBe("Unknown person");
    await user.click(
      screen.getByRole("button", { name: "Remove Unknown person" })
    );
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
