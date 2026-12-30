/**
 * An install that serves sign-in, for the suites that go through it: the
 * parts this package doesn't ship stood in for, the people who use it, and
 * the steps an AI app and a person's browser take, each through the
 * dispatcher that serves the routes.
 *
 * The site is at `https://cms.example.com`, and the app is one with a
 * published document at `https://chat.example.net`. Each suite that boots
 * from here calls {@link endInstall} after every test.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createHash } from "node:crypto";

import type {
  AiAppPasses,
  PluginContext,
  PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  type CreateTestNextlyOptions,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { buildClaims, signAccessToken } from "nextly/auth";
import { defineCollection, defineSingle, text } from "nextly/config";
import { createDynamicHandlers } from "nextly/runtime";
import { expect, vi } from "vitest";

import { connectionRecorder } from "../../connections/recorder";
import type { ClientDocumentFetcher } from "../../oauth/document-fetch";
import type { AiAccess } from "../../oauth/sign-in/access";
import type {
  ConnectionRecorder,
  NewConnection,
  SignInParts,
} from "../../oauth/sign-in/parts";
import { buildMcpPlugin } from "../../plugin";
import { ownerOf, permissionId, type Handlers } from "../helpers";

export const HOST = "cms.example.com";
export const ISSUER: string = `https://${HOST}`;
export const RESOURCE: string = `${ISSUER}/admin/api/mcp`;
export const CLIENT_ID = "https://chat.example.net/oauth/client.json";
export const REDIRECT = "https://chat.example.net/callback";
/** On this computer: an app picks its port each time it runs. */
export const LOOPBACK = "http://127.0.0.1:33418/callback";
const CONSENT_PAGE = "/admin/connect-ai-app";
const PLUGIN = "@nextlyhq/plugin-mcp";

/** A PKCE verifier and its S256 challenge. */
export const VERIFIER: string = "v".repeat(20) + "-._~" + "7".repeat(24);
export const CHALLENGE: string = createHash("sha256")
  .update(VERIFIER)
  .digest("base64url");

const CSRF = "c".repeat(64);

/** What the site holds: what a person may let an app into. */
export const CONTENT: Pick<CreateTestNextlyOptions, "collections" | "singles"> =
  {
    collections: ["posts", "pages"].map(slug =>
      defineCollection({
        slug,
        labels: { singular: slug, plural: `All ${slug}` },
        fields: [text({ name: "title" })],
      })
    ),
    singles: [
      defineSingle({
        slug: "homepage",
        label: { singular: "Home page" },
        fields: [text({ name: "title" })],
      }),
    ],
  };

/** The least a person can allow: to read one collection. */
export const READ_POSTS: { level: "read"; collections: string[] } = {
  level: "read",
  collections: ["posts"],
};

/** How a caller authenticates: headers to add to a request. */
export type Credential = Record<string, string>;

/** A session cookie for `userId`, with the admin's CSRF token. */
export async function sessionOf(
  userId: string,
  email: string
): Promise<Credential> {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email,
      name: email,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET ?? ""
  );
  return {
    cookie: `nextly_session=${token}; nextly_csrf=${CSRF}`,
    "x-csrf-token": CSRF,
    origin: ISSUER,
  };
}

/**
 * The recorder this package ships, watched: what it was told to record and to
 * take back, so a suite can say so without reading the table.
 */
class WatchedRecorder implements ConnectionRecorder {
  readonly connections: Map<string, NewConnection> = new Map();
  readonly discarded: string[] = [];

  async record(
    ctx: PluginRouteContext,
    connection: NewConnection
  ): Promise<void> {
    await connectionRecorder.record(ctx, connection);
    this.connections.set(connection.connectionId, connection);
  }

  stands: ConnectionRecorder["stands"] = (ctx, connectionId) =>
    connectionRecorder.stands(ctx, connectionId);

  renewed: ConnectionRecorder["renewed"] = (ctx, connectionId, ends) =>
    connectionRecorder.renewed(ctx, connectionId, ends);

