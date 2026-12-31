// @vitest-environment jsdom

/**
 * Settings › AI › AI apps in each state: what AI apps may do at each level,
 * signing in on and off, for whoever manages AI access and for anyone else, a
 * site apps reach at another address or at none, how many are connected, and a
 * page that can't be read. Then its two dialogs, worked from the keyboard. The
 * site's answers are the route's own shape.
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appTabs } from "../connect/app-steps";
import {
  ACCESS_PAGE,
  AI_APPS_ROUTE,
  API_KEYS_PAGE,
  MCP_PLUGIN,
  SIGN_IN_LINE,
  type AiAppsFacts,
  type ToolsDo,
} from "../contract";

const sdk = vi.hoisted(() => ({
  route: vi.fn(),
  refetch: vi.fn(),
  relist: vi.fn(),
  write: vi.fn(),
  config: vi.fn((): Record<string, unknown> | undefined => ({
    endpoint: "/mcp",
  })),
}));

vi.mock(import("@nextlyhq/plugin-sdk/admin"), async original => ({
  ...(await original()),
  usePluginRoute: sdk.route as never,
  writePluginRoute: sdk.write as never,
  usePluginClientConfig: sdk.config as never,
}));

import { AiAppsPage } from "./AiAppsPage";
import { COPIED_FOR_MS } from "./parts";
import * as words from "./words";

type On = Extract<AiAppsFacts, { signIn: "on" }>;
type Off = Extract<AiAppsFacts, { signIn: "off" }>;

/** The address the admin is open on, as jsdom has it. */
const HERE = `${window.location.origin}/admin/api/mcp`;
const LIVE = "https://harborcafe.com/admin/api/mcp";

/** What the endpoint's tools do today. */
const TOOLS: ToolsDo = {
  readContent: false,
  listMedia: false,
  submitForReview: true,
  writeDrafts: false,
  uploadMedia: false,
};

const on = (changes: Partial<On> = {}): AiAppsFacts => ({
  signIn: "on",
  manages: true,
  address: HERE,
  may: "draft",
  tools: TOOLS,
  mayConnect: true,
  connected: 2,
  ...changes,
});

const off = (changes: Partial<Off> = {}): AiAppsFacts => ({
  signIn: "off",
  manages: true,
  address: LIVE,
  may: "draft",
  tools: TOOLS,
  ...changes,
});

/** An app added by hand, as its route lists it. */
const DESK = {
  id: "0199-desk",
  name: "Desk",
  clientId: "nextly-app-AbCdEfGhIjKlMnOpQrStUv",
  redirectUris: ["http://localhost:8787/callback"],
};

/** What each of the page's reads answers: its own, and the apps added by hand. */
let answers: {
  page: { data?: AiAppsFacts; error: Error | null };
  apps: { data?: unknown; error: Error | null };
};
const listing = (...items: (typeof DESK)[]) => ({
  data: { items, meta: { hasNext: false } },
  error: null,
});

function open(data: AiAppsFacts | undefined, error: Error | null = null) {
  answers.page = { ...(data === undefined ? {} : { data }), error };
  return render(<AiAppsPage />);
}

const said = () => document.body.textContent ?? "";
const button = (name: string) => screen.queryByRole("button", { name });
/** What the section "AI app settings" says as `text`. */
const inSettings = (text: string) =>
  within(screen.getByRole("region", { name: "AI app settings" })).getByText(
    text
  );

const CONNECT = "Connect an AI app";

/** Opens the dialog `name`'s button opens. */
function openDialog(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
  return within(screen.getByRole("dialog", { name }));
}

const clipboard = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  vi.resetAllMocks();
  answers = { page: { error: null }, apps: listing() };
  sdk.route.mockImplementation(({ path }: { path: string }) =>
    path === AI_APPS_ROUTE
      ? { ...answers.page, refetch: sdk.refetch }
      : { ...answers.apps, refetch: sdk.relist }
  );
  clipboard.mockResolvedValue();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: clipboard },
  });
});

