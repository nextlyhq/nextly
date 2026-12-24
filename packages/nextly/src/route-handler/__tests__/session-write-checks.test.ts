/**
 * Every write the built-in REST router serves is asked the session-write
 * checks before any work, read off the router itself rather than a list of
 * route names.
 *
 * The router's table is `parseRestRoute`, which has no list to read, so it is
 * enumerated from its own words: every string its source compares a path
 * segment with, grown a segment at a time from each prefix the parser
 * answers, with an id where a segment names one. Each distinct write it
 * answers, by method, service and operation, then goes through the real
 * handler three ways, each answered before any route runs:
 *
 * - a session cookie from an origin the app does not accept: `CSRF_FAILED`;
 * - the same session from the app's own origin with a `text/plain` body: 415
 *   (or, on a route listed as taking its own bytes, neither), which shows the
 *   refusal above is the origin's, not something refusing everything;
 * - no cookie from that other origin with the same body: 415, which shows
 *   the origin is asked only of a write the session authenticates.
 *
 * The writes the router answers before its table, by a literal path, are
 * read off `routeHandler.ts` and sent the first way. A route added to the
 * table or before it is enumerated with no edit here, and refused unless an
 * exemption in `SESSION_WRITE_CHECK_EXEMPTIONS` covers it.
 *
 * The handlers the package exports for an app to mount itself, read off its
 * `exports` (every `nextly/api/*` entry), are sent the same writes: each
 * write one exports, and each write a handler factory there makes, must be
 * refused from an origin the app does not accept, and an exported write must
 * refuse a `text/plain` body from the app's own origin.
 *
 * Only the session's account check (answering yes) and the service boot and
 * dispatcher are stood in for: no request here reaches a route.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("../../auth/session/session-standing", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../auth/session/session-standing")
  >()),
  sessionTokenIsCurrent: async () => true,
}));

vi.mock("..", async importOriginal => ({
  ...(await importOriginal<typeof import("..")>()),
  ensureServicesInitialized: async () => undefined,
  getDispatcher: async () => ({
    dispatch: async () => ({ success: true, status: 200, data: {} }),
  }),
}));

import { isValueSegment } from "../../api/rest-operations/match";
import { REST_OPERATIONS } from "../../api/rest-operations/table";
import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { createDynamicHandlers } from "../../routeHandler";
import { _resetEnvCache } from "../../shared/lib/env";
import { sanitizeConfig } from "../../shared/types/config";
import {
  RAW_BODY_ROUTES,
  SESSION_WRITE_CHECK_EXEMPTIONS,
} from "../request/session-write-checks";
import { parseRestRoute } from "../route-parser";

const SECRET = "a-test-secret-of-at-least-thirty-two-characters";
const ORIGINAL_DB_DIALECT = process.env.DB_DIALECT;
process.env.DB_DIALECT = "sqlite";
process.env.NEXTLY_SECRET = SECRET;
_resetEnvCache();

afterAll(() => {
  if (ORIGINAL_DB_DIALECT === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = ORIGINAL_DB_DIALECT;
});

const OWN_ORIGIN = "http://localhost";
const OTHER_ORIGIN = "http://localhost:3423";
const VERBS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const WRITES = ["POST", "PUT", "PATCH", "DELETE"] as const;
type Write = (typeof WRITES)[number];
/** A segment standing for an id or slug the path names. */
const ID = "id-1";
/** The deepest path the router serves is seven segments. */
const MAX_DEPTH = 8;

function source(relative: string): string {
  return readFileSync(
    fileURLToPath(new URL(relative, import.meta.url)),
    "utf8"
  );
}

/**
 * Every lowercase string literal in the route parser and its route modules, and every literal
 * segment of the operations table's paths: the router answers the table's resources from that
 * table, so their words are read from it rather than from any source text.
 */
function routerWords(): string[] {
  const routesDir = fileURLToPath(new URL("../routes/", import.meta.url));
  const files = [
    source("../route-parser.ts"),
    ...readdirSync(routesDir)
      .filter(name => name.endsWith(".ts") && !name.includes(".test."))
      .map(name => readFileSync(`${routesDir}${name}`, "utf8")),
  ];
  const words = new Set<string>();
  for (const text of files) {
    for (const match of text.matchAll(/"([a-z_][a-z0-9_-]*)"/g)) {
      words.add(match[1] as string);
    }
  }
  for (const operation of REST_OPERATIONS) {
    for (const part of operation.path) {
      if (!isValueSegment(part)) words.add(part);
    }
  }
  return [...words];
}

