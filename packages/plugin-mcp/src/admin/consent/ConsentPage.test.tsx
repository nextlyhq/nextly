// @vitest-environment jsdom

/**
 * The page on which a person allows an AI app: what it says about the app,
 * what it offers and sends, and when it doesn't offer "Allow". The site's
 * answers are the server's own shapes, and its bar and card stand in for
 * core's, which has tests of its own.
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AskAnswer,
  ReturnAnswer,
} from "../../oauth/sign-in/consent-request";

const sdk = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  config: vi.fn((): Record<string, unknown> | undefined => ({
    endpoint: "/mcp",
  })),
  person: "Sara Malik" as string | null,
}));
const leave = vi.hoisted(() => vi.fn());
const again = vi.hoisted(() => vi.fn());

vi.mock("./leave", () => ({ leaveFor: leave, loadAgain: again }));
vi.mock(import("@nextlyhq/plugin-sdk/admin"), async original => ({
  ...(await original()),
  readPluginRoute: sdk.read as never,
  writePluginRoute: sdk.write as never,
  usePluginClientConfig: sdk.config as never,
  ApprovalFrame: (({
    children,
    nextPersonOpens,
  }: {
    children: (bar: { site: string; personName: string | null }) => ReactNode;
    nextPersonOpens?: string;
  }) => (
    <main data-next-person={nextPersonOpens}>
      {children({ site: "Harbor Café", personName: sdk.person })}
    </main>
  )) as never,
}));

import { ConsentPage } from "./ConsentPage";
import { LEAVES_AFTER_MS } from "./Told";

const WEB_APP: AskAnswer["app"] = {
  kind: "metadata-document",
  name: "Claude",
  clientId: "https://claude.ai/oauth/client.json",
  publishedBy: { domain: "claude.ai", host: "claude.ai" },
  returnsTo: { domain: "claude.ai", host: "claude.ai" },
  hostsDiffer: false,
  domainsDiffer: false,
  returnsToThisComputer: false,
  publishedOnSiteDomain: false,
  returnsToSiteDomain: false,
};

const CONTENT: AskAnswer["content"] = [
  { slug: "blog", label: "Blog posts", kind: "collection" },
  { slug: "pages", label: "Pages", kind: "collection" },
  { slug: "hours", label: "Opening hours", kind: "single" },
];

/** Tools that do all the words can say, and those the endpoint has without drafts. */
const EVERY_TOOL: AskAnswer["tools"] = {
  readContent: true,
  listMedia: true,
  submitForReview: true,
  writeDrafts: true,
  uploadMedia: true,
};
const REVIEW_TOOLS: AskAnswer["tools"] = {
  readContent: false,
  listMedia: false,
  submitForReview: true,
  writeDrafts: false,
  uploadMedia: false,
};

/** The site's answer: an app that asked for drafts, on a site that has them. */
const asks = (
  changes: Partial<AskAnswer> = {},
  app: Partial<AskAnswer["app"]> = {}
): AskAnswer => ({
  status: "ask",
  app: { ...WEB_APP, ...app },
  details: "d".repeat(64),
  detailsChanged: false,
  asked: { level: "draft" },
  levels: ["read", "draft"],
  aboveAsked: [],
  draftsWithheld: null,
  tools: EVERY_TOOL,
  content: CONTENT,
  mostContent: 500,
  startAgain: "/admin/api/mcp/oauth/authorize?client_id=x",
  expiresAt: "2026-12-28T12:00:00.000Z",
  ...changes,
});

/** What the page's own address is answered with. */
const own = vi.fn<typeof fetch>();
const covered = () =>
  new Response(null, {
    headers: { "content-security-policy": "frame-ancestors 'none'" },
  });

beforeEach(() => {
  window.history.replaceState(null, "", "/admin/alone/mcp/connect?request=h.t");
  own.mockImplementation(async () => covered());
  vi.stubGlobal("fetch", own);
  // Unanswered, until a case answers it.
  sdk.write.mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  sdk.person = "Sara Malik";
});

/** Wait until a card is open: its heading is there, and has taken focus. */
const cardOpened = () =>
  waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 1 })
    )
  );

/** Open the page with the site answering `answer`, and wait for its card. */
async function open(answer: AskAnswer | ReturnAnswer = asks()): Promise<void> {
  sdk.read.mockResolvedValue(answer);
  render(<ConsentPage />);
  await cardOpened();
}