it("asks its route afresh each time it opens", () => {
  open(on({ manages: false }));
  expect(sdk.route).toHaveBeenCalledOnce();
  expect(sdk.route).toHaveBeenCalledWith({
    plugin: MCP_PLUGIN,
    path: AI_APPS_ROUTE,
    staleTime: 0,
  });
  expect(
    screen.getByRole("heading", { level: 1, name: "AI apps" })
  ).toBeVisible();
});

const LEVELS = ["read", "draft", "nothing", "paused", "unread"] as const;

describe("what AI apps may do", () => {
  it.each([
    ["read", "Read only.", undefined],
    ["draft", "Read, and submit for review.", undefined],
    [
      "nothing",
      "Nothing. AI access is Off.",
      "Connecting will wait until someone who manages AI access turns it on.",
    ],
    [
      "paused",
      "Nothing while agents are paused.",
      "Connecting will wait until someone who manages AI access lets agents go on.",
    ],
    ["unread", "The site’s AI access can’t be read right now.", undefined],
  ] as const)("at %s is said in plain words: %s", (may, line, waits) => {
    open(on({ may }));
    expect(inSettings(line)).toBeVisible();
    // That line and no other level's.
    for (const other of LEVELS.map(each => words.mayDo(on({ may: each })))) {
      expect(said().includes(other), other).toBe(other === line);
    }
    // The button stays, and says what an app would wait for.
    const connect = screen.getByRole("button", { name: "Connect an AI app" });
    if (waits === undefined) {
      expect(connect).not.toHaveAttribute("aria-describedby");
    } else {
      expect(connect).toHaveAccessibleDescription(waits);
      expect(openDialog("Connect an AI app").getByText(waits)).toBeVisible();
    }
  });

  it("leads to the page where the level is set", () => {
    open(on());
    expect(screen.getByRole("link", { name: "Access" })).toHaveAttribute(
      "href",
      ACCESS_PAGE
    );
  });

  it("names drafts once the endpoint has tools that write them, beside what it had", () => {
    open(on({ tools: { ...TOOLS, writeDrafts: true } }));
    expect(
      inSettings("Read, write drafts and submit for review.")
    ).toBeVisible();
  });

  it("is up to the key while signing in is off, where the level leaves a key what it holds", () => {
    open(off({ may: "draft" }));
    expect(inSettings("What the app’s key allows.")).toBeVisible();
    expect(
      inSettings("At this level every key keeps its own permissions.")
    ).toBeVisible();
    expect(said()).not.toContain("Read, and submit for review.");
  });

  it("is said for apps that sign in alone at Drafts and Full, which hold no key", () => {
    open(on({ may: "draft" }));
    expect(
      inSettings(
        "This is for apps that sign in. An app with a key can do what its key allows."
      )
    ).toBeVisible();
  });

  // Off refuses an agent's key wherever it is used. At Read only the endpoint
  // alone takes no change from one: the rest of the site asks its permissions.
  const REFUSED =
    "A key marked as an agent’s is refused everywhere on this site. A key that isn’t marked keeps its own permissions.";
  it.each([
    [
      "read",
      "Read only.",
      "At the address apps connect to, a key marked as an agent’s can change nothing. Elsewhere on this site, such as in its REST API, that key keeps its own permissions. A key that isn’t marked keeps them everywhere.",
    ],
    ["nothing", "Nothing. AI access is Off.", REFUSED],
    ["paused", "Nothing while agents are paused.", REFUSED],
  ] as const)(
    "is said at %s with where that holds for a key, and for which",
    (may, line, key) => {
      for (const facts of [off({ may }), on({ may })]) {
        const { unmount } = open(facts);
        expect(inSettings(line)).toBeVisible();
        expect(inSettings(key)).toBeVisible();
        expect(said()).not.toContain(words.AS_THE_KEY);
        unmount();
      }
    }
  );

  it("comes with no switch, and no word of one", () => {
    for (const facts of [on(), off()]) {
      open(facts);
      expect(screen.queryAllByRole("switch")).toEqual([]);
      expect(screen.queryAllByRole("checkbox")).toEqual([]);
      expect(said()).not.toMatch(/AI tasks|Upload from a web address/);
    }
  });
});