function answers(params: string[], verb: string) {
  const parsed = parseRestRoute(params, verb);
  return parsed.service && parsed.method ? parsed : null;
}

/**
 * What the parser answers for this prefix, and for it with one or two ids
 * after it, by every verb: `""` where it answers nothing at all.
 */
function outcomes(params: string[]): string {
  const said: string[] = [];
  for (const tail of [[], [ID], [ID, ID]]) {
    for (const verb of VERBS) {
      const parsed = answers([...params, ...tail], verb);
      said.push(parsed ? `${parsed.service}.${parsed.method}` : "");
    }
  }
  return said.some(Boolean) ? said.join("|") : "";
}

interface RoutedWrite {
  verb: Write;
  service: string;
  method: string;
  params: string[];
}

/**
 * Whether anything is answered at or below this prefix: there, after one or
 * two ids, or after one more of `words`, as `/files/:slug/uploads` is
 * answered only after the word that follows a slug.
 */
function leadsSomewhere(params: string[], words: readonly string[]): boolean {
  return (
    outcomes(params) !== "" ||
    words.some(word => outcomes([...params, word]) !== "")
  );
}

/** Note each write the parser answers at `params`, the first path kept. */
function noteWrites(params: string[], found: Map<string, RoutedWrite>): void {
  for (const verb of WRITES) {
    const parsed = answers(params, verb);
    if (parsed === null) continue;
    const key = `${verb} ${parsed.service}.${parsed.method}`;
    if (found.has(key)) continue;
    found.set(key, {
      verb,
      service: parsed.service!,
      method: parsed.method!,
      params,
    });
  }
}

/**
 * The prefixes one segment longer worth following. The id goes on wherever
 * anything follows it. A word goes on only where it routes differently from
 * an id there: a word read as a slug or an id would repeat the id's branch
 * once per word.
 */
function longerPrefixes(
  params: string[],
  words: readonly string[]
): string[][] {
  const asId = outcomes([...params, ID]);
  const longer = leadsSomewhere([...params, ID], words)
    ? [[...params, ID]]
    : [];
  for (const word of words) {
    const said = outcomes([...params, word]);
    if (said !== "" && said !== asId) longer.push([...params, word]);
  }
  return longer;
}

/** Every distinct write the router's table answers, with one path for each. */
function enumerateWrites(): RoutedWrite[] {
  const words = routerWords();
  const found = new Map<string, RoutedWrite>();
  let frontier = words
    .filter(word => leadsSomewhere([word], words))
    .map(word => [word]);
  for (let depth = 1; depth <= MAX_DEPTH && frontier.length > 0; depth += 1) {
    for (const params of frontier) noteWrites(params, found);
    frontier =
      depth === MAX_DEPTH
        ? []
        : frontier.flatMap(params => longerPrefixes(params, words));
  }
  // The operations table's own rows, each asked at its path with an id for every value: the
  // router answers them from that table, and growing a segment at a time from the root does
  // not reach the deepest of them (a suggestion's accept: seven segments, three ids).
  for (const operation of REST_OPERATIONS) {
    noteWrites(
      operation.path.map(part => (isValueSegment(part) ? ID : part)),
      found
    );
  }
  return [...found.values()];
}

/** The literal paths `routeHandler.ts` answers before its route table. */
function literalBranches(): string[][] {
  const text = source("../../routeHandler.ts");
  const first = new Set<string>();
  const second = new Set<string>();
  for (const m of text.matchAll(/params(?:List)?\[0\] === "([^"]+)"/g)) {
    first.add(m[1] as string);
  }
  for (const m of text.matchAll(/params(?:List)?\[1\] === "([^"]+)"/g)) {
    second.add(m[1] as string);
  }
  const paths: string[][] = [];
  for (const a of first) {
    paths.push([a]);
    for (const b of second) paths.push([a, b]);
  }
  return paths;
}

function exempt(verb: string, params: readonly string[]): boolean {
  return SESSION_WRITE_CHECK_EXEMPTIONS.some(
    exemption => exemption.covers?.(verb, params) === true
  );
}