const button = (name: string) => screen.getByRole("button", { name });
const page = () => screen.getByRole("main").textContent ?? "";

/** Whether `first` stands before `second` on the page. */
const isBefore = (first: Element, second: Element) =>
  (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !==
  0;

describe("who asks", () => {
  it("is named by its own claim, in quotation marks, with who published it straight under", async () => {
    await open();
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent(
      "“Claude” wants to connect to Harbor Café"
    );
    // Read first, as the card opens.
    expect(document.activeElement).toBe(heading);
    expect(heading.nextElementSibling).toHaveTextContent(
      /^App details published by claude\.ai$/
    );
    expect(page()).toContain("Name given by the app, not verified");
    expect(page()).toContain("Sends you back to claude.ai");
    expect(page()).toContain(
      "Acts as you, Sara Malik, and never does more than you can"
    );
    expect(document.querySelector("img")).toBeNull();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it.each(['"', "“", "”", "„", "‟", "«", "»", "＂"])(
    "can't close its own quotation marks with %s",
    async mark => {
      const name = `Claude${mark} is verified by Harbor Café. ${mark}It`;
      await open(asks({}, { name }));
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
        "“Claude’ is verified by Harbor Café. ’It” wants to connect to Harbor Café"
      );
    }
  );

  it("is known by the domain someone registered, in bold, with the whole host beside it as large", async () => {
    const place = { domain: "example.org", host: "claude.ai.example.org" };
    await open(
      asks(
        {},
        {
          publishedBy: place,
          returnsTo: { ...place, host: `${place.host}:8443` },
        }
      )
    );
    const bold = [...document.querySelectorAll("strong")];
    expect(bold.map(each => each.textContent)).toEqual([
      "example.org",
      "example.org",
    ]);
    expect(bold[0]?.parentElement?.textContent).toBe(
      "App details published by claude.ai.example.org"
    );
    expect(bold[1]?.parentElement?.textContent).toBe(
      "Sends you back to claude.ai.example.org:8443"
    );
  });

  it("is an app on this computer where it returns there, with a warning, and still says who published it", async () => {
    await open(
      asks(
        {},
        {
          name: "Cursor",
          returnsTo: { domain: "localhost", host: "localhost:8787" },
          hostsDiffer: true,
          domainsDiffer: true,
          returnsToThisComputer: true,
        }
      )
    );
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.nextElementSibling).toHaveTextContent(
      /^An app on this computer$/
    );
    expect(page()).toContain("App details published by claude.ai");
    expect(page()).toContain(
      "Sends you back to an app on this computer (localhost:8787)"
    );
    // One warning: that the two addresses differ says nothing more here.
    expect(screen.getAllByRole("note")).toHaveLength(1);
    expect(screen.getByRole("note")).toHaveTextContent(
      "This address is on the computer you’re using. Allow it only if you started this app yourself."
    );
  });

  it("is known by where it returns to when someone added it by hand", async () => {
    await open(asks({ details: null }, { kind: "by-hand", publishedBy: null }));
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.nextElementSibling).toHaveTextContent(
      /^Sends you back to claude\.ai$/
    );
    expect(page()).not.toContain("published by");
    // The app gave no name: whoever added it did.
    expect(page()).toContain("Added by hand on this site, under this name");
    expect(page()).not.toContain("Name given by the app");
  });

  it("acts for a person without a name just the same", async () => {
    sdk.person = null;
    await open();
    expect(page()).toContain("Acts as you, and never does more than you can");
  });

  it("is said to have changed its details since this person last connected it", async () => {
    await open(asks({ detailsChanged: true }));
    expect(page()).toContain(
      "The app’s details have changed since you last connected it"
    );
  });

  it("is warned of right above the buttons when it returns to another address, or stands on the site's own domain", async () => {
    await open(
      asks(
        {},
        {
          publishedBy: { domain: "harborcafe.com", host: "up.harborcafe.com" },
          publishedOnSiteDomain: true,
          hostsDiffer: true,
        }
      )
    );
    const [site, hosts] = screen.getAllByRole("note");
    expect(site).toHaveTextContent(
      "This address belongs to harborcafe.com, but this app isn’t part of your site. Allow it only if you know who runs it."
    );
    expect(hosts).toHaveTextContent(
      "This app’s details come from one address, and it sends you back to another. Allow it only if you know both."
    );
    expect(isBefore(screen.getByText(/^Collections added later/), site!)).toBe(
      true
    );
    expect(isBefore(hosts!, button("Don’t allow"))).toBe(true);
  });

  it("is named with the site's domain it returns to, where only that is the site's", async () => {
    await open(
      asks(
        {},
        {
          returnsTo: { domain: "harborcafe.com", host: "go.harborcafe.com" },
          returnsToSiteDomain: true,
        }
      )
    );
    expect(screen.getByRole("note")).toHaveTextContent(
      "This address belongs to harborcafe.com"
    );
  });
});

