/**
 * "Connected apps and devices" on Settings › AI › Access: what is connected
 * to the site on people's behalf, and ending it.
 *
 *   GET    /api/ai-access/connected → `everybody`, whether the person sees
 *          everybody's, and the sources the list is made of
 *   GET    /api/ai-access/connected/:source?page&limit&of → one page of one
 *          source's connections
 *   DELETE /api/ai-access/connected/:source/:id → end one, and what works
 *          through it
 *   GET    /api/ai-access/connected/ending?of → what "revoke all" would end
 *          now, counted, with the version of exactly that
 *   POST   /api/ai-access/connected/end-all → `{ "of", "version" }`: end it,
 *          refused with the new counts when it is no longer that version
 *
 * Only a signed-in person with a role is answered. `of` is `mine` or
 * `everybody`; everybody's are for a holder of `manage-ai-access`, who is
 * answered them unless they ask for their own. Anyone else who asks for one
 * that is not theirs is told what an unknown one is told, so nothing here
 * says that other people's exist. A write must come from the site's own pages,
 * which `withErrorHandler` asks of every route.
 *
 * What ends is a connection, never a browser's session: nobody is signed out
 * of the admin.
 *
 * @module api/connected
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import {
  authorizeCallerForAny,
  isErrorResponse,
  type AuthContext,
} from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { actorFromAuthContext, type RequestActor } from "../auth/request-actor";
import { container } from "../di/container";
import { getService } from "../di/service-access";
import { apiKeyPermissionsFor } from "../domains/auth/api-key-policy";
import type { ApiKeyService } from "../domains/auth/services/api-key-service";
import { recordConnectionsEnded } from "../domains/command-door/ai-access-activity";
import { listed } from "../domains/connected/asked";
import {
  agentKeysSource,
  signInsSource,
} from "../domains/connected/core-sources";
import {
  endAll,
  endOne,
  whatWouldEnd,
  type NotEnded,
} from "../domains/connected/ending";
import { pluginConnectionSources } from "../domains/connected/plugin-sources";
import {
  SOURCE_WORDS_MAX,
  type AskedSource,
  type ConnectionSource,
  type SourceRow,
} from "../domains/connected/source";
import { NextlyError } from "../errors/nextly-error";
import type { ConnectionsEndingPublicData } from "../errors/public-data";
import { getCachedNextly } from "../init";
import { getNextlyLogger } from "../observability/logger";
import { shownText } from "../shared/lib/shown-text";

import { aiAccessCaller, MANAGE_AI_ACCESS } from "./ai-access-caller";
import { liveCliCredentials } from "./cli-sign-in-wiring";
import { readJsonBody } from "./read-json-body";
import {
  privateToSession,
  respondAction,
  respondData,
  respondList,
  respondMutation,
} from "./response-shapes";
import { withErrorHandler } from "./with-error-handler";
import { nextlyValidationFromZod } from "./zod-to-nextly-error";

const ROUTE = "ai-access/connected";
const REFUSAL = {
  see: { doing: "see connected apps and devices", route: ROUTE },
  end: { doing: "revoke connected apps and devices", route: ROUTE },
};

/** How long a name other people chose may be shown, in characters. */
const NAME_MAX = 120;

