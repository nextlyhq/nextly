import { createHash } from "node:crypto";

import type { ResolvedProvider } from "../options";
import { buildRequest } from "../pipeline/request";
import type { PipelineRun, Prepared } from "../pipeline/types";
import { providerAddress } from "../providers/catalog";

/**
 * Changed whenever what a key is made of changes, so a key made the old way
 * is never read as one made the new way: an old entry is then never found,
 * and ages out.
 */
const KEY_FORMAT = "2";

/**
 * What an answer is kept under: everything that could change it, and who it
 * is kept for. Two hashes stand for the request itself: of its instruction
 * part (the task's fixed text, the site's own instructions, how to read the
 * data and the shape to answer in) and of its data part (the run's input as
 * the task's shape parsed it, and the fields of the entry the task reads, as
 * the run's caller reads them, each with every field the site never sends
 * already left out).
 */
export interface CacheKeyParts {
  /** The task's owner and name: together, the task's identity. */
  readonly owner: string;
  readonly name: string;
  readonly version: number;
  /** The role the task runs on, and the model the role is mapped to. */
  readonly role: string;
  readonly provider: string;
  readonly model: string;
  /**
   * The address the provider is called at, as its configuration resolves it:
   * an OpenAI-compatible service moved to another address keeps its id and
   * model names, and is another source. An address holds no key or token
   * (the options refuse one with a user name, password or query).
   */
  readonly endpoint: string | null;
  /** Who the answer is kept for: a person, or trusted server code. */
  readonly scope: string;
  readonly instructions: string;
  readonly input: string;
}

/** A text's SHA-256, in hex. */
function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Who an answer is kept for: the person the run acts for, or trusted server
 * code, which names no one. An answer is only ever reused for the one it was
 * made for.
 */
function scopeOf(run: PipelineRun): string {
  const person = run.request.personId;
  return person === null ? "server" : `person:${person}`;
}

/** The address the role's provider is called at, or null for a provider the options don't hold. */
function endpointOf(
  run: PipelineRun,
  providers: readonly ResolvedProvider[]
): string | null {
  const provider = providers.find(each => each.id === run.role.provider);
  return provider === undefined ? null : providerAddress(provider);
}

/**
 * The parts of `run`'s key, made from the very request the run would send:
 * the pipeline's own {@link buildRequest} over what was gathered, so the key
 * can't miss anything the model would see, and from the address the role's
 * provider is called at, read from `providers`, the site's configuration.
 * The output cap a budget puts on the request isn't part of it, nor where
 * the run came from.
 */
export function cacheKeyParts(
  run: PipelineRun,
  prepared: Prepared,
  providers: readonly ResolvedProvider[]
): CacheKeyParts {
  const request = buildRequest(run.task, prepared);
  return {
    owner: run.task.owner,
    name: run.task.name,
    version: run.task.version,
    role: run.role.role,
    provider: run.role.provider,
    model: run.role.model,
    endpoint: endpointOf(run, providers),
    scope: scopeOf(run),
    instructions: digest(
      JSON.stringify([request.instructions, request.shape ?? null])
    ),
    input: digest(request.data),
  };
}

/** The key `parts` make: 64 hex characters, the cache table's key column. */
export function cacheKeyOf(parts: CacheKeyParts): string {
  return digest(
    JSON.stringify([
      KEY_FORMAT,
      parts.owner,
      parts.name,
      parts.version,
      parts.role,
      parts.provider,
      parts.model,
      parts.endpoint,
      parts.scope,
      parts.instructions,
      parts.input,
    ])
  );
}
