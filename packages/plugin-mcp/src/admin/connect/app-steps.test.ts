/**
 * Each app is shown the steps that work on the site as it is: by signing in
 * where the site has that, with a key otherwise, and none where neither can
 * work. They are made for this site's address alone, and nothing in an address
 * can end the command or the file it stands in.
 */
import { describe, expect, it } from "vitest";

import { appTabs, shortNameOf, type AppTab } from "./app-steps";

const ADDRESS = "https://harborcafe.com/admin/api/mcp";
const LOCAL = "http://localhost:3000/admin/api/mcp";

const tabs = (signIn: "on" | "off", address = ADDRESS) =>
  Object.fromEntries(appTabs({ address, signIn }).map(tab => [tab.id, tab]));

/** Everything a tab says, and everything it has to copy. */
const stepsOf = (tab: AppTab | undefined) =>
  tab === undefined || tab.shown.by === "nothing" ? [] : tab.shown.steps;
const said = (tab: AppTab | undefined) =>
  stepsOf(tab)
    .map(step => step.says)
    .join("\n");
const copied = (tab: AppTab | undefined) =>
  stepsOf(tab).flatMap(step => (step.copies ?? []).map(each => each.value));

/** How each app connects, by its id. */
const ways = (signIn: "on" | "off", address?: string) =>
  Object.fromEntries(
    Object.entries(tabs(signIn, address)).map(([id, tab]) => [id, tab.shown.by])
  );

describe("a site's short name", () => {
  it.each([
    [ADDRESS, "harborcafe-com"],
    ["https://www.example.co.uk/admin/api/mcp", "example-co-uk"],
    [LOCAL, "localhost"],
    ["https://xn--caf-dma.example/admin/api/mcp", "xn-caf-dma-example"],
    ["http://[::1]:3000/admin/api/mcp", "1"],
    [`https://${"a".repeat(60)}.com/mcp`, "a".repeat(40)],
  ])("of %s is %s", (address, name) => {
    expect(shortNameOf(address)).toBe(name);
  });
});

describe("how each app connects", () => {
  it("is by signing in where the site has that, and with a key for an app whose documentation doesn't say how", () => {
    expect(ways("on")).toEqual({
      claude: "signing-in",
      chatgpt: "signing-in",
      "claude-code": "signing-in",
      codex: "signing-in",
      "grok-build": "signing-in",
      "vs-code": "key",
      "devin-desktop": "key",
      antigravity: "signing-in",
      "gemini-cli": "signing-in",
      perplexity: "key",
    });
  });

  it("is with a key while signing in is off, and not at all for an app with no place for one", () => {
    const { chatgpt, ...others } = ways("off");
    expect(chatgpt).toBe("nothing");
    expect(new Set(Object.values(others))).toEqual(new Set(["key"]));
    expect(tabs("off").chatgpt?.shown).toMatchObject({
      why: expect.stringContaining("which is off on this site"),
    });
  });

  it.each(["on", "off"] as const)(
    "is not at all for an app that calls from its maker's servers, on a site on this computer (signing in %s)",
    signIn => {
      const none = Object.entries(ways(signIn, LOCAL))
        .filter(([, by]) => by === "nothing")
        .map(([id]) => id);
      expect(none).toEqual(["claude", "chatgpt", "perplexity"]);
      expect(tabs(signIn, LOCAL).claude?.shown).toMatchObject({
        why: expect.stringContaining("on your own computer"),
      });
    }
  );
});

describe("the steps by signing in", () => {
  it("end at this site's own page, and speak of no key", () => {
    for (const tab of appTabs({ address: ADDRESS, signIn: "on" })) {
      if (tab.shown.by !== "signing-in") continue;
      expect(said(tab), tab.name).toContain("then press **Allow**");
      expect(said(tab), tab.name).not.toContain("API key");
      expect(copied(tab).join("\n"), tab.name).not.toMatch(
        /NEXTLY_API_KEY|Bearer/
      );
    }
  });

  it("begin by adding the app by hand for one that asks for a client ID, with the address it returns to", () => {
    const begins = appTabs({ address: ADDRESS, signIn: "on" })
      .filter(tab => said(tab).includes("Add an app by hand"))
      .map(tab => [tab.id, stepsOf(tab)[0]?.copies?.[0]?.value]);
    expect(begins).toEqual([
      ["grok-build", "http://localhost:8787/callback"],
      ["gemini-cli", "http://localhost:7777/oauth/callback"],
    ]);
    // The file names the very address the app was added with.
    expect(copied(tabs("on")["gemini-cli"])[1]).toContain(
      '"redirectUri": "http://localhost:7777/oauth/callback"'
    );
  });

  it("give the terminal apps their commands", () => {
    expect(copied(tabs("on")["claude-code"])).toEqual([
      `claude mcp add --transport http harborcafe-com ${ADDRESS}\nclaude mcp login harborcafe-com`,
    ]);
    // A name can't be added twice.
    expect(said(tabs("on")["claude-code"])).toContain(
      "If you added this site with a key before, run `claude mcp remove harborcafe-com` first."
    );
    expect(copied(tabs("on").codex)).toEqual([
      `[mcp_servers.harborcafe-com]\nurl = "${ADDRESS}"`,
      "codex mcp login harborcafe-com",
    ]);
  });
});

