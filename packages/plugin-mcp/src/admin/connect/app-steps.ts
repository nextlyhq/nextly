/**
 * How each AI app is given this site's address, as the app's own documentation
 * says it. The one place in the page that names apps.
 *
 * An app connects by signing in, where the site has that and the app's own
 * documentation says how, and otherwise with an API key. Each app is shown the
 * steps that work on the site as it is set up now, or why there are none.
 *
 * Above each app stand the pages its steps were read on, on 30 December 2026,
 * so that checking them again starts there. A command, a file's entry or an
 * address is a value of its own, to copy whole. None ever holds a key.
 *
 * @module admin/connect/app-steps
 */

/** Something to copy whole, and what it is. */
interface Copied {
  readonly label: string;
  readonly value: string;
}

/** One step: a sentence (`parts.tsx`'s marks in it), and what it has to copy. */
interface Step {
  readonly says: string;
  readonly copies?: readonly Copied[];
}

/** The steps an app is shown, or why it has none here. */
type Shown =
  | { readonly by: "signing-in" | "key"; readonly steps: readonly Step[] }
  | { readonly by: "nothing"; readonly why: string };

/** An app's tab. */
export interface AppTab {
  readonly id: string;
  readonly name: string;
  /** What to know of the app however it connects. */
  readonly note?: string;
  readonly shown: Shown;
}

/** The site, as the steps name it. */
interface Site {
  /** The MCP endpoint's whole address. */
  readonly address: string;
  /** The site's name in an app's own list. */
  readonly name: string;
  /**
   * The origin whose admin the app's address belongs to, where the reader has
   * the admin open on another; null where they are on it.
   */
  readonly adminAt: string | null;
}

interface App {
  readonly id: string;
  readonly name: string;
  readonly note?: string;
  /** It calls the site from its maker's servers, not from the person's computer. */
  readonly callsFromAfar?: true;
  readonly signingIn?: (site: Site) => readonly Step[];
  readonly withKey?: (site: Site) => readonly Step[];
}

/**
 * A name for the site in an app's list, from the address's host alone: letters,
 * digits and hyphens, so it stands unquoted in a command or a file.
 */
export function shortNameOf(address: string): string {
  const host = new URL(address).hostname.replace(/^www\./, "");
  const name = host.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "");
  return name.toLowerCase().slice(0, 40).replace(/-+$/, "") || "site";
}

/** Whether `address` is on the reader's own computer. */
function isOnThisComputer(address: string): boolean {
  const { hostname } = new URL(address);
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    /^127(?:\.\d+){3}$/.test(hostname)
  );
}

/** `value` as one word of a POSIX shell, whatever it holds. */
const inShell = (value: string): string =>
  /^[\w:/.@%+=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;

const json = (value: unknown): string => JSON.stringify(value, null, 2);

/** The header an app sends a key in, with the key as `key` names it. */
const headers = (key: string) => ({ Authorization: `Bearer ${key}` });

/** Stands where a person types the key itself. */
const THE_KEY = "<the key>";

const makeKey = ({ adminAt }: Site): Step => ({
  says: `In ${
    adminAt === null ? "this admin" : `the admin at \`${adminAt}\``
  }, open **Settings › API Keys**, make a key with **Agent's key** on, and copy it. If you can’t open that page, ask someone who can.`,
});

/** For apps started from a terminal, whose files hold the key's name alone. */
const KEEP_KEY: Step = {
  says: "In a terminal, run this, paste the key and press Enter. Start the app from the same terminal.",
  copies: [
    {
      label: "macOS and Linux",
      value: "read -rs NEXTLY_API_KEY && export NEXTLY_API_KEY",
    },
    {
      label: "PowerShell on Windows",
      // Plain `Read-Host` shows what is pasted; `-MaskInput` is not in 5.1.
      value:
        "$env:NEXTLY_API_KEY = [Net.NetworkCredential]::new('', (Read-Host 'Key' -AsSecureString)).Password",
    },
  ],
};

/** What a person meets once an app sends them here: the last step of each. */
const ALLOW: Step = {
  says: "This site opens in your browser. It says which app is asking and where it sends you back. Choose what the app may do and what it can see, then press **Allow**.",
};

