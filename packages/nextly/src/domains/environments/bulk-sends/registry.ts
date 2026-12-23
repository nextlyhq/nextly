/**
 * What features declare to core about the sends they hold, kept for the
 * running process:
 *
 * - for each kind of bulk or scheduled send a feature declares, what
 *   releasing and discarding one does, and what it is called ("newsletter");
 * - for each kind of side effect a plugin holds itself while the site is held
 *   (a search ping), what it is called and how many wait.
 *
 * Core holds no plugin logic: a release calls the declaring plugin's own
 * code, and what a plugin holds stays in its own package. Kept on
 * `globalThis`, as the hook and event registries are, so a Next.js server's
 * several copies of this module read one registry; a plugin that starts
 * again replaces its own entries.
 *
 * @module domains/environments/bulk-sends/registry
 * @experimental
 */

/** What a kind of send or side effect is called: one, and many. @experimental */
export interface HeldWords {
  readonly one: string;
  readonly other: string;
}

/** A held send as a declarer's release and discard are handed it. @experimental */
export interface HeldSendForDeclarer {
  /** The declarer's own reference for it. */
  readonly ref: string;
  readonly kind: string;
  readonly title: string;
  readonly recipients: number;
  readonly dueAt: Date | null;
}

/** What releasing and discarding one held send of a kind does. @experimental */
export interface BulkSendHandlers {
  /** What one of these is called, one and many: "newsletter", "newsletters". */
  readonly words: HeldWords;
  /**
   * Send it now. Called when a person releases it, outside production too:
   * email sent through core's email follows the site's email rule.
   */
  release(send: HeldSendForDeclarer): Promise<void>;
  /** Told that a person discarded it: nothing of it is sent. */
  discard?(send: HeldSendForDeclarer): Promise<void>;
}

/** A kind of side effect a plugin holds itself while the site is held. @experimental */
export interface HeldKindDeclaration {
  /** What one of these is called, one and many: "search ping", "search pings". */
  readonly words: HeldWords;
  /** How many the plugin holds now. */
  count(): Promise<number>;
}

/** The registries, by owner and kind. */
interface Registries {
  bulkSends: Map<string, BulkSendHandlers>;
  heldKinds: Map<string, HeldKindDeclaration>;
}

// The `_v1` is raised with any change to the shape: a dev server keeps
// `globalThis` across a module reload.
const globalForHeldRegistries = globalThis as unknown as {
  __nextly_heldRegistries_v1?: Registries;
};

function registries(): Registries {
  globalForHeldRegistries.__nextly_heldRegistries_v1 ??= {
    bulkSends: new Map(),
    heldKinds: new Map(),
  };
  return globalForHeldRegistries.__nextly_heldRegistries_v1;
}

/** One key per owner and kind. */
function keyOf(owner: string, kind: string): string {
  return `${owner}\u0000${kind}`;
}

/**
 * Keep what releasing and discarding `owner`'s held sends of `kind` does,
 * replacing what it kept before. Answers how to take it back.
 *
 * @experimental
 */
export function registerBulkSendKind(
  owner: string,
  kind: string,
  handlers: BulkSendHandlers
): () => void {
  const key = keyOf(owner, kind);
  registries().bulkSends.set(key, handlers);
  return () => {
    if (registries().bulkSends.get(key) === handlers) {
      registries().bulkSends.delete(key);
    }
  };
}

/**
 * What releasing and discarding `owner`'s held sends of `kind` does, or
 * undefined where nothing running declared it.
 *
 * @experimental
 */
export function bulkSendKind(
  owner: string,
  kind: string
): BulkSendHandlers | undefined {
  return registries().bulkSends.get(keyOf(owner, kind));
}

/** What a held send is called where nothing running names its kind. */
const HELD_SEND_WORDS: HeldWords = Object.freeze({
  one: "held send",
  other: "held sends",
});

/**
 * What one of `owner`'s held sends of `kind` is called: its declarer's words,
 * or "held send" where nothing running declared the kind.
 *
 * @experimental
 */
export function heldSendWords(owner: string, kind: string): HeldWords {
  return bulkSendKind(owner, kind)?.words ?? HELD_SEND_WORDS;
}

/**
 * Keep a kind of side effect `owner` holds itself while the site is held,
 * replacing what it kept before. Answers how to take it back.
 *
 * @experimental
 */
export function registerHeldKind(
  owner: string,
  kind: string,
  declaration: HeldKindDeclaration
): () => void {
  const key = keyOf(owner, kind);
  registries().heldKinds.set(key, declaration);
  return () => {
    if (registries().heldKinds.get(key) === declaration) {
      registries().heldKinds.delete(key);
    }
  };
}

/**
 * Every kind of side effect a plugin holds itself, with whose it is.
 *
 * @experimental
 */
export function declaredHeldKinds(): Array<{
  owner: string;
  kind: string;
  declaration: HeldKindDeclaration;
}> {
  return [...registries().heldKinds].map(([key, declaration]) => {
    const [owner, kind] = key.split("\u0000");
    return { owner, kind, declaration };
  });
}