describe("the steps with a key", () => {
  it("begin by making an agent's key", () => {
    const withKey = appTabs({ address: ADDRESS, signIn: "off" }).filter(
      tab => tab.shown.by === "key"
    );
    expect(withKey).toHaveLength(9);
    for (const tab of withKey) {
      expect(stepsOf(tab)[0]?.says, tab.name).toContain("**Agent's key**");
    }
  });

  it("ask for the key without showing it, on Windows too", () => {
    const [unix, windows, ...others] = copied(tabs("off").codex);
    expect(unix).toBe("read -rs NEXTLY_API_KEY && export NEXTLY_API_KEY");
    expect(windows).toMatch(/^\$env:NEXTLY_API_KEY = .*-AsSecureString/);
    expect(others).toHaveLength(1);
  });

  it("say where one key serves everyone, and to make that one read-only", () => {
    const shared = appTabs({ address: ADDRESS, signIn: "off" })
      .filter(tab =>
        /everyone uses the same key, so make it read-only/.test(said(tab))
      )
      .map(tab => tab.id);
    expect(shared).toEqual(["claude", "perplexity"]);
  });

  it("put a key typed into a project's file in the one git leaves out", () => {
    const devin = said(tabs("off")["devin-desktop"]);
    const own = devin.indexOf("`.devin/mcp_config.local.json`");
    expect(own).toBeGreaterThan(-1);
    expect(devin.indexOf("`~/.config/devin/mcp_config.json`")).toBeGreaterThan(
      own
    );
  });

  it("keep the key's name from the shell, so the key itself isn't saved", () => {
    expect(copied(tabs("off")["claude-code"]).at(-1)).toBe(
      `claude mcp add --transport http harborcafe-com ${ADDRESS} --header 'Authorization: Bearer \${NEXTLY_API_KEY}'`
    );
  });
});

describe("a file's entry and a command", () => {
  /** The entry each app that has one is given, by the app: whole, as its file holds it. */
  const entries = (signIn: "on" | "off") =>
    Object.fromEntries(
      Object.entries(tabs(signIn)).flatMap(([id, tab]) =>
        copied(tab)
          .filter(value => value.startsWith("{"))
          .map(value => {
            const { mcpServers } = JSON.parse(value) as {
              mcpServers: Record<string, unknown>;
            };
            expect(Object.keys(mcpServers), id).toEqual(["harborcafe-com"]);
            return [id, mcpServers["harborcafe-com"]];
          })
      )
    );
  // Written out for each app, since each reads other words and takes a key in
  // another way: one app's in another's file connects to nothing.
  const VS_CODE = {
    type: "http",
    url: ADDRESS,
    headers: { Authorization: "Bearer ${NEXTLY_API_KEY}" },
    tools: ["*"],
  };
  const DEVIN = {
    url: ADDRESS,
    headers: { Authorization: "Bearer <the key>" },
  };

  it("are each app's own with a key", () => {
    expect(entries("off")).toEqual({
      "grok-build": {
        url: ADDRESS,
        headers: { Authorization: "Bearer ${env:NEXTLY_API_KEY}" },
      },
      "vs-code": VS_CODE,
      "devin-desktop": DEVIN,
      "gemini-cli": {
        httpUrl: ADDRESS,
        headers: { Authorization: "Bearer <the key>" },
      },
    });
    expect(copied(tabs("off").codex).at(-1)).toBe(
      `[mcp_servers.harborcafe-com]\nurl = "${ADDRESS}"\nbearer_token_env_var = "NEXTLY_API_KEY"`
    );
  });

  it("are each app's own by signing in", () => {
    expect(entries("on")).toEqual({
      "grok-build": { url: ADDRESS, auth: { CLIENT_ID: "nextly-app-…" } },
      "vs-code": VS_CODE,
      "devin-desktop": DEVIN,
      "gemini-cli": {
        httpUrl: ADDRESS,
        oauth: {
          enabled: true,
          clientId: "nextly-app-…",
          redirectUri: "http://localhost:7777/oauth/callback",
        },
      },
    });
  });

  it("quote an address a shell would read as more than one word", () => {
    const [commands] = copied(
      tabs("on", "https://a.com/x;rm%20-rf$(id)'/mcp")["claude-code"]
    );
    expect(commands).toBe(
      `claude mcp add --transport http a-com 'https://a.com/x;rm%20-rf$(id)'\\''/mcp'\nclaude mcp login a-com`
    );
  });
});

describe("the admin a key is made in, and an app added in", () => {
  const says = (adminAt: string | null, id: string, signIn: "on" | "off") =>
    stepsOf(
      appTabs({ address: ADDRESS, signIn, adminAt }).find(tab => tab.id === id)
    )[0]?.says;

  it("is this one where apps connect to the address it is open on", () => {
    expect(says(null, "codex", "off")).toContain("In this admin, open");
    expect(says(null, "gemini-cli", "on")).toContain("on this page, with");
  });

  it("is named where it is another", () => {
    const at = "https://harborcafe.com";
    expect(says(at, "codex", "off")).toContain(
      `In the admin at \`${at}\`, open`
    );
    expect(says(at, "gemini-cli", "on")).toContain(
      `on this page of the admin at \`${at}\`, with`
    );
  });
});
