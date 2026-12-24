/**
 * The command door's discovery document: what a site says about itself to a
 * command line before the command line asks it for anything else.
 *
 * It names the site's Nextly version, the protocol versions the door serves,
 * how to sign in to the site from a command line, each operation the door
 * offers (from the one operation list, with its risk level and whether it
 * runs in the background), and the door's limits. It holds nothing about any
 * person and no secret, so it is served without a token, as a sign-in
 * server's metadata is; like the door itself, it is not there at all while
 * the site's AI access is Off.
 *
 * The site builds it and the command line reads it with the one schema here,
 * so the two can't disagree about its shape.
 *
 * @module api/command-door/discovery/document
 * @experimental
 */
import { z } from "zod";

import type { ListedOperation } from "../../../operations/list";

import { CURRENT_PROTOCOL_VERSION, servedProtocolVersions } from "./protocol";

/**
 * The discovery document's path under the site's API path, as path
 * segments: `{api}/command/discovery`, beneath the door.
 *
 * @experimental
 */
export const DISCOVERY_PATH = ["command", "discovery"] as const;

/**
 * How many operations a plan sent to the door holds (`../plan`): two at
 * least, since one is sent in the single form, and twenty at most, as many as
 * the approval page shows whole.
 *
 * @experimental
 */
export const PLAN_OPERATIONS = Object.freeze({ least: 2, most: 20 } as const);

/**
 * The door's limits, as the document states them and the door holds calls
 * to them.
 *
 * - `requestBytes`: the largest body a call may send, refused above it with
 *   413 before it is read. A plan's body is one body, its operations and
 *   inputs together.
 * - `files`: how files move through the door. `none` while no operation
 *   offered there takes or returns a file.
 * - `planOperations`: the most operations one plan may hold. A site that
 *   states none takes no plans.
 *
 * @experimental
 */
export const COMMAND_DOOR_LIMITS = Object.freeze({
  requestBytes: 1_048_576,
  files: "none",
  planOperations: PLAN_OPERATIONS.most,
} as const);

/**
 * A Nextly version as a site names it: a semantic version, such as
 * `0.0.2-alpha.90`, and nothing else, so a site can put no other text where
 * the command line prints its version.
 */
const NEXTLY_VERSION =
  /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,64})?(?:\+[0-9A-Za-z.-]{1,64})?$/;

/** A short word a later site may add to (a risk level, a way to sign in, a way files move). */
const WORD = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/)
  .max(32);

/**
 * The document's shape. Words where a later site may name a value this
 * version does not know yet (a risk level, a way to sign in, a way files
 * move), so an older command line still reads a newer site's document; any
 * field it does not know is dropped. Every text it may print is bounded and
 * shaped, since it comes from whatever answers at the address.
 *
 * @experimental
 */
export const DiscoveryDocumentSchema = z.object({
  nextly: z.object({ version: z.string().max(140).regex(NEXTLY_VERSION) }),
  protocol: z.object({
    current: z.number().int().min(1),
    served: z.array(z.number().int().min(1)).min(1),
  }),
  signIn: z.object({
    /** Who issues the site's command line sign-ins: the site's own origin. */
    issuer: z.string().min(1).max(2048),
    /** The ways a command line may sign in: `browser`, and `phone` unless turned off. */
    methods: z.array(WORD).max(16),
  }),
  operations: z
    .array(
      z.object({
        id: z
          .string()
          .max(200)
          .regex(/^[a-z0-9@/._-]+$/),
        version: z.number().int().min(1),
        command: z
          .array(
            z
              .string()
              .max(64)
              .regex(/^[a-z0-9:_-]+$/)
          )
          .min(1)
          .max(8),
        level: WORD,
        long: z.boolean(),
      })
    )
    .max(2000),
  limits: z.object({
    requestBytes: z.number().int().min(1),
    files: WORD,
    // Left out by a site that predates plans, whose door takes none.
    planOperations: z.number().int().min(2).optional(),
  }),
});

/**
 * A discovery document, as the site serves it and the command line reads it.
 *
 * @experimental
 */
export type DiscoveryDocument = z.output<typeof DiscoveryDocumentSchema>;

/** What a site builds its discovery document from. */
export interface DiscoveryFacts {
  /** The site's Nextly version. */
  version: string;
  /** The site's own origin, which issues its command line sign-ins. */
  issuer: string;
  /** Whether the site's configuration allows phone sign-in. */
  phoneSignIn: boolean;
  /** The site's operation list: core's and each plugin's. */
  operations: readonly ListedOperation[];
}

/**
 * The discovery document of a site with these facts: the operations of its
 * list the door offers (those that declare the `site` door), in the list's
 * order.
 *
 * @experimental
 */
export function discoveryDocument(facts: DiscoveryFacts): DiscoveryDocument {
  return {
    nextly: { version: facts.version },
    protocol: {
      current: CURRENT_PROTOCOL_VERSION,
      served: servedProtocolVersions(),
    },
    signIn: {
      issuer: facts.issuer,
      methods: facts.phoneSignIn ? ["browser", "phone"] : ["browser"],
    },
    operations: facts.operations
      .filter(op => op.doors.includes("site"))
      .map(op => ({
        id: op.id,
        version: op.version,
        command: [...op.command],
        level: op.level,
        long: op.long,
      })),
    limits: { ...COMMAND_DOOR_LIMITS },
  };
}
