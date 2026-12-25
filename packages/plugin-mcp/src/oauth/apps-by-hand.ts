/**
 * Apps added by hand: AI apps that publish no client metadata document, which
 * a person who manages AI access adds, giving their name and the exact
 * addresses they return to. The site gives each an opaque client ID,
 * `nextly-app-` and 22 letters and digits, to paste into the app. It is never
 * an address, so it cannot be mistaken for a document's.
 *
 * Every app added this way is a public client: it holds no secret, and proves
 * a sign-in with PKCE alone, as an app with a document does.
 *
 * The routes answer under the MCP endpoint's own address (`<path>/apps`):
 *
 *   GET    <path>/apps       the apps added by hand, newest first
 *   POST   <path>/apps       add one: `{ name, redirectUris }`
 *   DELETE <path>/apps/:id   remove one
 *
 * Each asks `manage-ai-access`, and only a signed-in person may use them: an
 * API key holding the permission is refused, as core refuses one on the AI
 * access setting itself, so an agent cannot add the app it signs in with.
 * Writes take the admin's CSRF token, and each change is recorded in the
 * audit log with the person who made it, the app's name and its addresses.
 *
 * One live app holds a name, and the database keeps it so: adding the same
 * name and addresses again answers with the app already added, so a request
 * repeated after its answer was lost never makes a second app.
 *
 * @module oauth/apps-by-hand
 */
import { createHash } from "node:crypto";