const Of = z.enum(["mine", "everybody"]);
const ListQuery = z.object({
  of: Of.optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
const EndAll = z.strictObject({ of: Of, version: z.string().max(64) });

/** What an answer says after anything ended. */
const STILL_SIGNED_IN = "Nobody is signed out of the admin.";

/** `value` as `schema` reads it, or a refusal naming what is wrong with it. */
function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const read = schema.safeParse(value);
  if (!read.success) throw nextlyValidationFromZod(read.error);
  return read.data;
}

/** The query of `req`, each key once. */
const queryOf = (req: Request) =>
  Object.fromEntries(new URL(req.url).searchParams);

/** The one answer for an id or a source this person has none of. */
const notFound = (reason: string) =>
  NextlyError.notFound({ logContext: { reason, route: ROUTE } });

/** A source that could not answer; the log already says which and why. */
const unavailable = (publicMessage: string, source: string) =>
  NextlyError.serviceUnavailable({
    publicMessage,
    logContext: { reason: "connection-source-failed", source },
  });

/** Who asks, and which connections the site keeps, as this person may use them. */
interface Asking {
  caller: AuthContext;
  /** Whether they may see and end everybody's. */
  manages: boolean;
  sources: AskedSource[];
}

/**
 * A plugin's source as this person may use it: they may end what they may
 * see. Core records each end, as the plugin's own work is not in core's
 * transaction: after it, so a record that cannot be written is logged and
 * the end stands.
 */
function pluginsSource(source: ConnectionSource, actor: RequestActor) {
  const record: AskedSource["record"] = async ended => {
    try {
      const adapter: DrizzleAdapter = getService("adapter");
      await adapter.transaction(tx =>
        recordConnectionsEnded(
          {
            actor,
            source: source.name,
            rows: ended.map(({ id, person, kind }) => ({
              id,
              userId: person,
              purpose: kind,
            })),
          },
          tx
        )
      );
    } catch (error) {
      getNextlyLogger().error({
        kind: "connections-ended-unrecorded",
        message: "Connections were revoked, and the activity log has no row.",
        source: source.name,
        // By whom and which, since this line is all that is left of it.
        by: actor.id,
        connections: ended.map(({ id }) => id),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  return { ...source, mayEnd: true, record };
}

/** Refuse anyone who may not be here at all, before anything is looked up. */
async function asking(
  req: Request,
  refusal: { doing: string; route: string }
): Promise<Asking> {
  const { caller, manages } = await aiAccessCaller(req, refusal);
  await getCachedNextly();
  const mayEndKeys = await authorizeCallerForAny(
    caller,
    apiKeyPermissionsFor("delete")
  );
  const actor = actorFromAuthContext(caller);
  return {
    caller,
    manages,
    sources: [
      signInsSource(liveCliCredentials(), actor),
      agentKeysSource(container.get<ApiKeyService>("apiKeyService"), {
        mayEnd: !isErrorResponse(mayEndKeys),
      }),
      ...pluginConnectionSources().map(each => pluginsSource(each, actor)),
    ],
  };
}

/** Whose connections `of` names, refusing everybody's to who may not. */
async function whose(
  { caller, manages }: Asking,
  of: z.infer<typeof Of> | undefined
): Promise<z.infer<typeof Of>> {
  if (of === "everybody" && !manages) {
    const refused = await authorizeCallerForAny(caller, [MANAGE_AI_ACCESS]);
    if (isErrorResponse(refused)) throw toNextlyAuthError(refused);
  }
  return of ?? (manages ? "everybody" : "mine");
}

/** The source by its name, whichever way the address spelled it. */
function sourceNamed({ sources }: Asking, name: string): AskedSource {
  const source = sources.find(
    each => each.name === name || encodeURIComponent(each.name) === name
  );
  if (source === undefined) throw notFound("no-such-connection-source");
  return source;
}

/** A source's title, its line and the words its kinds are counted in, safe to show. */
function wordsOf(source: AskedSource) {
  return {
    source: source.name,
    title: shownText(source.title, SOURCE_WORDS_MAX.title) ?? source.name,
    about: shownText(source.about, SOURCE_WORDS_MAX.about),
    kinds: Object.fromEntries(
      Object.entries(source.kinds).map(([kind, { one, many }]) => [
        kind,
        {
          one: shownText(one, SOURCE_WORDS_MAX.kind) ?? kind,
          many: shownText(many, SOURCE_WORDS_MAX.kind) ?? kind,
        },
      ])
    ),
  };
}

/** The names of these people, never their addresses. */
async function namesOf(ids: readonly string[]): Promise<Map<string, string>> {
  const people = [...new Set(ids)];
  if (people.length === 0) return new Map();
  const adapter: DrizzleAdapter = getService("adapter");
  const rows = await adapter.select<{ id: string; name: string | null }>(
    "users",
    {
      columns: ["id", "name"],
      where: { and: [{ column: "id", op: "IN", value: people }] },
    }
  );
  return new Map(
    rows.flatMap(row => {
      const name = shownText(row.name, NAME_MAX);
      return name === null ? [] : [[row.id, name] as const];
    })
  );
}

/** A source's row as the list answers it. */
function shownRow(
  row: SourceRow,
  source: AskedSource,
  names: ReadonlyMap<string, string>,
  caller: string
): Record<string, unknown> {
  const { person, through, name, address, may, ...rest } = row;
  const role = shownText(may.role, NAME_MAX);
  return {
    ...rest,
    source: source.name,
    person: {
      id: person,
      name: names.get(person) ?? null,
      you: person === caller,
    },
    name: shownText(name, NAME_MAX),
    address: shownText(address, NAME_MAX),
    may: {
      level: may.level,
      ...(role === null ? {} : { role }),
      collections: may.collections,
    },
    canEnd: source.mayEnd,
    ...(through === undefined
      ? {}
      : {
          through: through.map(each => shownRow(each, source, names, caller)),
        }),
  };
}

/** `GET /api/ai-access/connected` @experimental */
export const listConnectionSources = privateToSession(
  withErrorHandler(async (req: Request) => {
    const { manages, sources } = await asking(req, REFUSAL.see);
    return respondData({ everybody: manages, sources: sources.map(wordsOf) });
  })
);

/** `GET /api/ai-access/connected/:source` @experimental */
export const listConnections = privateToSession(
  withErrorHandler(async (req: Request, name: string) => {
    const asked = await asking(req, REFUSAL.see);
    const { of, page, limit } = parsed(ListQuery, queryOf(req));
    const { userId } = asked.caller;
    const person = (await whose(asked, of)) === "everybody" ? null : userId;
    const source = sourceNamed(asked, name);
    const answer = await listed(source, { person, page, limit });
    if (answer === null) {
      throw unavailable("These connections can't be loaded now.", source.name);
    }
    const names = await namesOf(answer.rows.map(row => row.person));
    const totalPages = Math.max(Math.ceil(answer.total / limit), 1);
    return respondList(
      answer.rows.map(row => shownRow(row, source, names, userId)),
      {
        total: answer.total,
        page,
        limit,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1,
      }
    );
  })
);

/** `DELETE /api/ai-access/connected/:source/:id` @experimental */
export const endConnection = privateToSession(
  withErrorHandler(async (req: Request, name: string, id: string) => {
    const asked = await asking(req, REFUSAL.end);
    const { userId } = asked.caller;
    const source = sourceNamed(asked, name);
    // Asked before the id is looked up, so the refusal says nothing of it.
    if (!source.mayEnd) {
      throw NextlyError.forbidden({
        logContext: { reason: "connection-not-endable", source: source.name },
      });
    }
    const outcome = await endOne(
      source,
      { id, person: asked.manages ? null : userId },
      { userId }
    );
    if (outcome === "unknown") throw notFound("no-such-connection");
    if (outcome === "failed") {
      throw unavailable(
        "This could not be revoked now. Try again in a moment.",
        source.name
      );
    }
    return respondMutation(
      `Revoked. It is refused from its next call. ${STILL_SIGNED_IN}`,
      { source: source.name, id }
    );
  })
);

/** `GET /api/ai-access/connected/ending` @experimental */
export const getConnectionsEnding = privateToSession(
  withErrorHandler(async (req: Request) => {
    const asked = await asking(req, REFUSAL.see);
    const { of } = parsed(z.object({ of: Of.optional() }), queryOf(req));
    const { ending } = await whatWouldEnd(asked.sources, {
      of: await whose(asked, of),
      caller: asked.caller.userId,
    });
    return respondData({ ...ending });
  })
);

/** "2 agent passes", or "1 agent pass". */
function counted(
  sources: readonly AskedSource[],
  { source, kind, count }: ConnectionsEndingPublicData["ends"][number]
): string {
  const words = sources
    .filter(each => each.name === source)
    .map(each => wordsOf(each).kinds[kind])[0];
  return `${count} ${(count === 1 ? words?.one : words?.many) ?? kind}`;
}

/** What "revoke all" did, in a sentence for each part of it. */
function whatHappened(
  sources: readonly AskedSource[],
  ended: ConnectionsEndingPublicData["ends"],
  notEnded: readonly NotEnded[],
  overLimit: ConnectionsEndingPublicData["overLimit"]
): string {
  const titled = (names: readonly string[]) =>
    sources
      .filter(each => names.includes(each.name))
      .map(each => wordsOf(each).title)
      .join(", ");
  return [
    ended.length === 0
      ? "Nothing was revoked."
      : `Revoked: ${ended.map(count => counted(sources, count)).join(", ")}.`,
    ...(notEnded.length === 0
      ? []
      : [
          `Not all could be revoked: ${titled(notEnded.map(each => each.source))}.`,
        ]),
    ...(overLimit.length === 0
      ? []
      : [
          `More are left than one call ends: ${titled(overLimit.map(each => each.source))}. Revoke all again to end them.`,
        ]),
    STILL_SIGNED_IN,
  ].join(" ");
}

/** `POST /api/ai-access/connected/end-all` @experimental */
export const endAllConnections = privateToSession(
  withErrorHandler(async (req: Request) => {
    const asked = await asking(req, REFUSAL.end);
    const { of, version } = parsed(
      EndAll,
      await readJsonBody(req, { route: ROUTE })
    );
    const { userId } = asked.caller;
    const { ending, plan } = await whatWouldEnd(asked.sources, {
      of: await whose(asked, of),
      caller: userId,
    });
    if (ending.version !== version) {
      throw NextlyError.conflict({
        reason: "version",
        message:
          "What is connected has changed since you looked. Check the new numbers and confirm again.",
        data: ending,
        logContext: { route: ROUTE },
      });
    }
    const done = await endAll(plan, { userId });
    const notEnded: NotEnded[] = [
      ...ending.failed.map(source => ({ source, why: "failed" as const })),
      ...done.notEnded,
    ];
    const overLimit = ending.overLimit.filter(({ source }) =>
      plan.some(planned => planned.source.name === source)
    );
    return respondAction(
      whatHappened(asked.sources, done.ended, notEnded, overLimit),
      { ended: done.ended, notEnded, leaves: ending.leaves, overLimit }
    );
  })
);
