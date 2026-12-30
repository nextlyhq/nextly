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
    Object.entries(tabs(signIn, address)).map(([id, tab]) => [
      id,
      tab.shown.by,
    ])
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
    expect(copied(tabs("on").codex)).toEqual([
      `[mcp_servers.harborcafe-com]\nurl = "${ADDRESS}"`,
      "codex mcp login harborcafe-com",
    ]);
  });
});

describe("the steps with a key", () => {
  it("begin by making an agent's key, and never hold one", () => {
    for (const tab of appTabs({ address: ADDRESS, signIn: "off" })) {
      if (tab.shown.by !== "key") continue;
      expect(stepsOf(tab)[0]?.says, tab.name).toContain("**Agent's key**");
      for (const value of copied(tab)) {
        // The key's name in the environment, or a place to type it.
        const bearer = /Bearer (.+?)['"]/.exec(value)?.[1];
        if (bearer === undefined) continue;
        expect(bearer, tab.name).toMatch(
          /^(?:\$\{(?:env:)?NEXTLY_API_KEY\}|<the key>)$/
        );
      }
    }
  });

  it("keep the key's name from the shell, so the key itself isn't saved", () => {
    expect(copied(tabs("off")["claude-code"]).at(-1)).toBe(
      `claude mcp add --transport http harborcafe-com ${ADDRESS} --header 'Authorization: Bearer \${NEXTLY_API_KEY}'`
    );
  });
});

describe("a file's entry and a command", () => {
  it.each(["on", "off"] as const)(
    "hold this site's address, and are whole (signing in %s)",
    signIn => {
      for (const tab of appTabs({ address: ADDRESS, signIn })) {
        for (const value of copied(tab).filter(each => each.startsWith("{"))) {
          const { mcpServers } = JSON.parse(value) as {
            mcpServers: Record<string, { url?: string; httpUrl?: string }>;
          };
          expect(Object.keys(mcpServers), tab.name).toEqual(["harborcafe-com"]);
          const site = mcpServers["harborcafe-com"];
          expect(site?.url ?? site?.httpUrl, tab.name).toBe(ADDRESS);
        }
      }
    }
  );

  it("quote an address a shell would read as more than one word", () => {
    const [commands] = copied(
      tabs("on", "https://a.com/x;rm%20-rf$(id)'/mcp")["claude-code"]
    );
    expect(commands).toBe(
      `claude mcp add --transport http a-com 'https://a.com/x;rm%20-rf$(id)'\\''/mcp'\nclaude mcp login a-com`
    );
  });
});