import {
  NextlyError,
  respondList,
  respondMutation,
  type PluginAuditDeclaration,
  type PluginContext,
  type PluginRoute,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { desc, eq, isNull } from "@nextlyhq/plugin-sdk/db";
import { isUniqueViolation } from "@nextlyhq/plugin-sdk/schema";
import { z } from "zod";

import { apps } from "../schema/tables";

import { newByHandClientId } from "./client-id";
import { cleanDisplayName } from "./display-name";
import { MAX_BY_HAND_NAME_LENGTH, MAX_REDIRECT_URIS } from "./limits";
import { readRedirectUri, REDIRECT_URI_REFUSALS } from "./redirect-uri";
import { allOf, clientKeyOf, storedRedirectUris } from "./registry";

/** The permission every route here asks, as core stores it. */
const MANAGE_AI_ACCESS = "manage-ai-access";

/** The audit kinds the routes write. */
const AUDIT_KINDS = {
  added: "nextlyhq-plugin-mcp.ai-app.added-by-hand",
  removed: "nextlyhq-plugin-mcp.ai-app.removed",
} as const;

/**
 * What a row carries in the audit log's metadata: the app's id, its name and
 * its return addresses (as a JSON list), so the record says what was added
 * or removed without the app's row.
 */
const AUDIT_METADATA_KEYS = ["appId", "appName", "redirectUris"];

/** An app's audit metadata. */
function auditMetadataOf(app: ByHandApp): Record<string, string> {
  return {
    appId: app.id,
    appName: app.name,
    redirectUris: JSON.stringify(app.redirectUris),
  };
}

/** The audit kinds, as `contributes.audit` declares them. */
export const APPS_AUDIT: PluginAuditDeclaration = {
  kinds: [
    {
      kind: AUDIT_KINDS.added,
      type: "agents",
      label: "AI app added by hand",
      metadataKeys: AUDIT_METADATA_KEYS,
    },
    {
      kind: AUDIT_KINDS.removed,
      type: "agents",
      label: "AI app added by hand removed",
      metadataKeys: AUDIT_METADATA_KEYS,
    },
  ],
};

/** An app added by hand, as the routes answer it. */
export interface ByHandApp {
  readonly id: string;
  readonly clientId: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
  readonly createdAt: Date;
}

/** One problem with what was sent to add an app. */
type Issue = { path: string; code: string; message: string };

/**
 * The name and addresses to add, checked: the name cleaned as an app's name
 * is everywhere it is shown, each address one the sign-in accepts, repeated
 * addresses kept once.
 */
function checkedApp(input: { name: string; redirectUris: readonly string[] }): {
  name: string;
  redirectUris: string[];
} {
  const issues: Issue[] = [];
  const name = cleanDisplayName(input.name, MAX_BY_HAND_NAME_LENGTH);
  if (name === null) {
    issues.push({
      path: "name",
      code: "INVALID_NAME",
      message: `The name must have something in it and be at most ${MAX_BY_HAND_NAME_LENGTH} characters.`,
    });
  }
  const redirectUris = [...new Set(input.redirectUris)];
  if (redirectUris.length < 1 || redirectUris.length > MAX_REDIRECT_URIS) {
    issues.push({
      path: "redirectUris",
      code: "INVALID_COUNT",
      message: `List from 1 to ${MAX_REDIRECT_URIS} return addresses.`,
    });
  }
  input.redirectUris.forEach((uri, index) => {
    const read = readRedirectUri(uri);
    if (!read.ok) {
      issues.push({
        path: `redirectUris[${index}]`,
        code: read.reason.toUpperCase().replaceAll("-", "_"),
        message: REDIRECT_URI_REFUSALS[read.reason],
      });
    }
  });
  if (issues.length > 0 || name === null) {
    throw NextlyError.validation({ errors: issues });
  }
  return { name, redirectUris };
}

/** The most tries at a client ID nobody holds; a repeat is all but impossible. */
const NEW_ID_TRIES = 3;

/**
 * The key a live app added by hand holds its name under: the SHA-256 of the
 * name in lower case. Its unique index lets one live app hold a name, so a
 * request repeated after its answer was lost finds the app it made rather
 * than making a second.
 */
function nameKeyOf(name: string): string {
  return createHash("sha256").update(name.toLowerCase(), "utf8").digest("hex");
}

/** Whether two lists hold the same addresses, in any order. */
function sameAddresses(a: readonly string[], b: readonly string[]): boolean {
  const sorted = (list: readonly string[]) => [...new Set(list)].sort();
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}

/** The live app added by hand holding `nameKey`, or null. */
function liveAppNamed(db: PluginContext["db"], nameKey: string) {
  const table = db.table(apps);
  return db
    .select(apps)
    .where(
      allOf(
        eq(table.nameKey, nameKey),
        eq(table.kind, "by-hand"),
        isNull(table.removedAt)
      )
    )
    .first();
}

/**
 * The live app holding `nameKey`, when it lists the same addresses: the app a
 * repeated request already added. Null when no live app holds the name.
 *
 * @throws `CONFLICT` when one holds it with other addresses
 */
async function alreadyAdded(
  db: PluginContext["db"],
  nameKey: string,
  redirectUris: readonly string[]
): Promise<ByHandApp | null> {
  const holder = await liveAppNamed(db, nameKey);
  if (holder === null) return null;
  if (sameAddresses(storedRedirectUris(holder.redirectUris), redirectUris)) {
    return byHandAppOf(holder);
  }
  throw NextlyError.conflict({
    message:
      "An app added by hand already has this name. Remove it first, or give this one another name.",
    logContext: { reason: "mcp-app-name-taken" },
  });
}

/** An app added by hand, from its row. */
function byHandAppOf(row: {
  id: string;
  clientId: string;
  name: string;
  redirectUris: string;
  createdAt: Date;
}): ByHandApp {
  return {
    id: row.id,
    clientId: row.clientId,
    name: row.name,
    redirectUris: storedRedirectUris(row.redirectUris),
    createdAt: row.createdAt,
  };
}

/**
 * Add an app by hand for `createdBy`, the signed-in person adding it.
 *
 * One live app holds a name (in any letter case), and the database keeps it
 * so. The same name and addresses again, as a request repeated after its
 * answer was lost, gives back the app the first one made, with `created`
 * false, and adds nothing; the same name with other addresses is refused.
 *
 * @throws `VALIDATION_ERROR` naming each field that is wrong; `CONFLICT` for
 *   a name another live app holds with other addresses
 */
export async function addAppByHand(
  ctx: Pick<PluginContext, "db" | "dialect">,
  input: {
    name: string;
    redirectUris: readonly string[];
    createdBy: string;
    now?: Date;
  }
): Promise<{ app: ByHandApp; created: boolean }> {
  const { name, redirectUris } = checkedApp(input);
  const nameKey = nameKeyOf(name);
  const createdAt = input.now ?? new Date();
  for (let attempt = 1; ; attempt += 1) {
    const clientId = newByHandClientId();
    try {
      const row = await ctx.db.insertReturning(apps, {
        kind: "by-hand",
        clientId,
        clientKey: clientKeyOf(clientId),
        nameKey,
        name,
        host: null,
        redirectUris: JSON.stringify(redirectUris),
        createdBy: input.createdBy,
        createdAt,
      });
      return { app: byHandAppOf(row), created: true };
    } catch (error) {
      if (!isUniqueViolation(ctx.dialect, error)) throw error;
      // The name, or (all but never) the new client ID, is taken.
      const already = await alreadyAdded(ctx.db, nameKey, redirectUris);
      if (already !== null) return { app: already, created: false };
      if (attempt >= NEW_ID_TRIES) throw error;
    }
  }
}

/**
 * The apps added by hand and not removed, newest first, a page at a time.
 *
 * The created time is kept to the second, so apps added within one second
 * tie on it, and a database returns tied rows in whatever order it likes:
 * from one read to the next, a page could repeat an app or miss one. The id
 * breaks the tie. It is a UUIDv7, of one length, lower-case hex with hyphens
 * in the same places, so every database sorts it the same way, and an id
 * made in a later millisecond sorts after one made earlier, so newer apps
 * still come first.
 */
async function listAppsByHand(
  db: PluginContext["db"],
  page: { page: number; limit: number }
): Promise<{ items: ByHandApp[]; total: number }> {
  const table = db.table(apps);
  const live = allOf(eq(table.kind, "by-hand"), isNull(table.removedAt));
  const [rows, total] = await Promise.all([
    db
      .select(apps)
      .where(live)
      .orderBy(desc(table.createdAt), desc(table.id))
      .limit(page.limit)
      .offset((page.page - 1) * page.limit)
      .all(),
    db.select(apps).where(live).count(),
  ]);
  return { items: rows.map(byHandAppOf), total };
}

/**
 * Remove the app added by hand with `id`, and give back what it was. Its row
 * stays, marked removed, so its client ID is never given out again and no
 * longer signs anyone in; its name is freed for another app. Null when there
 * is no such app, or it was removed already.
 */
export async function removeAppByHand(
  db: PluginContext["db"],
  id: string,
  now: Date = new Date()
): Promise<ByHandApp | null> {
  const table = db.table(apps);
  const live = allOf(
    eq(table.id, id),
    eq(table.kind, "by-hand"),
    isNull(table.removedAt)
  );
  const row = await db.select(apps).where(live).first();
  if (row === null) return null;
  const changed = await db
    .update(apps, { removedAt: now, nameKey: null })
    .where(live);
  return changed > 0 ? byHandAppOf(row) : null;
}

/** The list's query, as the admin sends it. */
const LIST_QUERY = z.strictObject({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/**
 * The body adding an app takes. Bounded generously here, so a huge body is
 * refused before any rule runs; the rules themselves name each problem.
 */
const ADD_BODY = z.strictObject({
  name: z.string().max(1_000),
  redirectUris: z.array(z.string().max(2_048)).max(50),
});

/** An app's id as the path names it; anything else is no app. */
const APP_ID = z.string().min(1).max(36);

/**
 * The signed-in person asking, or a refusal for any other caller. Asked
 * before the request is read.
 */
function personAsking(ctx: PluginRouteContext): string {
  if (ctx.caller?.authMethod !== "session" || ctx.user === null) {
    throw NextlyError.personOnly({
      doing: "manage AI apps",
      logContext: { reason: "mcp-apps-not-a-person" },
    });
  }
  return String(ctx.user.id);
}

/**
 * The audit writer, found before anything changes, so a core that lends none
 * refuses the change rather than make it unrecorded. Writing never throws:
 * core logs a row it could not store, and the change it records stands.
 */
function auditOf(ctx: PluginRouteContext): NonNullable<PluginContext["audit"]> {
  if (ctx.audit === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "mcp-apps-audit-missing" },
    });
  }
  return ctx.audit;
}