describe("while signing in is off", () => {
  it("says so, and shows whoever manages AI access how it is turned on", async () => {
    open(off());
    expect(
      screen.getByRole("heading", { name: "Signing in is off" })
    ).toBeVisible();
    for (const part of [
      "NEXT_PUBLIC_APP_URL",
      "the two route files",
      SIGN_IN_LINE,
      "nextly migrate",
      "choose Read only or Drafts in Access.",
    ]) {
      expect(said()).toContain(part);
    }
    fireEvent.click(
      screen.getByRole("button", { name: "Copy: nextly.config.ts" })
    );
    expect(clipboard).toHaveBeenCalledWith(SIGN_IN_LINE);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Copied")
    );
  });

  it("tells anyone else whom to ask, and shows no line", () => {
    open(off({ manages: false }));
    expect(
      screen.getByRole("heading", { name: "Signing in is off" })
    ).toBeVisible();
    expect(screen.getByText(words.ASK_SOMEONE)).toBeVisible();
    expect(said()).not.toContain("aiAppPassPlugins");
  });

  it("offers no app to be added by hand, and counts none", () => {
    open(off());
    expect(button("Add an app by hand")).toBeNull();
    expect(said()).toContain(words.NONE_SIGNED_IN);
    expect(
      screen.getByRole("link", { name: "See them in Access" })
    ).toHaveAttribute("href", ACCESS_PAGE);
  });

  it("connects an app with a key, and says so of each", () => {
    open(off());
    const dialog = openDialog("Connect an AI app");
    expect(
      dialog.getByText(/This app connects with an API key\./)
    ).toBeVisible();
    expect(
      dialog.getByRole("link", { name: "Open API Keys (opens in a new tab)" })
    ).toHaveAttribute("href", `https://harborcafe.com${API_KEYS_PAGE}`);
    fireEvent.mouseDown(dialog.getByRole("tab", { name: "ChatGPT" }), {
      button: 0,
    });
    const panel = dialog.getByRole("tabpanel");
    expect(panel).toHaveTextContent("which is off on this site");
    expect(within(panel).queryAllByRole("listitem")).toEqual([]);
  });
});

describe("while signing in is on", () => {
  it("says nothing of it being off", () => {
    open(on());
    expect(said()).not.toContain("Signing in is off");
    expect(said()).not.toContain("aiAppPassPlugins");
  });

  it("tells a person whose role can't connect an app by signing in, and keeps the button", () => {
    open(on({ manages: false, mayConnect: false }));
    expect(words.ROLE_MAY_NOT).toContain("by signing in");
    expect(
      screen.getByRole("button", { name: "Connect an AI app" })
    ).toHaveAccessibleDescription(words.ROLE_MAY_NOT);
  });

  it("gives both reasons where the site and the role each keep an app out", () => {
    open(on({ manages: false, mayConnect: false, may: "nothing" }));
    const reasons = [words.WAITS.nothing ?? "", words.ROLE_MAY_NOT];
    expect(
      screen.getByRole("button", { name: "Connect an AI app" })
    ).toHaveAccessibleDescription(reasons.join(" "));
    const dialog = openDialog("Connect an AI app");
    expect(dialog.getAllByRole("note").map(each => each.textContent)).toEqual(
      reasons
    );
  });

  it("claims nothing of a role that couldn't be read", () => {
    open(on({ manages: false, mayConnect: null }));
    expect(said()).not.toContain(words.ROLE_MAY_NOT);
  });

  it.each([
    [0, true, "No AI app is connected yet."],
    [1, true, "1 AI app is connected."],
    [3, true, "3 AI apps are connected."],
    // Their own, and no word that there are others.
    [0, false, "You haven’t connected an AI app yet."],
    [1, false, "You have 1 AI app connected."],
    [2, false, "You have 2 AI apps connected."],
    [null, true, "Connected AI apps can’t be counted right now."],
  ] as const)(
    "says how many are connected: %s (manages: %s)",
    (connected, manages, line) => {
      open(on({ connected, manages }));
      const region = screen.getByRole("region", { name: "Connected AI apps" });
      expect(region).toHaveTextContent(line);
      expect(
        within(region).getByRole("link", { name: "See them in Access" })
      ).toHaveAttribute("href", ACCESS_PAGE);
    }
  );
});