  ended: ConnectionRecorder["ended"] = (ctx, connectionId, because) =>
    connectionRecorder.ended(ctx, connectionId, because);

  endAll: ConnectionRecorder["endAll"] = (ctx, which) =>
    connectionRecorder.endAll(ctx, which);

  endBeyondMost: ConnectionRecorder["endBeyondMost"] = (ctx, connectionId) =>
    connectionRecorder.endBeyondMost(ctx, connectionId);

  lastShown: ConnectionRecorder["lastShown"] = (ctx, userId, clientId) =>
    connectionRecorder.lastShown(ctx, userId, clientId);

  async discard(ctx: PluginRouteContext, connectionId: string): Promise<void> {
    await connectionRecorder.discard(ctx, connectionId);
    this.connections.delete(connectionId);
    this.discarded.push(connectionId);
  }
}

/** The app's published document. */
export const APP_DOCUMENT: {
  readonly client_id: string;
  readonly client_name: string;
  readonly redirect_uris: readonly string[];
  readonly token_endpoint_auth_method: string;
} = {
  client_id: CLIENT_ID,
  client_name: "Chat Helper",
  redirect_uris: [REDIRECT, LOOPBACK],
  token_endpoint_auth_method: "none",
};

/**
 * What a test may set about the install while it runs, as sign-in's own parts
 * answer it. Core reads the site's stored settings besides, which
 * {@link siteOpens} and {@link siteLetsConnect} change: here AI access starts at
 * Drafts, and every role {@link anotherPerson} makes is let in.
 */
export interface Site {
  /** The AI access setting, as sign-in is told it. */
  aiAccess: AiAccess;
  /**
   * The people who may not connect an app, by id, as sign-in is told it.
   * Judged from the session of the request asking.
   */
  readonly mayNotConnect: Set<string>;
}

export interface SignInInstall {
  readonly handle: TestNextly;
  readonly ctx: PluginContext;
  readonly handlers: Handlers;
  readonly recorder: WatchedRecorder;
  readonly fetchDocument: ReturnType<typeof vi.fn<ClientDocumentFetcher>>;
  readonly site: Site;
  readonly owner: Credential;
  readonly ownerId: string;
  readonly passes: AiAppPasses;
}

let current: TestNextly | undefined;

/** Take down the install a test booted. */
export async function endInstall(): Promise<void> {
  await current?.destroy();
  current = undefined;
  vi.unstubAllEnvs();
}

/** A database that outlives a start, and where the start writes its files. */
export type KeptSite = Required<
  Pick<CreateTestNextlyOptions, "adapter" | "basePath">
>;

/**
 * Boot an install with every sign-in part, `parts` in place of the usual
 * ones, on a site configured at `address`, or with no address when null. On a
 * database of its own, or on `kept`: as it was left by a start whose owner
 * `ownerId` names, or empty. With {@link CONTENT}, or `content` in its place.
 */
export async function bootSignIn(
  dialect: TestDialect,
  parts: Partial<SignInParts> = {},
  address: string | null = ISSUER,
  {
    kept,
    ownerId: known,
    content = CONTENT,
  }: {
    kept?: KeptSite;
    ownerId?: string;
    content?: Pick<
      CreateTestNextlyOptions,
      "collections" | "singles" | "localization"
    >;
  } = {}
): Promise<SignInInstall> {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", address ?? undefined);
  const recorder = new WatchedRecorder();
  const site: Site = {
    aiAccess: { level: "drafts", paused: false },
    mayNotConnect: new Set(),
  };
  const fetchDocument = vi.fn<ClientDocumentFetcher>(async () => ({
    outcome: "answered",
    status: 200,
    contentType: "application/json",
    cacheControl: null,
    body: JSON.stringify(APP_DOCUMENT),
  }));
  const plugin = buildMcpPlugin(
    { enabled: true, allowedHosts: [HOST] },
    {
      recorder,
      aiAccess: async () => site.aiAccess,
      mayConnect: async (ctx, request) => {
        const person = await ctx.auth.currentUser(request);
        return person !== null && !site.mayNotConnect.has(person.id);
      },
      consentPage: CONSENT_PAGE,
      fetchDocument,
      storageHosts: () => ["media.example.org"],
      ...parts,
    }
  );
  let captured: PluginContext | undefined;
  const handle = await createTestNextly({
    dialect,
    ...kept,
    ...content,
    pluginConsent: { rawSql: [], aiAppPasses: [PLUGIN] },
    plugins: [
      {
        ...plugin,
        init: async ctx => {
          captured = ctx;
          await plugin.init?.(ctx);
        },
      },
    ],
  });
  current = handle;
  const passes = captured?.auth.aiAppPasses;
  if (captured === undefined || passes === undefined) {
    throw new Error("the plugin did not start with its passes");
  }
  const ownerId = known ?? (await ownerOf(handle));
  const handlers = createDynamicHandlers();
  const owner = await sessionOf(ownerId, "owner@example.com");
  if (known === undefined) {
    await siteOpens({ handlers, owner }, "off", "drafts");
  }
  return {
    handle,
    ctx: captured,
    handlers,
    recorder,
    fetchDocument,
    site,
    owner,
    ownerId,
    passes,
  };
}

