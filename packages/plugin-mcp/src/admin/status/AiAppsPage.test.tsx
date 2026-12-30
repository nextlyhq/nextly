// @vitest-environment jsdom

/**
 * Settings › AI › AI apps in each state: what AI apps may do at each level,
 * signing in on and off, for whoever manages AI access and for anyone else, a
 * site apps reach at another address or at none, how many are connected, and a
 * page that can't be read. Then its two dialogs, worked from the keyboard. The
 * site's answers are the route's own shape.
 */
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { appTabs } from "../connect/app-steps";
import {
  ACCESS_PAGE,
  AI_APPS_ROUTE,
  API_KEYS_PAGE,
  MCP_PLUGIN,
  SIGN_IN_LINE,
  type AiAppsFacts,
} from "../contract";

const sdk = vi.hoisted(() => ({
  route: vi.fn(),
  refetch: vi.fn(),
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
import * as words from "./words";

type On = Extract<AiAppsFacts, { signIn: "on" }>;
type Off = Extract<AiAppsFacts, { signIn: "off" }>;

/** The address the admin is open on, as jsdom has it. */
const HERE = `${window.location.origin}/admin/api/mcp`;
const LIVE = "https://harborcafe.com/admin/api/mcp";

const on = (changes: Partial<On> = {}): AiAppsFacts => ({
  signIn: "on",
  manages: true,
  address: HERE,
  may: "draft",
  mayConnect: true,
  connected: 2,
  ...changes,
});

const off = (changes: Partial<Off> = {}): AiAppsFacts => ({
  signIn: "off",
  manages: true,
  address: LIVE,
  may: "draft",
  ...changes,
});

function open(data: AiAppsFacts | undefined, error: Error | null = null): void {
  sdk.route.mockReturnValue({ data, error, refetch: sdk.refetch });
  render(<AiAppsPage />);
}

const said = () => document.body.textContent ?? "";
const button = (name: string) => screen.queryByRole("button", { name });
/** What the section "AI app settings" says as `text`. */
const inSettings = (text: string) =>
  within(screen.getByRole("region", { name: "AI app settings" })).getByText(
    text
  );

/** Opens the dialog `name`'s button opens. */
function openDialog(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
  return within(screen.getByRole("dialog", { name }));
}

const clipboard = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  vi.clearAllMocks();
  clipboard.mockResolvedValue();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: clipboard },
  });
});

it("asks its one route afresh each time it opens", () => {
  open(on());
  expect(sdk.route).toHaveBeenCalledWith({
    plugin: MCP_PLUGIN,
    path: AI_APPS_ROUTE,
    staleTime: 0,
  });
  expect(
    screen.getByRole("heading", { level: 1, name: "AI apps" })
  ).toBeVisible();
});

describe("what AI apps may do", () => {
  it.each([
    ["read", "Read only.", undefined],
    ["draft", "Read and write drafts.", undefined],
    [
      "nothing",
      "Nothing. AI access is Off.",
      "Connecting will wait until an owner turns AI access on.",
    ],
    [
      "paused",
      "Nothing while agents are paused.",
      "Connecting will wait until an owner lets agents go on.",
    ],
    ["unread", "The site’s AI access can’t be read right now.", undefined],
  ] as const)("at %s is said in plain words: %s", (may, line, waits) => {
    open(on({ may }));
    expect(inSettings(line)).toBeVisible();
    // That line and no other level's.
    for (const other of Object.values(words.MAY)) {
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

  it.each(["read", "draft"] as const)(
    "is up to the key while signing in is off, at %s",
    may => {
      open(off({ may }));
      expect(inSettings(words.AS_THE_KEY)).toBeVisible();
      expect(said()).not.toContain(words.MAY[may]);
    }
  );

  it.each(["nothing", "paused"] as const)(
    "is nothing with a key too, at %s",
    may => {
      open(off({ may }));
      expect(inSettings(words.MAY[may])).toBeVisible();
      expect(said()).not.toContain(words.AS_THE_KEY);
      expect(
        screen.getByRole("button", { name: "Connect an AI app" })
      ).toHaveAccessibleDescription(words.WAITS[may] ?? "");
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
    expect(dialog.getByRole("link", { name: /^Open API Keys/ })).toHaveAttribute(
      "href",
      API_KEYS_PAGE
    );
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

  it("tells a person whose role can't connect an app, and keeps the button", () => {
    open(on({ manages: false, mayConnect: false }));
    expect(
      screen.getByRole("button", { name: "Connect an AI app" })
    ).toHaveAccessibleDescription(words.ROLE_MAY_NOT);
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
    expect(dialog.getByRole("note")).toHaveTextContent(
      `Apps must use the main one: ${LIVE}`
    );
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
      expect(screen.getByText(words.NO_ADDRESS)).toBeVisible();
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
    clipboard.mockRejectedValue(new Error("denied"));
    fireEvent.click(again);
    expect(await dialog.findByText(words.NOT_COPIED)).toBeVisible();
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
  const CLIENT_ID = "nextly-app-AbCdEfGhIjKlMnOpQrStUv";
  const typed = (dialog: ReturnType<typeof openDialog>, addresses: string) => {
    fireEvent.change(dialog.getByRole("textbox", { name: "Name" }), {
      target: { value: "Desk" },
    });
    fireEvent.change(dialog.getByRole("textbox", { name: "Return addresses" }), {
      target: { value: addresses },
    });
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
        data: { errors: [{ path: "redirectUris[0]", message: "Use https." }] },
      })
    );
    open(on());
    const dialog = openDialog("Add an app by hand");
    typed(dialog, "http://a.example");
    fireEvent.click(dialog.getByRole("button", { name: "Add app" }));
    const field = dialog.getByRole("textbox", { name: "Return addresses" });
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAccessibleDescription(/Use https\./);
    expect(field).toHaveValue("http://a.example");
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

  it("sends one app once, however often it is pressed", () => {
    sdk.write.mockReturnValue(new Promise(() => {}));
    open(on());
    const dialog = openDialog("Add an app by hand");
    typed(dialog, "https://a.example/back");
    fireEvent.click(dialog.getByRole("button", { name: "Add app" }));
    fireEvent.click(dialog.getByRole("button", { name: "Adding…" }));
    expect(sdk.write).toHaveBeenCalledTimes(1);
  });
});

describe("while there is nothing to draw", () => {
  it("says it is loading, and offers nothing", () => {
    open(undefined);
    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("says that it couldn't be read, and asks again when told to", () => {
    open(undefined, Object.assign(new Error("Down."), { status: 503 }));
    expect(screen.getByRole("alert")).toHaveTextContent("Down.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(sdk.refetch).toHaveBeenCalledTimes(1);
  });

  it("tells a person with no role so, with nothing to press", () => {
    open(undefined, Object.assign(new Error("Forbidden"), { status: 403 }));
    expect(screen.getByText(words.NO_RIGHTS)).toBeVisible();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
});

/** A colour of its own: a literal, or a class of the palette rather than a token. */
const OWN_COLOUR =
  /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(|\b(?:bg|text|border|outline|ring|fill|stroke)-(?:\[#|(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|green|blue|indigo|violet|pink|rose)-\d))/i;

it("takes every colour from the theme, so light and dark both hold", () => {
  for (const facts of [on({ may: "nothing", address: LIVE }), off()]) {
    open(facts);
    for (const each of document.body.querySelectorAll("*")) {
      const written = `${each.getAttribute("class") ?? ""} ${each.getAttribute("style") ?? ""}`;
      expect(written).not.toMatch(OWN_COLOUR);
    }
  }
  expect(OWN_COLOUR.test("text-red-500")).toBe(true);
});