describe("the site's address", () => {
  it("is warned about in the dialog where the admin is open on another", () => {
    open(on({ address: LIVE }));
    const dialog = openDialog("Connect an AI app");
    const note = dialog.getByRole("note");
    // Where to make a key or add an app, and the two hosts to name.
    expect(note).toHaveTextContent(
      "Apps use https://harborcafe.com, so open the admin there to make a key or add an app."
    );
    expect(note).toHaveTextContent(
      `names both hosts in the plugin’s allowedHosts: harborcafe.com and ${window.location.hostname}.`
    );
    fireEvent.mouseDown(dialog.getByRole("tab", { name: "VS Code" }), {
      button: 0,
    });
    expect(
      dialog.getByRole("link", { name: /^Open API Keys/ })
    ).toHaveAttribute("href", `https://harborcafe.com${API_KEYS_PAGE}`);
    expect(dialog.getByRole("tabpanel")).toHaveTextContent(
      "In the admin at https://harborcafe.com, open Settings › API Keys"
    );
  });

  it("leaves the link to API Keys in the admin that is open, where that is the one apps use", () => {
    open(off({ address: HERE }));
    const dialog = openDialog("Connect an AI app");
    fireEvent.mouseDown(dialog.getByRole("tab", { name: "VS Code" }), {
      button: 0,
    });
    expect(dialog.queryByRole("note")).toBeNull();
    expect(
      dialog.getByRole("link", { name: "Open API Keys (opens in a new tab)" })
    ).toHaveAttribute("href", API_KEYS_PAGE);
  });

  it("is warned about before an app is added by hand, too", () => {
    open(on({ address: LIVE }));
    expect(
      openDialog("Add an app by hand").getByRole("note")
    ).toHaveTextContent("open the admin there");
  });

  it("names no hosts where only the port differs", () => {
    open(
      on({ address: `http://${window.location.hostname}:4100/admin/api/mcp` })
    );
    const note = openDialog("Connect an AI app").getByRole("note");
    expect(note).not.toHaveTextContent("allowedHosts");
  });

  it("is given with no warning where the admin is open on it", () => {
    open(on());
    const dialog = openDialog("Connect an AI app");
    expect(dialog.queryByRole("note")).toBeNull();
    expect(
      dialog.getByRole("textbox", { name: words.ADDRESS })
    ).toHaveTextContent(HERE);
  });

  it.each([on({ address: null }), off({ address: null })])(
    "has what is missing in the button's place where no app can reach it ($signIn)",
    facts => {
      open(facts);
      expect(button("Connect an AI app")).toBeNull();
      expect(button("Add an app by hand")).toBeNull();
      expect(screen.getByRole("note")).toHaveTextContent(
        "A developer sets NEXT_PUBLIC_APP_URL to this site’s address"
      );
    }
  );
});

it("names no app outside the dialog", () => {
  const names = appTabs({ address: LIVE, signIn: "on" }).map(app => app.name);
  for (const facts of [on(), off(), on({ manages: false })]) {
    open(facts);
    for (const name of names) expect(said(), name).not.toContain(name);
  }
});