/** The site's settings on AI apps, by their address under the handler mount. */
type SiteSetting = "ai-access" | "ai-access/who-may-connect";

/** Ask for a setting, or change it, as the site's owner does in the admin. */
async function setting(
  install: Pick<SignInInstall, "handlers" | "owner">,
  method: "GET" | "PATCH",
  path: SiteSetting,
  body?: unknown
): Promise<Record<string, unknown>> {
  const answer = await install.handlers[method](
    new Request(`${ISSUER}/admin/api/${path}`, {
      method,
      headers: {
        host: HOST,
        "content-type": "application/json",
        ...install.owner,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ params: path.split("/") }) }
  );
  const text = await answer.text();
  expect(answer.status, text).toBe(200);
  return JSON.parse(text) as Record<string, unknown>;
}

/** Change the site's AI access from one level to another, as core reads it. */
export async function siteOpens(
  install: Pick<SignInInstall, "handlers" | "owner">,
  from: string,
  to: string
): Promise<void> {
  await setting(install, "PATCH", "ai-access", { from, to });
}

/** Change who may connect AI apps, from whatever it is now. */
export async function siteLetsConnect(
  install: Pick<SignInInstall, "handlers" | "owner">,
  choose: (roleIds: readonly string[]) => Record<string, unknown>
): Promise<void> {
  const path = "ai-access/who-may-connect";
  const { choice, version } = await setting(install, "GET", path);
  const { roleIds = [] } = choice as { roleIds?: readonly string[] };
  await setting(install, "PATCH", path, { version, to: choose(roleIds) });
}

/** The Direct API members {@link anotherPerson} uses, typed as called. */
interface PeopleApi {
  users: {
    create(a: { data: Record<string, unknown> }): Promise<{
      item: { id: string };
    }>;
  };
  roles: {
    create(a: { data: Record<string, unknown> }): Promise<{
      item: { id: string };
    }>;
  };
}

/**
 * Another signed-in person, in a role of their own that holds the permissions
 * `holding` names: to read the posts, unless it says otherwise. The site lets
 * that role connect AI apps.
 */
export async function anotherPerson(
  install: SignInInstall,
  who = "second",
  holding: readonly string[] = ["read-posts"]
): Promise<{ readonly id: string; readonly credential: Credential }> {
  const api = install.handle.nextly as unknown as PeopleApi;
  const permissionIds: string[] = [];
  for (const slug of holding) {
    permissionIds.push(await permissionId(install.handle, slug));
  }
  const role = await api.roles.create({
    data: {
      name: `Role of ${who}`,
      slug: `role-of-${who}`,
      permissionIds,
    },
  });
  await siteLetsConnect(install, roleIds => ({
    who: "chosen",
    roleIds: [...roleIds, role.item.id],
  }));
  const created = await api.users.create({
    data: {
      email: `${who}@example.com`,
      password: "Password123!",
      name: who,
      isActive: true,
      roles: [role.item.id],
    },
  });
  const { id } = created.item;
  return { id, credential: await sessionOf(id, `${who}@example.com`) };
}