function isRawBody(route: RoutedWrite): boolean {
  return RAW_BODY_ROUTES.some(
    raw => raw.service === route.service && raw.method === route.method
  );
}

const handlers = createDynamicHandlers({
  config: sanitizeConfig({ collections: [], rateLimit: { enabled: false } }),
});

async function sessionCookie(): Promise<string> {
  const token = await signAccessToken(
    buildClaims({
      userId: "u-1",
      email: "u-1@example.com",
      name: "u-1",
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    SECRET
  );
  return `nextly_session=${token}`;
}

interface Sent {
  status: number | "threw";
  code?: string;
}

async function send(
  verb: Write,
  params: string[],
  headers: Record<string, string>,
  body: string
): Promise<Sent> {
  try {
    const response = await handlers[verb](
      new Request(`${OWN_ORIGIN}/api/${params.join("/")}`, {
        method: verb,
        headers,
        body,
      }),
      { params: Promise.resolve({ params }) }
    );
    const text = await response.text();
    let code: string | undefined;
    try {
      code = (JSON.parse(text) as { error?: { code?: string } }).error?.code;
    } catch {
      code = undefined;
    }
    return { status: response.status, code };
  } catch {
    return { status: "threw" };
  }
}

const label = (route: { verb: string; params: string[] }) =>
  `${route.verb} /${route.params.join("/")}`;

describe("the session-write checks reach every write the built-in router serves", () => {
  const writes = enumerateWrites().filter(
    route => !exempt(route.verb, route.params)
  );

  it("enumerates the router's writes, the ones every reader knows among them", () => {
    // The control: an enumeration that found nothing would refuse nothing
    // and pass every assertion below.
    expect(writes.length).toBeGreaterThan(180);
    const named = writes.map(w => `${w.verb} ${w.service}.${w.method}`);
    for (const known of [
      "POST collections.createEntry",
      "PATCH collections.updateEntry",
      "DELETE collections.deleteEntry",
      "PATCH mePreferences.patchMyPreferences",
      "PUT files.receiveLocalFile",
    ]) {
      expect(named, known).toContain(known);
    }
    // Every write the operations table declares is among them, so a row added there is
    // enumerated and checked without an edit here.
    for (const operation of REST_OPERATIONS) {
      if (operation.verb === "GET") continue;
      const write = `${operation.verb} ${operation.service}.${operation.method}`;
      const request = operation.path.map(part =>
        isValueSegment(part) ? ID : part
      );
      if (exempt(operation.verb, request)) continue;
      expect(named, write).toContain(write);
    }
    // Every route listed as taking its own bytes is one the router serves.
    for (const raw of RAW_BODY_ROUTES) {
      expect(
        writes.some(w => w.service === raw.service && w.method === raw.method),
        `${raw.service}.${raw.method}`
      ).toBe(true);
    }
  });

  it("refuses each one with CSRF_FAILED from an origin the app does not accept, with a session", async () => {
    const cookie = await sessionCookie();
    const escaped: string[] = [];
    for (const route of writes) {
      const sent = await send(
        route.verb,
        route.params,
        { cookie, origin: OTHER_ORIGIN, "content-type": "application/json" },
        "{}"
      );
      if (sent.status !== 403 || sent.code !== "CSRF_FAILED") {
        escaped.push(`${label(route)} -> ${sent.status} ${sent.code ?? ""}`);
      }
    }
    expect(escaped).toEqual([]);
  });

  it("lets each one past the origin from the app's own origin, refusing a text/plain body with 415 unless the route takes its own bytes", async () => {
    const cookie = await sessionCookie();
    const wrong: string[] = [];
    for (const route of writes) {
      const sent = await send(
        route.verb,
        route.params,
        { cookie, origin: OWN_ORIGIN, "content-type": "text/plain" },
        "{}"
      );
      const refusedAsNotJson = sent.status === 415;
      const refusedByOrigin = sent.code === "CSRF_FAILED";
      if (refusedByOrigin || refusedAsNotJson === isRawBody(route)) {
        wrong.push(`${label(route)} -> ${sent.status} ${sent.code ?? ""}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("asks the origin only of a session's write: with no cookie, the same other origin reaches the body check", async () => {
    const wrong: string[] = [];
    for (const route of writes.filter(w => !isRawBody(w))) {
      const sent = await send(
        route.verb,
        route.params,
        { origin: OTHER_ORIGIN, "content-type": "text/plain" },
        "{}"
      );
      if (sent.status !== 415) {
        wrong.push(`${label(route)} -> ${sent.status} ${sent.code ?? ""}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("refuses the writes answered before the route table too", async () => {
    const cookie = await sessionCookie();
    const paths = literalBranches();
    // The control: the branch this guard exists for is among them.
    expect(paths).toContainEqual(["admin-meta", "sidebar-groups"]);
    const escaped: string[] = [];
    for (const params of paths) {
      for (const verb of WRITES) {
        if (exempt(verb, params)) continue;
        const sent = await send(
          verb,
          params,
          { cookie, origin: OTHER_ORIGIN, "content-type": "application/json" },
          "{}"
        );
        if (sent.status !== 403 || sent.code !== "CSRF_FAILED") {
          escaped.push(
            `${label({ verb, params })} -> ${sent.status} ${sent.code ?? ""}`
          );
        }
      }
    }
    expect(escaped).toEqual([]);
  });

  it("lets an API key's write from another origin past the origin check", async () => {
    // An API key is not a cookie a page can make the browser send: the body
    // check answers instead, as it does with no credential at all.
    const route = writes.find(w => w.method === "createEntry");
    expect(route).toBeDefined();
    const sent = await send(
      route!.verb,
      route!.params,
      {
        authorization: "Bearer nx_live_not-a-key",
        origin: OTHER_ORIGIN,
        "content-type": "text/plain",
      },
      "{}"
    );
    expect(sent.status).toBe(415);
  });
});

type Handler = (request: Request, context: unknown) => Promise<Response>;

/** The source module of every `nextly/api/*` entry the package exports. */
function standaloneModules(): { subpath: string; file: string }[] {
  const manifest = JSON.parse(source("../../../package.json")) as {
    exports: Record<string, string | { import?: string }>;
  };
  return Object.entries(manifest.exports)
    .filter(([subpath]) => subpath.startsWith("./api/"))
    .map(([subpath, target]) => {
      const built = typeof target === "string" ? target : (target.import ?? "");
      const file = fileURLToPath(
        new URL(
          `../../${built.replace(/^\.\/dist\//, "").replace(/\.mjs$/, ".ts")}`,
          import.meta.url
        )
      );
      return { subpath, file };
    });
}

/** The context a dynamic route's handler is handed, naming one of anything. */
function routeContext(path: string[]) {
  return {
    params: Promise.resolve({ path, slug: "s-1", id: "id-1", name: "n-1" }),
  };
}

async function sendTo(
  handler: Handler,
  verb: Write,
  headers: Record<string, string>,
  path: string[]
): Promise<Sent> {
  try {
    const response = await handler(
      new Request(`${OWN_ORIGIN}/admin/api/x`, {
        method: verb,
        headers,
        body: "{}",
      }),
      routeContext(path)
    );
    const text = await response.text();
    let code: string | undefined;
    try {
      code = (JSON.parse(text) as { error?: { code?: string } }).error?.code;
    } catch {
      code = undefined;
    }
    return { status: response.status, code };
  } catch {
    return { status: "threw" };
  }
}

describe("the session-write checks reach every write handler the package exports", () => {
  it("refuses each exported write from an origin the app does not accept, and a text/plain body from its own", async () => {
    const cookie = await sessionCookie();
    const modules = standaloneModules();
    const writes: string[] = [];
    const escaped: string[] = [];
    for (const { subpath, file } of modules) {
      const exported = (await import(pathToFileURL(file).href)) as Record<
        string,
        unknown
      >;
      for (const verb of WRITES) {
        const handler = exported[verb];
        if (typeof handler !== "function") continue;
        writes.push(`${verb} ${subpath}`);
        const crossSite = await sendTo(
          handler as Handler,
          verb,
          { cookie, origin: OTHER_ORIGIN, "content-type": "application/json" },
          ["id-1"]
        );
        if (crossSite.status !== 403 || crossSite.code !== "CSRF_FAILED") {
          escaped.push(`${verb} ${subpath} cross-site -> ${crossSite.status}`);
        }
        const plain = await sendTo(
          handler as Handler,
          verb,
          { cookie, origin: OWN_ORIGIN, "content-type": "text/plain" },
          ["id-1"]
        );
        if (plain.status !== 415) {
          escaped.push(`${verb} ${subpath} text/plain -> ${plain.status}`);
        }
      }
    }
    // The control: the manifest was read and its writes found, those every
    // reader knows among them.
    expect(modules.length).toBeGreaterThan(20);
    expect(writes).toContain("POST ./api/email-templates");
    expect(writes).toContain("DELETE ./api/collections-schema-detail");
    expect(writes.length).toBeGreaterThanOrEqual(20);
    // Every module known to export a write today is among those read.
    const modulesWithWrites = new Set(writes.map(w => w.split(" ")[1]));
    for (const known of [
      "collections-schema",
      "collections-schema-detail",
      "field-groups",
      "field-groups-detail",
      "singles-detail",
      "singles-schema-detail",
      "email-providers",
      "email-providers-detail",
      "email-providers-test",
      "email-providers-default",
      "email-templates",
      "email-templates-detail",
      "email-templates-preview",
      "email-templates-draft-preview",
      "storage-upload-url",
    ]) {
      expect(modulesWithWrites, known).toContain(`./api/${known}`);
    }
    expect(escaped).toEqual([]);
  });

  it("refuses each write a handler factory there makes from an origin the app does not accept", async () => {
    const cookie = await sessionCookie();
    const writes: string[] = [];
    const escaped: string[] = [];
    for (const { subpath, file } of standaloneModules()) {
      const exported = (await import(pathToFileURL(file).href)) as Record<
        string,
        unknown
      >;
      for (const [name, factory] of Object.entries(exported)) {
        if (!/^create\w*Handlers$/.test(name) || typeof factory !== "function")
          continue;
        const made = (factory as (o: unknown) => Record<string, unknown>)({
          requireAuth: true,
        });
        for (const verb of WRITES) {
          const handler = made[verb];
          if (typeof handler !== "function") continue;
          writes.push(`${verb} ${subpath} ${name}`);
          const sent = await sendTo(
            handler as Handler,
            verb,
            {
              cookie,
              origin: OTHER_ORIGIN,
              "content-type": "application/json",
            },
            verb === "POST" ? [] : ["id-1"]
          );
          if (sent.status !== 403 || sent.code !== "CSRF_FAILED") {
            escaped.push(`${verb} ${subpath} ${name} -> ${sent.status}`);
          }
        }
      }
    }
    // The control: the media handlers' writes are among them.
    expect(writes).toContain("POST ./api/media-handlers createMediaHandlers");
    expect(escaped).toEqual([]);
  });
});

describe("a session cookie whose value cannot be decoded", () => {
  const MALFORMED = "nextly_session=%";

  async function answerOf(response: Promise<Response>) {
    const answered = await response;
    const body = (await answered.json()) as { error?: { code?: string } };
    return {
      status: answered.status,
      type: answered.headers.get("content-type"),
      code: body.error?.code,
    };
  }

  it("gets the canonical error answer on an exported write, not a throw", async () => {
    const { POST } = (await import("../../api/email-templates")) as {
      POST: (request: Request) => Promise<Response>;
    };
    const answer = await answerOf(
      POST(
        new Request(`${OWN_ORIGIN}/admin/api/email-templates`, {
          method: "POST",
          headers: {
            cookie: MALFORMED,
            origin: OTHER_ORIGIN,
            "content-type": "application/json",
          },
          body: "{}",
        })
      )
    );
    // A credential that verifies as nobody: asked to sign in, in the
    // canonical envelope.
    expect(answer).toEqual({
      status: 401,
      type: "application/problem+json",
      code: "AUTH_REQUIRED",
    });
  });

  it("gets the canonical error answer on a routed write, not a throw", async () => {
    const path = ["collections", "posts", "entries"];
    const answer = await answerOf(
      handlers.POST(
        new Request(`${OWN_ORIGIN}/api/${path.join("/")}`, {
          method: "POST",
          headers: {
            cookie: MALFORMED,
            origin: OTHER_ORIGIN,
            "content-type": "application/json",
          },
          body: "{}",
        }),
        { params: Promise.resolve({ params: path }) }
      )
    );
    expect(answer.type).toBe("application/problem+json");
    expect(answer.code).toBe("AUTH_REQUIRED");
    expect(answer.status).toBe(401);
  });
});