describe("the dialog that connects an app", () => {
  const live = () => {
    open(on({ address: LIVE }));
    return openDialog("Connect an AI app");
  };

  it("holds a tab for each app, one app's steps at a time", () => {
    const dialog = live();
    const apps = appTabs({ address: LIVE, signIn: "on" });
    expect(dialog.getAllByRole("tab").map(tab => tab.textContent)).toEqual(
      apps.map(app => app.name)
    );
    for (const { name, shown } of apps) {
      fireEvent.mouseDown(dialog.getByRole("tab", { name }), { button: 0 });
      const panel = dialog.getByRole("tabpanel", { name });
      const steps = shown.by === "nothing" ? [] : shown.steps;
      expect(within(panel).getAllByRole("listitem")).toHaveLength(steps.length);
      // Every line to copy, whole.
      expect(
        within(panel)
          .queryAllByRole("textbox")
          .map(line => line.textContent)
      ).toEqual(
        steps.flatMap(step => (step.copies ?? []).map(each => each.value))
      );
      // The marks of what to press are drawn, not shown.
      expect(panel.textContent).not.toMatch(/\*\*/);
    }
  });

  it("goes from one app to the next with the arrow keys", async () => {
    const dialog = live();
    const first = dialog.getByRole("tab", { name: "Claude" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    await waitFor(() =>
      expect(dialog.getByRole("tab", { name: "ChatGPT" })).toHaveAttribute(
        "aria-selected",
        "true"
      )
    );
  });

  it("copies the address, and says when the browser refuses to", async () => {
    const dialog = live();
    fireEvent.click(
      dialog.getByRole("button", { name: `Copy: ${words.ADDRESS}` })
    );
    expect(clipboard).toHaveBeenCalledWith(LIVE);
    const again = await dialog.findByRole("button", {
      name: `Copied: ${words.ADDRESS}`,
    });
    // Once by the address: no other line has been copied.
    expect(dialog.getAllByRole("button", { name: /^Copied/ })).toHaveLength(1);
    clipboard.mockRejectedValue(new Error("denied"));
    fireEvent.click(again);
    expect(await dialog.findByText(words.NOT_COPIED)).toBeVisible();
  });

  it("keeps the app that was open while it is closed, since adding an app by hand is a step of some", async () => {
    const dialog = live();
    fireEvent.mouseDown(dialog.getByRole("tab", { name: "Gemini CLI" }), {
      button: 0,
    });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      openDialog("Connect an AI app").getByRole("tab", { name: "Gemini CLI" })
    ).toHaveAttribute("aria-selected", "true");
  });

  it("closes with Escape, and gives the focus back to its button", async () => {
    live();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Connect an AI app" })
      ).toHaveFocus()
    );
  });
});