/** One request to a route under the endpoint's path. */
export async function call(
  install: Pick<SignInInstall, "handlers">,
  method: "GET" | "POST" | "DELETE",
  path: string,
  init: {
    credential?: Credential;
    search?: string;
    body?: BodyInit;
    type?: string;
  } = {}
): Promise<Response> {
  const headers: Record<string, string> = { host: HOST, ...init.credential };
  if (init.type !== undefined) headers["content-type"] = init.type;
  const search = init.search ? `?${init.search}` : "";
  return install.handlers[method](
    new Request(`${ISSUER}/admin/api/mcp${path}${search}`, {
      method,
      headers,
      ...(init.body === undefined ? {} : { body: init.body }),
    }),
    {
      params: Promise.resolve({
        params: ["mcp", ...path.split("/").filter(part => part !== "")],
      }),
    }
  );
}

/** The parameters an app sends to authorize, with `changes` made. */
export function authorizeParams(
  changes: Record<string, string | undefined> = {}
): string {
  const params = new URLSearchParams();
  const whole = {
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    state: "state-1",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: RESOURCE,
    scope: "read drafts",
    ...changes,
  };
  for (const [name, value] of Object.entries(whole)) {
    if (value !== undefined) params.set(name, value);
  }
  return params.toString();
}

/** Begin a request as a signed-in person; the handle the consent page opens with. */
export async function begin(
  install: SignInInstall,
  changes: Record<string, string | undefined> = {},
  credential: Credential = install.owner
): Promise<string> {
  const answer = await call(install, "GET", "/oauth/authorize", {
    credential,
    search: authorizeParams(changes),
  });
  expect(answer.status, await answer.clone().text()).toBe(302);
  const to = new URL(answer.headers.get("location") ?? "", ISSUER);
  expect(to.pathname).toBe(CONSENT_PAGE);
  const handle = to.searchParams.get("request");
  expect(handle).toBeTruthy();
  return handle ?? "";
}

/** A JSON answer: its status and body. */
export interface Answer {
  readonly status: number;
  readonly json: Record<string, unknown>;
  readonly headers: Headers;
}

async function answerOf(response: Response): Promise<Answer> {
  return {
    status: response.status,
    headers: response.headers,
    json: (await response.json()) as Record<string, unknown>,
  };
}

/** The code of a refusal. */
export function codeOf(answer: Answer): unknown {
  return (answer.json.error as { code?: unknown } | undefined)?.code;
}

/** What the consent page is shown for `handle`. */
export async function look(
  install: SignInInstall,
  handle: string,
  credential: Credential = install.owner
): Promise<Answer> {
  return answerOf(
    await call(install, "GET", "/oauth/request", {
      credential,
      search: new URLSearchParams({ request: handle }).toString(),
    })
  );
}

/** Send the person's answer. */
export async function decide(
  install: SignInInstall,
  body: Record<string, unknown>,
  credential: Credential = install.owner
): Promise<Answer> {
  return answerOf(
    await call(install, "POST", "/oauth/grant", {
      credential,
      type: "application/json",
      body: JSON.stringify(body),
    })
  );
}

/** Look at `handle` as the page does, then allow what it shows. */
export async function allow(
  install: SignInInstall,
  handle: string,
  ceiling: Record<string, unknown> = READ_POSTS,
  credential: Credential = install.owner
): Promise<Answer> {
  const shown = await look(install, handle, credential);
  expect(shown.status, JSON.stringify(shown.json)).toBe(200);
  return decide(
    install,
    {
      request: handle,
      decision: "allow",
      ceiling,
      details: shown.json.details,
    },
    credential
  );
}

/** The answer an app reads from the address a person is sent back to. */
export function appAnswer(answer: Answer): Record<string, string> {
  expect(answer.status, JSON.stringify(answer.json)).toBe(200);
  const to = new URL(String(answer.json.redirectTo));
  return Object.fromEntries(to.searchParams);
}

