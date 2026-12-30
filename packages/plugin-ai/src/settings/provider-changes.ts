import { createHash } from "node:crypto";

import type { AIProviderKind, ResolvedOptions } from "../options";
import { providerAddress } from "../providers/catalog";

/**
 * Noticing that the config's providers changed between two starts: a
 * provider added, one whose address changed, or one removed. Providers are
 * named in `nextly.config.ts`, so a change arrives with a deploy, and the
 * site records it once, at the first start that sees it, however many
 * instances start at once.
 *
 * The providers each start saw are kept in the AI settings as generations,
 * `provider-set:000000000001` and on, the newest the last seen. A start that
 * sees a set other than the newest claims the next generation by inserting
 * it: the key is unique, so of several starts at once exactly one insert
 * succeeds, and only that start records the change. A set records a
 * provider's id, kind and a hash of its address, never the address, which
 * can carry a credential.
 *
 * @module settings/provider-changes
 */

/** One provider as a generation keeps it. */
export interface SeenProvider {
  readonly id: string;
  readonly kind: AIProviderKind;
  /** SHA-256 of the address it is called at, so a changed address is seen without keeping it. */
  readonly address: string;
}

/** The providers one generation saw, by id. */
export interface SeenSet {
  readonly providers: readonly SeenProvider[];
}

/** A provider as a change names it: its id and kind, nothing else. */
export interface NamedProvider {
  readonly id: string;
  readonly kind: AIProviderKind;
}

/** What changed between two generations. */
export interface ProviderChange {
  readonly added: readonly NamedProvider[];
  /** Providers whose address, or kind, changed under the same id. */
  readonly readdressed: readonly NamedProvider[];
  readonly removed: readonly NamedProvider[];
}

/** Where generations are kept, reached through the plugin's database. */
export interface SeenSetStore {
  /** The newest generation and its set, or null before the first. */
  latest(): Promise<{ generation: number; set: SeenSet } | null>;
  /**
   * Adds `generation` if no start has: the claim's id for the start that
   * added it, null for any other. With `owed`, the notice the owners are owed
   * of its change is kept in the same transaction, so no change is claimed
   * whose notice could be lost.
   */
  claim(
    generation: number,
    set: SeenSet,
    owed?: { change: ProviderChange; at: number }
  ): Promise<string | null>;
  /** Removes generations older than `generation`, best-effort. */
  prune(generation: number): Promise<void>;
  /**
   * Removes `generation` itself, and the notice `claim` owes of its change:
   * the claim given back by the start that made it and couldn't record it, so
   * the next start claims it again. A notice another claim of the same
   * generation owes stays.
   */
  release(generation: number, claim: string): Promise<void>;
}

/** What a start found. */
export type ProviderChangeOutcome =
  | "first"
  | "unchanged"
  | "recorded-elsewhere"
  | "recorded";

/** The settings key a generation is kept under: fixed width, so they sort in order. */
export function generationKey(generation: number): string {
  return `provider-set:${String(generation).padStart(12, "0")}`;
}

/** The generation a key names, or null for any other key. */
export function generationOf(key: string): number | null {
  const match = /^provider-set:(\d{12})$/.exec(key);
  return match === null ? null : Number(match[1]);
}

/** The providers the config names now, as a generation keeps them, by id. */
export function seenSetOf(options: ResolvedOptions): SeenSet {
  return {
    providers: options.providers
      .map(provider => ({
        id: provider.id,
        kind: provider.kind,
        address: createHash("sha256")
          .update(providerAddress(provider))
          .digest("hex"),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

/** What changed from `before` to `after`. */
export function changeBetween(before: SeenSet, after: SeenSet): ProviderChange {
  const was = new Map(before.providers.map(each => [each.id, each]));
  const now = new Map(after.providers.map(each => [each.id, each]));
  const named = ({ id, kind }: SeenProvider): NamedProvider => ({ id, kind });
  return {
    added: after.providers.filter(each => !was.has(each.id)).map(named),
    readdressed: after.providers
      .filter(each => {
        const old = was.get(each.id);
        return (
          old !== undefined &&
          (old.address !== each.address || old.kind !== each.kind)
        );
      })
      .map(named),
    removed: before.providers.filter(each => !now.has(each.id)).map(named),
  };
}

/** Whether two sets name the same providers at the same addresses. */
function sameSet(a: SeenSet, b: SeenSet): boolean {
  const change = changeBetween(a, b);
  return (
    change.added.length === 0 &&
    change.readdressed.length === 0 &&
    change.removed.length === 0
  );
}

/** What a start does once it has claimed a change. */
export interface ProviderChangeDeps {
  /** Writes the change's activity row. */
  record(change: ProviderChange): Promise<void>;
  /** The time now, in milliseconds since 1970. */
  clock(): number;
}

/**
 * Notices a change of the config's providers since the last start, and has
 * the one start that claims it record it: an activity row always, and a
 * notice owed to the owners where content may now go somewhere new, which is
 * sent apart from this (`sendOwedNotices`). The first start of all only keeps
 * what it saw.
 */
export async function noticeProviderChanges(
  store: SeenSetStore,
  options: ResolvedOptions,
  deps: ProviderChangeDeps
): Promise<ProviderChangeOutcome> {
  const now = seenSetOf(options);
  const latest = await store.latest();
  if (latest === null) {
    await store.claim(1, now);
    return "first";
  }
  if (sameSet(latest.set, now)) return "unchanged";
  const generation = latest.generation + 1;
  const change = changeBetween(latest.set, now);
  // Only where content may now go somewhere it did not before.
  const tells = change.added.length > 0 || change.readdressed.length > 0;
  const claim = await store.claim(
    generation,
    now,
    tells ? { change, at: deps.clock() } : undefined
  );
  if (claim === null) return "recorded-elsewhere";
  // Claimed after others had moved past it and pruned it (a slow start): the
  // change it would record is theirs, already recorded. Given back.
  const newest = await store.latest();
  if (newest !== null && newest.generation > generation) {
    await store.release(generation, claim);
    return "recorded-elsewhere";
  }
  try {
    await deps.record(change);
  } catch (error) {
    // Claimed but not recorded: give the claim back, or every later start
    // would find this set already seen and the change would never be
    // recorded. The failure itself is the caller's to report.
    await store.release(generation, claim);
    throw error;
  }
  await store.prune(generation);
  return "recorded";
}

/** A list of providers as a row or an email names them: `Mistral (mistral)`. */
export function namedList(
  providers: readonly NamedProvider[],
  nameOf: (provider: NamedProvider) => string
): string {
  return providers
    .map(provider => `${nameOf(provider)} (${provider.kind})`)
    .join(", ");
}