/** For an app that asks for a client ID, and where it returns. */
const addedByHand = ({ adminAt }: Site, returnsTo: string): Step => ({
  says: `Someone who manages AI access chooses **Add an app by hand** on this page${
    adminAt === null ? "" : ` of the admin at \`${adminAt}\``
  }, with this return address, and gives you the client ID.`,
  copies: [{ label: "Return address", value: returnsTo }],
});

/** Stands where a person types the client ID. */
const CLIENT_ID = "nextly-app-…";
const GEMINI_RETURNS_TO = "http://localhost:7777/oauth/callback";
const GROK_BUILD_RETURNS_TO = "http://localhost:8787/callback";

/** Every app, in the order of the tabs. */
const APPS: readonly App[] = [
  {
    // https://claude.com/docs/connectors/custom/add-unlisted.md
    // https://claude.com/docs/connectors/building/authentication.md
    id: "claude",
    name: "Claude",
    callsFromAfar: true,
    signingIn: () => [
      {
        says: "Open **Customize › Connectors**, choose **Add**, then **Add custom connector**. On a Team or Enterprise plan, an Owner adds it first, in **Organization settings › Connectors**.",
      },
      {
        says: "Paste the address and continue. Choose **OAuth** or **Sign in now**, whichever is there, and leave the client as it is.",
      },
      { says: "Choose **Add**, then **Connect**." },
      ALLOW,
    ],
    withKey: site => [
      makeKey(site),
      {
        says: "Open **Customize › Connectors**, choose **Add**, then **Add custom connector**. On a Team or Enterprise plan, an Owner adds it in **Organization settings › Connectors** and everyone uses the same key, so make it read-only.",
      },
      {
        says: "Paste the address, continue, and give it a name.",
      },
      {
        says: "Choose **API key**, paste the key, and send it as **Authorization: Bearer**. If that isn’t there, choose **No sign-in** and, under **Request headers**, give `authorization` the value `Bearer`, a space and the key.",
      },
      { says: "Choose **Add**." },
    ],
  },
  {
    // https://developers.openai.com/api/docs/guides/custom-mcp-server.md
    // https://help.openai.com/en/articles/12584461
    id: "chatgpt",
    name: "ChatGPT",
    note: "On the web, on Business, Enterprise and Edu plans. On Business, only admins and owners can add one. The ChatGPT desktop app connects as **Codex** does: see that tab.",
    callsFromAfar: true,
    signingIn: () => [
      {
        says: "Open **Plugins**, choose the plus button, then **Add custom MCP server**.",
      },
      {
        says: "Give it a name and paste the address under **Connection**. Choose **OAuth**. If it asks how ChatGPT identifies itself, choose **CIMD**, and leave the client ID and secret empty.",
      },
      {
        says: "Read the warning, tick **I understand and want to continue**, choose **Create as a plugin**, and install it.",
      },
      ALLOW,
    ],
  },
  {
    // https://code.claude.com/docs/en/mcp.md
    id: "claude-code",
    name: "Claude Code",
    signingIn: ({ address, name }) => [
      {
        says: `Run this in a terminal. If you added this site with a key before, run \`claude mcp remove ${name}\` first.`,
        copies: [
          {
            label: "Commands",
            value: `claude mcp add --transport http ${name} ${inShell(address)}\nclaude mcp login ${name}`,
          },
        ],
      },
      ALLOW,
    ],
    withKey: site => [
      makeKey(site),
      KEEP_KEY,
      {
        says: "In the same terminal, add the site. With the single quotes, the key’s name is saved and not the key.",
        copies: [
          {
            label: "Command",
            value: `claude mcp add --transport http ${site.name} ${inShell(site.address)} --header 'Authorization: Bearer \${NEXTLY_API_KEY}'`,
          },
        ],
      },
      { says: `Run \`claude mcp get ${site.name}\` to see that it connected.` },
    ],
  },
  {
    // https://learn.chatgpt.com/docs/extend/mcp.md
    id: "codex",
    name: "Codex",
    note: "The ChatGPT desktop app reads the same file.",
    signingIn: ({ address, name }) => [
      {
        says: "Add this to `~/.codex/config.toml`:",
        copies: [
          {
            label: "config.toml",
            value: `[mcp_servers.${name}]\nurl = ${JSON.stringify(address)}`,
          },
        ],
      },
      {
        says: "Run this in a terminal. In the desktop app, choose **Authenticate** beside the site instead.",
        copies: [{ label: "Command", value: `codex mcp login ${name}` }],
      },
      ALLOW,
    ],
    withKey: site => [
      makeKey(site),
      KEEP_KEY,
      {
        says: "Add this to `~/.codex/config.toml`. It holds the key’s name, never the key.",
        copies: [
          {
            label: "config.toml",
            value: `[mcp_servers.${site.name}]\nurl = ${JSON.stringify(site.address)}\nbearer_token_env_var = "NEXTLY_API_KEY"`,
          },
        ],
      },
      {
        says: "Start `codex` in the same terminal and type `/mcp`: the site is in the list.",
      },
    ],
  },
  {
    // https://docs.grok.com/build/agents-window/mcp.md
    // https://docs.grok.com/build/agents-window/help/customization/mcp.md
    id: "grok-build",
    name: "Grok Build",
    note: "Formerly Cursor. Its files keep their old names.",
    signingIn: site => [
      addedByHand(site, GROK_BUILD_RETURNS_TO),
      {
        says: "Add this to `~/.cursor/mcp.json`, with the client ID in it:",
        copies: [
          {
            label: "mcp.json",
            value: json({
              mcpServers: {
                [site.name]: { url: site.address, auth: { CLIENT_ID } },
              },
            }),
          },
        ],
      },
      { says: "Restart Grok Build, and sign in when it asks." },
      ALLOW,
    ],
    withKey: site => [
      makeKey(site),
      {
        says: "Set the key as `NEXTLY_API_KEY` where Grok Build can read it, such as your shell profile.",
      },
      {
        says: "Add this to `~/.cursor/mcp.json`:",
        copies: [
          {
            label: "mcp.json",
            value: json({
              mcpServers: {
                [site.name]: {
                  url: site.address,
                  headers: headers("${env:NEXTLY_API_KEY}"),
                },
              },
            }),
          },
        ],
      },
      { says: "Restart Grok Build. The site is under **Customize › MCPs**." },
    ],
  },
  {
    // https://github.com/microsoft/vscode-docs/blob/main/docs/agent-customization/mcp-servers.md
    // https://github.com/microsoft/vscode-docs/blob/main/docs/agents/reference/mcp-configuration.md
    id: "vs-code",
    name: "VS Code",
    note: "For chats with GitHub Copilot.",
    withKey: site => [
      makeKey(site),
      KEEP_KEY,
      {
        says: "Add this to `~/.copilot/mcp-config.json`:",
        copies: [
          {
            label: "mcp-config.json",
            value: json({
              mcpServers: {
                [site.name]: {
                  type: "http",
                  url: site.address,
                  headers: headers("${NEXTLY_API_KEY}"),
                  tools: ["*"],
                },
              },
            }),
          },
        ],
      },
      {
        says: "Close VS Code and start it from that terminal with `code .`. Run **Chat: Open Customizations** and choose **MCP Servers**: the site is in the list.",
      },
    ],
  },
  {
    // https://docs.devin.ai/desktop/devin-local/customizations.md
    // https://docs.devin.ai/cli/extensibility/mcp/configuration.md
    id: "devin-desktop",
    name: "Devin Desktop",
    note: "Formerly Windsurf.",
    withKey: site => [
      makeKey(site),
      {
        says: "In your project, add this to `.devin/mcp_config.local.json`, with the key in it. Devin keeps that file out of git: run `git status` before you commit, and see that it isn’t listed. For every project, use `~/.config/devin/mcp_config.json` instead.",
        copies: [
          {
            label: "mcp_config.local.json",
            value: json({
              mcpServers: {
                [site.name]: { url: site.address, headers: headers(THE_KEY) },
              },
            }),
          },
        ],
      },
      { says: "Refresh the list under **Customize › MCPs**." },
    ],
  },
  {
    // https://antigravity.google/docs/mcp/
    id: "antigravity",
    name: "Antigravity",
    signingIn: () => [
      {
        says: "Open **Plugins › Installed** and find **MCP Servers**. Choose **+**, then **+ Custom**.",
      },
      {
        says: "Paste the address, continue, and give it a name. Leave **OAuth client** at **Automatic** and choose **Add**.",
      },
      { says: "Choose **Authenticate** beside the site." },
      ALLOW,
      {
        says: "Copy the code you are shown, paste it into **Enter authorization code** and choose **Submit**.",
      },
    ],
    withKey: site => [
      makeKey(site),
      {
        says: "Open **Plugins › Installed** and find **MCP Servers**. Choose **+**, then **+ Custom**.",
      },
      { says: "Paste the address, continue, and give it a name." },
      {
        says: "Under **Other options**, choose **+ Add extra header**. The name is `Authorization`, and the value is `Bearer`, a space and the key.",
      },
      { says: "Choose **Add**." },
    ],
  },
  {
    // https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md
    id: "gemini-cli",
    name: "Gemini CLI",
    note: "For organisations with Gemini Code Assist, and paid API keys.",
    signingIn: site => [
      addedByHand(site, GEMINI_RETURNS_TO),
      {
        says: "Add this to `~/.gemini/settings.json`, with the client ID in it:",
        copies: [
          {
            label: "settings.json",
            value: json({
              mcpServers: {
                [site.name]: {
                  httpUrl: site.address,
                  oauth: {
                    enabled: true,
                    clientId: CLIENT_ID,
                    redirectUri: GEMINI_RETURNS_TO,
                  },
                },
              },
            }),
          },
        ],
      },
      { says: `Start \`gemini\` and type \`/mcp auth ${site.name}\`.` },
      ALLOW,
    ],
    withKey: site => [
      makeKey(site),
      {
        says: "Add this to `~/.gemini/settings.json`, with the key in it. Don’t share that file.",
        copies: [
          {
            label: "settings.json",
            value: json({
              mcpServers: {
                [site.name]: {
                  httpUrl: site.address,
                  headers: headers(THE_KEY),
                },
              },
            }),
          },
        ],
      },
      { says: "Run `gemini mcp list`: the site is connected." },
    ],
  },
  {
    // https://www.perplexity.ai/help-center/en/articles/13915507-adding-custom-remote-connectors
    id: "perplexity",
    name: "Perplexity",
    callsFromAfar: true,
    withKey: site => [
      makeKey(site),
      {
        says: "Open **Plugins**. Choose **Add custom**, then **Add MCP connector**, then **Remote**. An administrator can add it for the whole organisation, in **Organization settings › Connectors**: everyone uses the same key, so make it read-only.",
      },
      { says: "Give it a name and paste the address." },
      {
        says: "Open **Advanced**, set **Authentication** to **API Key**, and paste the key without `Bearer`. Leave **Transport** at **Streamable HTTP**.",
      },
      {
        says: "Tick the box about the risks and choose **Add as plugin**. If its page shows **Connect**, choose that.",
      },
    ],
  },
];

/** What `app` is shown on this site. */
function shownFor(app: App, site: Site, signIn: "on" | "off"): Shown {
  if (app.callsFromAfar && isOnThisComputer(site.address)) {
    return {
      by: "nothing",
      why: `${app.name} calls your site over the internet, so it can’t reach one on your own computer. Connect it to the site where it is deployed.`,
    };
  }
  if (signIn === "on" && app.signingIn !== undefined) {
    return { by: "signing-in", steps: app.signingIn(site) };
  }
  if (app.withKey !== undefined) {
    return { by: "key", steps: app.withKey(site) };
  }
  return {
    by: "nothing",
    why: `${app.name} has no place for a key. It connects by signing in, which is off on this site.`,
  };
}

/** A tab for each app, with what works on the site at `address` now. */
export function appTabs({
  address,
  signIn,
  adminAt = null,
}: {
  readonly address: string;
  readonly signIn: "on" | "off";
  readonly adminAt?: string | null;
}): readonly AppTab[] {
  const site = { address, name: shortNameOf(address), adminAt };
  return APPS.map(app => ({
    id: app.id,
    name: app.name,
    ...(app.note === undefined ? {} : { note: app.note }),
    shown: shownFor(app, site, signIn),
  }));
}