describe("adding an app by hand", () => {
  const CLIENT_ID = DESK.clientId;
  const typed = (dialog: ReturnType<typeof openDialog>, addresses: string) => {
    fireEvent.change(dialog.getByRole("textbox", { name: "Name" }), {
      target: { value: "Desk" },
    });
    fireEvent.change(
      dialog.getByRole("textbox", { name: "Return addresses" }),
      {
        target: { value: addresses },
      }
    );
  };

  it("is offered to whoever manages AI access, and to nobody else", () => {
    open(on({ manages: false }));
    expect(button("Add an app by hand")).toBeNull();
    expect(button("Connect an AI app")).toBeVisible();
  });

  it("sends the name and each address, and shows the client ID to copy", async () => {
    sdk.write.mockResolvedValue({
      message: "Added.",
      item: { name: "Desk", clientId: CLIENT_ID },
    });
    open(on());
    const dialog = openDialog("Add an app by hand");
    typed(dialog, " http://localhost:8787/callback \n\nhttps://a.example/back");
    fireEvent.click(dialog.getByRole("button", { name: "Add app" }));
    const heading = await screen.findByRole("heading", {
      name: "Desk is added",
    });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(sdk.write).toHaveBeenCalledExactlyOnceWith({
      plugin: MCP_PLUGIN,
      mount: "root",
      path: "/mcp/apps",
      body: {
        name: "Desk",
        redirectUris: [
          "http://localhost:8787/callback",
          "https://a.example/back",
        ],
      },
    });
    // The list under the button has it from now on.
    expect(sdk.relist).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Copy: Client ID" }));
    expect(clipboard).toHaveBeenCalledWith(CLIENT_ID);

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(button("Add an app by hand")).toHaveFocus());
    // Opened again, it asks for another app.
    expect(
      openDialog("Add an app by hand").getByRole("textbox", { name: "Name" })
    ).toHaveValue("");
  });

  it("says beside the address why it was refused, takes the focus there, and keeps what was typed", async () => {
    sdk.write.mockRejectedValue(
      Object.assign(new Error("Validation failed."), {
        status: 400,
        code: "VALIDATION_ERROR",
        data: { errors: [{ path: "redirectUris[1]", message: "Use https." }] },
      })
    );
    open(on());
    const dialog = openDialog("Add an app by hand");
    // A blank line between: the number is the field's own.
    const typedIn = "https://a.example/back\n\nhttp://b.example";
    typed(dialog, typedIn);
    fireEvent.click(dialog.getByRole("button", { name: "Add app" }));
    const field = dialog.getByRole("textbox", { name: "Return addresses" });
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAccessibleDescription(/Line 3: Use https\./);
    // A long word in it is broken rather than run off the form.
    expect(dialog.getByText("Line 3: Use https.").parentElement).toHaveClass(
      "[overflow-wrap:anywhere]"
    );
    expect(field).toHaveValue(typedIn);
    expect(dialog.getByRole("textbox", { name: "Name" })).not.toBeInvalid();
    expect(dialog.getByRole("button", { name: "Add app" })).toBeEnabled();
  });

  it("says over the form that another app has the name", async () => {
    sdk.write.mockRejectedValue(
      Object.assign(new Error("An app already has this name."), { status: 409 })
    );
    open(on());
    const dialog = openDialog("Add an app by hand");
    typed(dialog, "https://a.example/back");
    fireEvent.click(dialog.getByRole("button", { name: "Add app" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      "An app already has this name."
    );
  });

  it("sends one app once, and stays open until the site has answered", async () => {
    let answer: (app: unknown) => void = () => {};
    sdk.write.mockReturnValue(new Promise(resolve => (answer = resolve)));
    open(on());
    const dialog = openDialog("Add an app by hand");
    typed(dialog, "https://a.example/back");
    fireEvent.click(dialog.getByRole("button", { name: "Add app" }));
    fireEvent.click(dialog.getByRole("button", { name: "Adding…" }));
    expect(sdk.write).toHaveBeenCalledTimes(1);
    for (const leave of ["Cancel", "Close"]) {
      fireEvent.click(dialog.getByRole("button", { name: leave }));
    }
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeVisible();
    await act(async () => answer({ message: "Added.", item: DESK }));
    expect(
      screen.getByRole("heading", { name: "Desk is added" })
    ).toBeVisible();
  });

  it("says that the answer didn't arrive, and that adding it again is safe", async () => {
    sdk.write.mockRejectedValue(new TypeError("Failed to fetch"));
    open(on());
    const dialog = openDialog("Add an app by hand");
    typed(dialog, "https://a.example/back");
    fireEvent.click(dialog.getByRole("button", { name: "Add app" }));
    const alert = await dialog.findByRole("alert");
    expect(alert).toHaveTextContent("never make a second app");
    expect(said()).not.toContain("Failed to fetch");
  });
});

describe("the apps added by hand", () => {
  const LAMP = {
    ...DESK,
    id: "0199-lamp",
    name: "Lamp",
    clientId: "nextly-app-ZyXwVuTsRqPoNmLkJiHgFe",
  };
  const removal = () =>
    sdk.write.mock.calls.map(([sent]) => [sent.method, sent.mount, sent.path]);
  /** Opens the question about `name`. */
  const remove = (name: string) => {
    fireEvent.click(screen.getByRole("button", { name: `Remove ${name}` }));
    return within(screen.getByRole("dialog", { name: `Remove ${name}?` }));
  };

  it("are listed under the button with their client IDs, to whoever may add one", () => {
    answers.apps = listing(LAMP, DESK);
    const { unmount } = open(on());
    const list = within(
      screen.getByRole("list", { name: "Apps added by hand" })
    );
    expect(list.getAllByRole("listitem")).toHaveLength(2);
    expect(list.getByText(LAMP.clientId)).toBeVisible();
    expect(list.getAllByText(/localhost:8787/)).toHaveLength(2);
    unmount();
    open(on({ manages: false }));
    expect(
      screen.queryByRole("list", { name: "Apps added by hand" })
    ).toBeNull();
    expect(said()).not.toContain(LAMP.clientId);
  });

  it("are asked about before one is removed, which keeping it does not", async () => {
    answers.apps = listing(LAMP, DESK);
    open(on());
    const question = remove("Desk");
    expect(screen.getByRole("dialog")).toHaveTextContent(
      words.WHAT_REMOVING_DOES
    );
    fireEvent.click(question.getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(button("Remove Desk")).toHaveFocus());
    expect(sdk.write).not.toHaveBeenCalled();
  });

  it("lose the one that is removed, with the focus on what stays", async () => {
    sdk.write.mockResolvedValue({ message: "Removed.", item: { id: DESK.id } });
    answers.apps = listing(LAMP, DESK);
    const { rerender } = open(on());
    sdk.relist.mockImplementation(() => {
      answers.apps = listing(LAMP);
    });
    fireEvent.click(remove("Desk").getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(button("Add an app by hand")).toHaveFocus());
    expect(removal()).toEqual([["DELETE", "root", "/mcp/apps/0199-desk"]]);
    expect(sdk.relist).toHaveBeenCalledTimes(1);
    rerender(<AiAppsPage />);
    expect(button("Remove Desk")).toBeNull();
    expect(button("Remove Lamp")).toBeVisible();
    expect(screen.getByText("Desk is removed.")).toHaveAttribute(
      "role",
      "status"
    );
  });

  it("lose one that was gone already, as a removal asked for twice finds it", async () => {
    sdk.write.mockRejectedValue(
      Object.assign(new Error("Not found."), { status: 404 })
    );
    answers.apps = listing(DESK);
    open(on());
    fireEvent.click(remove("Desk").getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Desk is removed.")).toBeVisible();
    expect(sdk.relist).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      new TypeError("Failed to fetch"),
      "so the app may be removed already. Choose Remove again to be sure.",
    ],
    [
      Object.assign(new Error("The database is away."), { status: 503 }),
      "The database is away.",
    ],
  ])(
    "keep one that couldn't be removed, and say why: %s",
    async (error, why) => {
      sdk.write.mockRejectedValue(error);
      answers.apps = listing(DESK);
      open(on());
      const question = remove("Desk");
      fireEvent.click(question.getByRole("button", { name: "Remove" }));
      expect(await question.findByRole("alert")).toHaveTextContent(why);
      expect(said()).not.toContain("Failed to fetch");
      expect(sdk.relist).not.toHaveBeenCalled();
    }
  );

  it("can be asked for again where they couldn't be read, and leave the rest of the page as it is", () => {
    answers.apps = { error: new TypeError("Failed to fetch") };
    open(on());
    expect(screen.getByRole("alert")).toHaveTextContent(words.LIST_UNREAD);
    expect(button("Add an app by hand")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(sdk.relist).toHaveBeenCalledTimes(1);
  });
});

describe("while there is nothing to draw", () => {
  it("says it is loading, and offers nothing", () => {
    open(undefined);
    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("says that it couldn't be read, and that it asks again, until the page is there", () => {
    const { rerender } = open(
      undefined,
      Object.assign(new Error("Down."), { status: 503 })
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Down.");
    // The admin's reads forget why they failed as they are asked again.
    sdk.refetch.mockImplementation(() => {
      answers.page = { error: null };
    });
    const again = screen.getByRole("button", { name: "Try again" });
    again.focus();
    fireEvent.click(again);
    rerender(<AiAppsPage />);
    expect(again).toHaveTextContent("Trying again…");
    expect(again).toHaveAttribute("aria-busy", "true");
    expect(again).toHaveFocus();
    fireEvent.click(again);
    expect(sdk.refetch).toHaveBeenCalledTimes(1);

    answers.page = { data: on(), error: null };
    rerender(<AiAppsPage />);
    // The button is gone: the page has the focus, and not the document.
    expect(button("Trying again…")).toBeNull();
    expect(document.activeElement).toContainElement(
      button("Connect an AI app")
    );
    expect(document.activeElement).not.toBe(document.body);
  });

  it("says that the answer didn't arrive, not what the browser calls it", () => {
    open(undefined, new TypeError("Failed to fetch"));
    expect(screen.getByRole("alert")).toHaveTextContent(words.UNANSWERED);
    expect(said()).not.toContain("Failed to fetch");
  });

  it("tells a person with no role so, with nothing to press", () => {
    open(undefined, Object.assign(new Error("Forbidden"), { status: 403 }));
    expect(screen.getByText(words.NO_RIGHTS)).toBeVisible();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
});

describe("a line that was copied", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("says so for a moment, and again when it is copied again", async () => {
    open(on());
    const dialog = openDialog("Connect an AI app");
    const line = (says: string) =>
      dialog.queryByRole("button", { name: `${says}: ${words.ADDRESS}` });
    for (let time = 1; time <= 2; time += 1) {
      await act(async () => {
        fireEvent.click(line("Copy") as HTMLElement);
      });
      expect(line("Copied")).not.toBeNull();
      act(() => vi.advanceTimersByTime(COPIED_FOR_MS));
      expect(line("Copied")).toBeNull();
    }
    expect(clipboard).toHaveBeenCalledTimes(2);
  });
});

/**
 * A colour of its own: a literal, or a class of the palette, or one made in
 * brackets, rather than a token's.
 */
const OWN_COLOUR =
  /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(|\b(?:bg|text|border|outline|ring|fill|stroke|shadow|accent|caret|decoration|divide|from|via|to)-(?:\[(?:#|rgb|hsl|okl|color)|(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d))/i;

it("tells a colour of its own from a token", () => {
  for (const own of [
    "text-red-500",
    "hover:bg-white",
    "bg-[#fff]",
    "border-emerald-300/40",
    "color: rgb(0 0 0)",
  ]) {
    expect(own).toMatch(OWN_COLOUR);
  }
  for (const token of ["text-foreground", "border-warning-border", "to-do"]) {
    expect(token).not.toMatch(OWN_COLOUR);
  }
});

it.each([
  [
    "the page and an app that signs in",
    on({ may: "nothing", address: LIVE }),
    CONNECT,
  ],
  ["signing in off, and an app with a key", off(), CONNECT],
  ["adding an app by hand", on({ address: LIVE }), "Add an app by hand"],
  ["removing one", on(), "Remove Desk"],
] as const)(
  "takes every colour from the theme, so light and dark both hold: %s",
  (_what, facts, opens) => {
    answers.apps = listing(DESK);
    open(facts);
    fireEvent.click(screen.getByRole("button", { name: opens }));
    expect(screen.getByRole("dialog")).toBeVisible();
    for (const each of document.body.querySelectorAll("*")) {
      const written = `${each.getAttribute("class") ?? ""} ${each.getAttribute("style") ?? ""}`;
      expect(written).not.toMatch(OWN_COLOUR);
    }
  }
);