/** The request's JSON body, or a refusal naming it. */
async function jsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw NextlyError.validation({
      errors: [
        { path: "", code: "INVALID_JSON", message: "The body must be JSON." },
      ],
    });
  }
}

/** The routes, under the MCP endpoint's `path`. */
export function appsByHandRoutes(path: string): PluginRoute[] {
  const base = `${path}/apps`;
  const shared = {
    mount: "root" as const,
    requiredPermission: MANAGE_AI_ACCESS,
    noStore: true,
  };
  return [
    {
      ...shared,
      method: "GET",
      path: base,
      handler: async (request, ctx) => {
        personAsking(ctx);
        const query = LIST_QUERY.safeParse(
          Object.fromEntries(new URL(request.url).searchParams)
        );
        if (!query.success) {
          throw NextlyError.validation({
            errors: query.error.issues.map(issue => ({
              path: issue.path.join("."),
              code: "INVALID_QUERY",
              message: "The page and limit must be whole numbers in range.",
            })),
          });
        }
        const { items, total } = await listAppsByHand(ctx.db, query.data);
        const totalPages = Math.ceil(total / query.data.limit);
        return respondList(items, {
          total,
          page: query.data.page,
          limit: query.data.limit,
          totalPages,
          hasNext: query.data.page < totalPages,
          hasPrev: query.data.page > 1,
        });
      },
    },
    {
      ...shared,
      method: "POST",
      path: base,
      csrf: true,
      handler: async (request, ctx) => {
        const userId = personAsking(ctx);
        const audit = auditOf(ctx);
        const body = ADD_BODY.safeParse(await jsonBody(request));
        if (!body.success) {
          throw NextlyError.validation({
            errors: body.error.issues.map(issue => ({
              path: issue.path.join("."),
              code: "INVALID_INPUT",
              message:
                "Send a name and a list of return addresses, and nothing else.",
            })),
          });
        }
        const { app, created } = await addAppByHand(ctx, {
          ...body.data,
          createdBy: userId,
        });
        // A repeated request found the app the first one added, which that
        // one recorded: nothing new happened, so nothing new is recorded.
        if (!created) {
          return respondMutation(
            "The app was already added. Paste its client ID into the app.",
            app
          );
        }
        await audit.write({
          kind: AUDIT_KINDS.added,
          actorUserId: userId,
          request,
          metadata: auditMetadataOf(app),
        });
        return respondMutation(
          "The app is added. Paste its client ID into the app.",
          app,
          { status: 201 }
        );
      },
    },
    {
      ...shared,
      method: "DELETE",
      path: `${base}/:id`,
      csrf: true,
      handler: async (request, ctx) => {
        const userId = personAsking(ctx);
        const audit = auditOf(ctx);
        const id = APP_ID.safeParse(ctx.params.id);
        const removed = id.success
          ? await removeAppByHand(ctx.db, id.data)
          : null;
        if (removed === null) throw NextlyError.notFound();
        await audit.write({
          kind: AUDIT_KINDS.removed,
          actorUserId: userId,
          request,
          metadata: auditMetadataOf(removed),
        });
        return respondMutation("The app is removed.", { id: removed.id });
      },
    },
  ];
}