/** The header a test names a caller's address in, once {@link tellAddresses} is on. */
const ADDRESS = "x-test-address";

/** Have the install tell callers apart, by the address a test gives them. */
export function tellAddresses(install: SignInInstall): void {
  const { limits } = install.ctx;
  if (limits === undefined) throw new Error("the plugin has no limits");
  vi.spyOn(limits, "clientKey").mockImplementation(request =>
    request.headers.get(ADDRESS)
  );
}

/** A form posted to the token endpoint, from `address` where one is given. */
export async function tokenRequest(
  install: SignInInstall,
  form: Record<string, string | undefined>,
  address?: string
): Promise<Answer> {
  const body = new URLSearchParams();
  for (const [name, value] of Object.entries(form)) {
    if (value !== undefined) body.set(name, value);
  }
  return answerOf(
    await call(install, "POST", "/oauth/token", {
      ...(address === undefined ? {} : { credential: { [ADDRESS]: address } }),
      type: "application/x-www-form-urlencoded",
      body: body.toString(),
    })
  );
}

/** Exchange `code` as the app it was given to does, with `changes` made. */
export function exchange(
  install: SignInInstall,
  code: string,
  changes: Record<string, string | undefined> = {},
  address?: string
): Promise<Answer> {
  return tokenRequest(
    install,
    {
      grant_type: "authorization_code",
      code,
      code_verifier: VERIFIER,
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      resource: RESOURCE,
      ...changes,
    },
    address
  );
}

/** Renew with `refreshToken` as the app does, with `changes` made. */
export function refresh(
  install: SignInInstall,
  refreshToken: string,
  changes: Record<string, string | undefined> = {},
  address?: string
): Promise<Answer> {
  return tokenRequest(
    install,
    {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: CLIENT_ID,
      ...changes,
    },
    address
  );
}

/** An app connected from authorize to tokens. */
export async function connected(
  install: SignInInstall,
  ceiling?: Record<string, unknown>,
  credential?: Credential
): Promise<{ accessToken: string; refreshToken: string }> {
  const { code } = appAnswer(
    await allow(
      install,
      await begin(install, {}, credential),
      ceiling,
      credential
    )
  );
  const tokens = await exchange(install, code ?? "");
  expect(tokens.status, String(tokens.json.error)).toBe(200);
  return {
    accessToken: String(tokens.json.access_token),
    refreshToken: String(tokens.json.refresh_token),
  };
}

/**
 * Whether the door is to take `accessToken`, and if not, why: core's refusal,
 * or `ended` for one core still takes whose connection is ended on record.
 */
export async function standing(
  install: SignInInstall,
  accessToken: string
): Promise<string> {
  const checked = await install.passes.check(accessToken, {
    audience: RESOURCE,
  });
  if (!checked.ok) return checked.reason;
  return (await connectionRecorder.stands(
    install.ctx as PluginRouteContext,
    checked.pass.connectionId
  ))
    ? "stands"
    : "ended";
}

/** An app added by hand that returns to this computer. */
export async function addedByHand(
  install: SignInInstall
): Promise<{ id: string; clientId: string }> {
  const added = await call(install, "POST", "/apps", {
    credential: install.owner,
    type: "application/json",
    body: JSON.stringify({ name: "Desk", redirectUris: [LOOPBACK] }),
  });
  return ((await added.json()) as { item: { id: string; clientId: string } })
    .item;
}

/** The audit rows of `kind`, their metadata read. */
export async function auditRows(
  install: SignInInstall,
  kind: string
): Promise<Record<string, unknown>[]> {
  const rows = await install.handle.adapter.select<{ metadata: unknown }>(
    "audit_log",
    { where: { and: [{ column: "kind", op: "=", value: kind }] } }
  );
  return rows.map(({ metadata }) =>
    typeof metadata === "string"
      ? (JSON.parse(metadata) as Record<string, unknown>)
      : ((metadata ?? {}) as Record<string, unknown>)
  );
}