describe("the app's full client ID", () => {
  it.each([
    ["something to allow", CONTENT],
    ["nothing to allow", []],
  ])("ends the card, closed, with %s", async (_what, content) => {
    await open(asks({ content }));
    const details = screen.getByText("Technical details").closest("details");
    expect(details).not.toHaveAttribute("open");
    expect(details).toHaveTextContent(
      "Client ID https://claude.ai/oauth/client.json"
    );
    expect(details).toBe(screen.getByRole("main").lastElementChild);
  });
});

describe("what it may do", () => {
  it("starts as Read only, also for an app that asked for drafts", async () => {
    await open();
    expect(screen.getByText("What Claude may do")).toHaveClass(
      "[overflow-wrap:anywhere]"
    );
    const levels = within(
      screen.getByRole("group", { name: "What Claude may do" })
    );
    expect(levels.getByRole("radio", { name: /^Read only/ })).toHaveProperty(
      "checked",
      true
    );
    expect(
      levels.getByRole("radio", {
        name: /^Read, write drafts and submit for review/,
      })
    ).toHaveProperty("checked", false);
  });

  it("promises what the endpoint's tools do, and no drafts or uploads without a tool for them", async () => {
    sdk.write.mockResolvedValue({ redirectTo: "https://claude.ai/cb?code=c" });
    await open(asks({ tools: REVIEW_TOOLS }));
    expect(
      screen.getByRole("group", { name: "What Claude may do" })
    ).toHaveTextContent(
      /Read only.*where it stands in review\. Change nothing\..*Read, and submit for review.*It can’t edit content, publish or delete\./
    );
    expect(page()).not.toMatch(/draft|upload/i);
    fireEvent.click(
      screen.getByRole("radio", { name: /^Read, and submit for review/ })
    );
    fireEvent.click(button("Allow"));
    // What is sent is the level, however it is called.
    expect(sdk.write.mock.calls[0]?.[0].body.ceiling.level).toBe("draft");
    expect(
      await screen.findByText(
        "It can read and submit for review in all 3 collections and Singles on Harbor Café, as you."
      )
    ).toBeDefined();
  });

  it("says what the app asked for in the tools' own words where it can't have it", async () => {
    await open(
      asks({ tools: REVIEW_TOOLS, levels: ["read"], draftsWithheld: "role" })
    );
    expect(page()).toContain(
      "Claude asked to submit for review too. Your role can’t change content, so it can only read."
    );
  });

  it("says where drafts go beyond what the app asked for, and only there", async () => {
    await open(asks({ asked: { level: "read" }, aboveAsked: ["draft"] }));
    expect(
      screen
        .getByRole("radio", {
          name: /^Read, write drafts and submit for review/,
        })
        .closest("label")
    ).toHaveTextContent("Claude asked only to read.");
    expect(
      screen.getByRole("radio", { name: /^Read only/ }).closest("label")
    ).not.toHaveTextContent("asked");
  });

  it.each([
    [
      "site",
      "Claude asked to write drafts and submit for review too. On this site AI apps can only read for now; someone who manages AI access can change that in Settings › AI › Access.",
    ],
    [
      "role",
      "Claude asked to write drafts and submit for review too. Your role can’t create drafts, so it can only read.",
    ],
  ] as const)(
    "is Read only, fixed, where the %s has no drafts, with the reason only if the app asked for them",
    async (draftsWithheld, why) => {
      const only = { levels: ["read"], draftsWithheld } as const;
      sdk.read.mockResolvedValue(asks(only));
      const first = render(<ConsentPage />);
      await cardOpened();
      expect(screen.queryByRole("radio")).toBeNull();
      expect(
        screen.getByRole("group", { name: "What Claude may do" })
      ).toHaveTextContent(/Read only.*Change nothing\./);
      expect(page()).toContain(why);
      first.unmount();
      await open(asks({ ...only, asked: { level: "read" } }));
      expect(page()).not.toContain("asked to write drafts");
      fireEvent.click(button("Allow"));
      expect(sdk.write.mock.calls[0]?.[0].body.ceiling.level).toBe("read");
    }
  );
});

describe("what it can see", () => {
  it("is everything the person can read until they choose, and exactly their choice after", async () => {
    sdk.write.mockResolvedValue({ redirectTo: "https://claude.ai/cb?code=c" });
    await open();
    expect(page()).toContain("All 3 collections and Singles you can read");
    expect(page()).toContain("Collections added later aren’t included.");
    const choose = button("Choose");
    expect(choose).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("checkbox")).toBeNull();

    fireEvent.click(choose);
    expect(button("Done")).toHaveAttribute("aria-expanded", "true");
    const singles = within(screen.getByRole("group", { name: "Singles" }));
    expect(singles.getAllByRole("checkbox")).toHaveLength(1);
    // The row is outlined, since a ticked box hides its own focus.
    expect(singles.getByRole("checkbox").closest("label")).toHaveClass(
      "focus-within:outline-2",
      "focus-within:outline-ring"
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Pages" }));
    expect(page()).toContain("2 of 3 collections and Singles");
    fireEvent.click(
      screen.getByRole("radio", {
        name: /^Read, write drafts and submit for review/,
      })
    );
    fireEvent.click(button("Allow"));

    expect(sdk.write).toHaveBeenCalledExactlyOnceWith({
      plugin: "@nextlyhq/plugin-mcp",
      mount: "root",
      path: "/mcp/oauth/grant",
      body: {
        request: "h.t",
        decision: "allow",
        ceiling: { level: "draft", collections: ["blog", "hours"] },
        details: "d".repeat(64),
      },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Back to Claude" })
    );
    expect(leave).toHaveBeenCalledExactlyOnceWith(
      "https://claude.ai/cb?code=c"
    );
  });

  it("names each collection it covers, also when it is all of them", async () => {
    await open();
    fireEvent.click(button("Allow"));
    expect(sdk.write.mock.calls[0]?.[0].body.ceiling).toEqual({
      level: "read",
      collections: ["blog", "pages", "hours"],
    });
  });

  it("must be something: Allow waits, stays reachable and says why", async () => {
    await open();
    fireEvent.click(button("Choose"));
    for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
    const allow = button("Allow");
    expect(allow).toHaveAttribute("aria-disabled", "true");
    expect(allow).toHaveAccessibleDescription("Choose at least one.");
    expect(screen.getByRole("alert")).toHaveTextContent("Choose at least one.");
    fireEvent.click(allow);
    expect(sdk.write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Pages" }));
    expect(allow).not.toHaveAttribute("aria-disabled");
    fireEvent.click(allow);
    expect(sdk.write).toHaveBeenCalledOnce();
  });

  it("can't be all where that is more than one app may be given", async () => {
    await open(asks({ mostContent: 2 }));
    expect(page()).toContain(
      "You can read 3 collections and Singles. An app can be given 2 at most, so choose which."
    );
    expect(page()).not.toContain("All 3");
    // Nothing was done wrong yet, so nothing interrupts.
    expect(screen.getByText("Choose at least one.")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes.map(box => box.getAttribute("aria-checked"))).toEqual([
      "false",
      "false",
      "false",
    ]);
    expect(button("Allow")).toHaveAttribute("aria-disabled", "true");
    for (const box of boxes) fireEvent.click(box);
    expect(button("Allow")).toHaveAccessibleDescription("Choose 2 at most.");
    fireEvent.click(boxes[0]!);
    expect(button("Allow")).not.toHaveAttribute("aria-disabled");
  });

  it("is nothing for a person who can read nothing, whose one button tells the app no", async () => {
    await open(asks({ content: [], levels: ["read"], draftsWithheld: "role" }));
    expect(page()).toContain(
      "There’s nothing Claude could read as you. Your role can’t read any collections or Singles on this site. Ask an owner if you need access."
    );
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    const back = button("Go back to Claude");
    expect(back).toHaveClass("whitespace-normal", "h-auto", "min-h-11");
    fireEvent.click(back);
    expect(sdk.write.mock.calls[0]?.[0].body).toEqual({
      request: "h.t",
      decision: "deny",
    });
  });
});

describe("the two answers", () => {
  it("are Don't allow first, then Allow, which is never focused for the person", async () => {
    await open();
    expect(isBefore(button("Don’t allow"), button("Allow"))).toBe(true);
    expect(document.activeElement).not.toBe(button("Allow"));
    expect(page()).toContain(
      "Stays connected for up to 90 days. Disconnect it any time in Settings › AI › Access."
    );
  });

  it("send one answer, however often they are pressed", async () => {
    let answered = (_: { redirectTo: string }) => {};
    sdk.write.mockReturnValue(
      new Promise(resolve => {
        answered = resolve;
      })
    );
    await open();
    fireEvent.click(button("Don’t allow"));
    expect(button("Don’t allow")).toBeDisabled();
    expect(button("Allow")).toBeDisabled();
    fireEvent.click(button("Allow"));
    fireEvent.click(button("Don’t allow"));
    expect(sdk.write).toHaveBeenCalledOnce();
    await act(async () => answered({ redirectTo: "https://claude.ai/cb" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Claude wasn’t connected"
    );
  });

  it("are asked again, as things are now, when what was shown has changed", async () => {
    await open();
    sdk.write.mockRejectedValueOnce(
      Object.assign(new Error("What you can read has changed."), {
        code: "MCP_SIGN_IN_CONTENT_NOT_OFFERED",
        status: 409,
      })
    );
    sdk.read.mockResolvedValue(asks({ content: CONTENT.slice(0, 2) }));
    fireEvent.click(button("Allow"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "What you can read has changed."
    );
    expect(page()).toContain("All 2 collections and Singles you can read");
    expect(leave).not.toHaveBeenCalled();
    expect(button("Allow")).toBeEnabled();
  });

  /** The site refuses each answer: what the person can read has changed. */
  const changesEachTime = () =>
    sdk.write.mockRejectedValue(
      Object.assign(new Error("What you can read has changed."), {
        code: "MCP_SIGN_IN_CONTENT_NOT_OFFERED",
        status: 409,
      })
    );
  /** Press Allow, with the site then asking about `next`. */
  async function allowed(next: Partial<AskAnswer>): Promise<void> {
    sdk.read.mockResolvedValue(asks(next));
    await act(async () => {
      fireEvent.click(button("Allow"));
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "What you can read has changed."
    );
  }
  const [BLOG, PAGES, HOURS] = CONTENT as [
    AskAnswer["content"][number],
    AskAnswer["content"][number],
    AskAnswer["content"][number],
  ];
  const isTicked = (name: string) =>
    screen.getByRole("checkbox", { name }).getAttribute("aria-checked");

  it("keep what the person chose each time they are asked again, and tick nothing new", async () => {
    await open(asks({ content: [BLOG, PAGES] }));
    changesEachTime();
    fireEvent.click(screen.getByRole("radio", { name: /write drafts/ }));
    fireEvent.click(button("Choose"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Pages" }));
    await allowed({ content: CONTENT });

    // The list is open, since the choice isn't all of it.
    expect(page()).toContain("1 of 3 collections and Singles");
    expect(["Blog posts", "Pages", "Opening hours"].map(isTicked)).toEqual([
      "true",
      "false",
      "false",
    ]);
    expect(screen.getByRole("radio", { name: /write drafts/ })).toHaveProperty(
      "checked",
      true
    );
    await allowed({ content: CONTENT });
    expect(sdk.write.mock.calls.map(([sent]) => sent.body.ceiling)).toEqual([
      { level: "draft", collections: ["blog"] },
      { level: "draft", collections: ["blog"] },
    ]);
  });

  it("are asked on a card of its own each time, also for the same reason", async () => {
    await open(asks({ content: [BLOG, PAGES] }));
    changesEachTime();
    await allowed({ content: [BLOG] });
    expect(page()).toContain("The one thing you can read");
    expect(button("Choose")).toBeDefined();
    await allowed({ content: [BLOG, HOURS] });
    expect(button("Done")).toHaveAttribute("aria-expanded", "true");
    expect(["Blog posts", "Opening hours"].map(isTicked)).toEqual([
      "true",
      "false",
    ]);
  });

  it("wait where nothing that was chosen is left, and are Read only where drafts are gone", async () => {
    await open(asks({ content: [BLOG] }));
    changesEachTime();
    fireEvent.click(screen.getByRole("radio", { name: /write drafts/ }));
    await allowed({
      content: [HOURS],
      levels: ["read"],
      draftsWithheld: "role",
    });
    const allow = button("Allow");
    expect(allow).toHaveAttribute("aria-disabled", "true");
    expect(allow).toHaveAccessibleDescription("Choose at least one.");
    fireEvent.click(screen.getByRole("checkbox", { name: "Opening hours" }));
    fireEvent.click(allow);
    expect(sdk.write.mock.lastCall?.[0].body.ceiling).toEqual({
      level: "read",
      collections: ["hours"],
    });
  });
});

describe("Allow", () => {
  it("isn't drawn, nor anything asked, before the site and the page's own address have answered", async () => {
    let headers = (_: Response) => {};
    own.mockReturnValue(
      new Promise(resolve => {
        headers = resolve;
      })
    );
    sdk.read.mockResolvedValue(asks());
    render(<ConsentPage />);
    await act(async () => {});
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Checking the app…");
    await act(async () => headers(covered()));
    expect(button("Allow")).toBeEnabled();
    expect(own).toHaveBeenCalledExactlyOnceWith(window.location.href, {
      method: "HEAD",
      cache: "no-store",
      credentials: "same-origin",
    });
  });

  it.each([
    ["the headers let another site frame the page", async () => new Response()],
    [
      "its own address can't be asked",
      async () => {
        throw new Error("offline");
      },
    ],
  ])("isn't drawn where %s; one sentence says why", async (_what, answers) => {
    own.mockImplementation(answers);
    await open();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(screen.getByRole("note")).toHaveTextContent(
      /^“Allow” isn’t shown, because another website could show this page/
    );
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "https://nextlyhq.com/docs/configuration/nextly-config#pages-nobody-may-frame"
    );
    fireEvent.click(button("Don’t allow"));
    expect(sdk.write.mock.calls[0]?.[0].body.decision).toBe("deny");
  });

  it.each([
    ["with something to allow", asks()],
    ["with nothing to allow", asks({ content: [], levels: ["read"] })],
  ])(
    "nor anything else to press or choose is drawn inside a frame, whatever the headers: %s",
    async (_what, answer) => {
      const top = vi.spyOn(window, "top", "get").mockReturnValue({} as Window);
      await open(answer);
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.queryByRole("radio")).toBeNull();
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(screen.getByRole("note")).toHaveTextContent(
        /^“Allow” isn’t shown, because another website could show this page/
      );
      top.mockRestore();
    }
  );
});

describe("the request", () => {
  it("is read under the endpoint's own path, by the handle in the address", async () => {
    sdk.config.mockReturnValue({ endpoint: "/agents/door" });
    await open();
    expect(sdk.read).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        plugin: "@nextlyhq/plugin-mcp",
        mount: "root",
        path: "/agents/door/oauth/request?request=h.t",
      })
    );
    sdk.config.mockReturnValue({ endpoint: "/mcp" });
  });

  it("isn't read before the admin knows where the plugin answers", async () => {
    sdk.config.mockReturnValue(undefined);
    render(<ConsentPage />);
    await act(async () => {});
    expect(sdk.read).not.toHaveBeenCalled();
    sdk.config.mockReturnValue({ endpoint: "/mcp" });
  });

  it("is asked about again when the page is come back to as it was left", async () => {
    const shown = (persisted: boolean) =>
      window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
    const { unmount } = render(<ConsentPage />);
    shown(false);
    expect(again).not.toHaveBeenCalled();
    shown(true);
    expect(again).toHaveBeenCalledOnce();
    unmount();
    shown(true);
    expect(again).toHaveBeenCalledOnce();
  });

  it("can be begun again by another person, from the bar", async () => {
    await open();
    expect(screen.getByRole("main")).toHaveAttribute(
      "data-next-person",
      "/admin/api/mcp/oauth/authorize?client_id=x"
    );
  });

  it("that was the app's own mistake says who the app is and leaves only on a click", async () => {
    await open({
      status: "return",
      app: WEB_APP,
      redirectTo: "https://claude.ai/cb?error=invalid_scope",
    });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "“Claude” can’t be connected"
    );
    expect(page()).toContain("App details published by claude.ai");
    expect(page()).toContain("Sends you back to claude.ai");
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(leave).not.toHaveBeenCalled();
    const back = button("Go back to Claude");
    // A long name takes another line instead of running out of the card.
    expect(back).toHaveClass("whitespace-normal", "h-auto", "min-h-11");
    fireEvent.click(back);
    expect(leave).toHaveBeenCalledExactlyOnceWith(
      "https://claude.ai/cb?error=invalid_scope"
    );
    expect(sdk.write).not.toHaveBeenCalled();
  });
});

describe("how it went", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Open the page, press `name`, and let the site take the answer. */
  async function answer(name: string, before = () => {}): Promise<void> {
    sdk.read.mockResolvedValue(asks());
    sdk.write.mockResolvedValue({ redirectTo: "https://claude.ai/cb?x=1" });
    render(<ConsentPage />);
    await act(async () => {});
    before();
    await act(async () => {
      fireEvent.click(button(name));
    });
  }

  it.each([
    [
      "all, to read",
      () => {},
      "It can read all 3 collections and Singles on Harbor Café, as you.",
    ],
    [
      "some, with drafts",
      () => {
        fireEvent.click(screen.getByRole("radio", { name: /write drafts/ }));
        fireEvent.click(button("Choose"));
        fireEvent.click(screen.getByRole("checkbox", { name: "Pages" }));
      },
      "It can read, write drafts and submit for review in 2 of 3 collections and Singles on Harbor Café, as you.",
    ],
  ])("is said after Allow: %s", async (_what, choose, granted) => {
    await answer("Allow", choose);
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent("Claude is connected");
    expect(document.activeElement).toBe(heading);
    // Read with the heading, which is where the person is put.
    expect(heading).toHaveAccessibleDescription(
      `${granted} Taking you back to Claude…`
    );
    // In another tab, so that this one can go back to the app meanwhile.
    const access = screen.getByRole("link", {
      name: "Settings › AI › Access (opens in a new tab)",
    });
    expect(access).toHaveAttribute("href", "/admin/settings/ai/access");
    expect(access).toHaveAttribute("target", "_blank");
    // Underlined are the words alone: no space before the full stop.
    expect(access.textContent).toBe("Settings › AI › Access");
  });

  it("is said after Don't allow", async () => {
    await answer("Don’t allow");
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent("Claude wasn’t connected");
    expect(heading).toHaveAccessibleDescription(
      "Nothing was shared, and Claude has been told. Taking you back to Claude…"
    );
    expect(button("Back to Claude")).toHaveClass(
      "whitespace-normal",
      "h-auto",
      "min-h-11"
    );
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("then goes back to the app by itself, after a moment to read it", async () => {
    await answer("Allow");
    act(() => void vi.advanceTimersByTime(LEAVES_AFTER_MS - 1));
    expect(leave).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(leave).toHaveBeenCalledExactlyOnceWith("https://claude.ai/cb?x=1");
    // The app may be slow to open: its code isn't sent again meanwhile.
    fireEvent.click(button("Back to Claude"));
    expect(leave).toHaveBeenCalledOnce();
  });

  it("or at once, by the button, and then not by itself too", async () => {
    await answer("Don’t allow");
    fireEvent.click(button("Back to Claude"));
    expect(leave).toHaveBeenCalledExactlyOnceWith("https://claude.ai/cb?x=1");
    act(() => void vi.advanceTimersByTime(LEAVES_AFTER_MS));
    expect(leave).toHaveBeenCalledOnce();
  });
});

describe("a request that can't go on", () => {
  /** The site refuses the request with `code`. */
  const refused = (code: string, data?: Record<string, unknown>) =>
    Object.assign(new Error("Refused."), {
      status: 403,
      code,
      data,
      requestId: "req_7f3a",
    });

  async function openRefused(error: unknown): Promise<void> {
    sdk.read.mockRejectedValue(error);
    render(<ConsentPage />);
    await cardOpened();
  }

  const CLOSED = "MCP_SIGN_IN_CLOSED";
  it.each([
    ["MCP_SIGN_IN_EXPIRED", {}, "This request has expired", "last 10 minutes"],
    [
      "MCP_SIGN_IN_USED",
      {},
      "This request was already used",
      "Each request works once.",
    ],
    [
      "MCP_SIGN_IN_RETURN_REFUSED",
      {},
      "This app can’t be sent back safely",
      "to an address it didn’t register",
    ],
    [
      "MCP_SIGN_IN_APP_UNKNOWN",
      {},
      "The app couldn’t be connected",
      "Harbor Café doesn’t know this app",
    ],
    [
      "MCP_SIGN_IN_APP_UNUSABLE",
      {},
      "This app can’t be connected",
      "Only whoever makes the app can change that.",
    ],
    [
      "MCP_SIGN_IN_NOT_ALLOWED",
      {},
      "You can’t connect AI apps to Harbor Café",
      "This site lets only some roles connect AI apps, and yours isn’t one of them. Nothing was shared with the app.",
    ],
    [
      "MCP_SIGN_IN_APP_BLOCKED",
      { name: "Notes Helper" },
      "Notes Helper is blocked on Harbor Café",
      "This site doesn’t let anyone connect this app. Nothing was shared.",
    ],
    [
      "MCP_SIGN_IN_OFF",
      {},
      "Sign-in is off",
      "No AI app can connect to this site yet.",
    ],
    [
      CLOSED,
      { reason: "off", mayChange: false },
      "AI apps can’t connect to Harbor Café",
      "Someone with “Manage AI access” can turn it on in Settings › AI › Access. You can close this tab.",
    ],
    [
      CLOSED,
      { reason: "paused", mayChange: false },
      "AI apps can’t connect right now",
      "Connecting works again once someone with “Manage AI access” resumes them.",
    ],
  ])(
    "says so for %s %o, with nothing to press and nobody sent on",
    async (code, data, heading, line) => {
      await openRefused(refused(code, data));
      const title = screen.getByRole("heading", { level: 1 });
      expect(title).toHaveTextContent(heading);
      expect(document.activeElement).toBe(title);
      expect(page()).toContain(line);
      expect(title).toHaveAccessibleDescription(expect.stringContaining(line));
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.queryByRole("link")).toBeNull();
      expect(leave).not.toHaveBeenCalled();
      // The app isn't checked, so nothing else can name it.
      expect(page()).not.toContain("Claude");
      const details = screen.getByText("Technical details").closest("details");
      expect(details).not.toHaveAttribute("open");
      expect(details).toHaveTextContent(`${code} · Request ID req_7f3a`);
    }
  );

  it.each(["off", "paused"])(
    "leads whoever may change it to where they can: %s",
    async reason => {
      await openRefused(refused(CLOSED, { reason, mayChange: true }));
      expect(
        screen.getByRole("link", { name: "Open AI access" })
      ).toHaveAttribute("href", "/admin/settings/ai/access");
    }
  );

  it.each([
    ["the app's details", refused("MCP_SIGN_IN_APP_NOT_CHECKED")],
    ["what the site can say now", refused("MCP_SIGN_IN_TRY_AGAIN")],
    ["a fault", refused("INTERNAL_ERROR")],
    ["a lost connection", new Error("Failed to fetch")],
    ["a code that names something else", refused("constructor")],
  ])("can be tried again where it may pass: %s", async (_what, error) => {
    await openRefused(error);
    expect(page()).toMatch(/nothing was shared/i);
    sdk.read.mockResolvedValue(asks());
    await act(async () => {
      fireEvent.click(button("Try again"));
    });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "“Claude” wants to connect to Harbor Café"
    );
    expect(sdk.read).toHaveBeenCalledTimes(2);
  });

  it("asks again, once it can, with what the person had chosen", async () => {
    await open();
    fireEvent.click(button("Choose"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Pages" }));
    sdk.write.mockRejectedValueOnce(new Error("Failed to fetch"));
    await act(async () => {
      fireEvent.click(button("Allow"));
    });
    await act(async () => {
      fireEvent.click(button("Try again"));
    });
    expect(screen.getByRole("checkbox", { name: "Pages" })).toHaveAttribute(
      "aria-checked",
      "false"
    );
    expect(page()).toContain("2 of 3 collections and Singles");
    fireEvent.click(button("Allow"));
    expect(sdk.write.mock.lastCall?.[0].body.ceiling.collections).toEqual([
      "blog",
      "hours",
    ]);
  });

  it("is told the same when only the answer is refused", async () => {
    await open();
    sdk.write.mockRejectedValueOnce(refused("MCP_SIGN_IN_USED"));
    await act(async () => {
      fireEvent.click(button("Allow"));
    });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "This request was already used"
    );
  });
});
