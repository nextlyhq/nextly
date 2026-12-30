/**
 * The entries one of nextly's cache handlers keeps in memory, least recently
 * used first out once their total size passes a bound.
 *
 * Entries live only in this process. A restart starts empty, so nothing stored
 * before a write made while the app was down can be served after it starts.
 *
 * @module runtime/cache/bounded-entries
 */

/** The default bound on the bytes one handler keeps: 50 MB. */
const DEFAULT_MAX_ENTRY_BYTES = 50 * 1024 * 1024;

/**
 * What an entry costs beyond its value: its record, tags and map node. An
 * empty value is not free, so a flood of them still reaches the bound.
 */
const ENTRY_OVERHEAD_BYTES = 256;

export class BoundedEntries<V> {
  private readonly entries = new Map<string, { value: V; bytes: number }>();
  private total = 0;

  constructor(
    private readonly maxBytes: number = DEFAULT_MAX_ENTRY_BYTES,
    private readonly overheadBytes: number = ENTRY_OVERHEAD_BYTES
  ) {}

  get(key: string): V | undefined {
    const found = this.entries.get(key);
    if (found === undefined) return undefined;
    // Read again, so it is the most recently used.
    this.entries.delete(key);
    this.entries.set(key, found);
    return found.value;
  }

  set(key: string, value: V, valueBytes: number): void {
    this.delete(key);
    // The value, its key and the record around it.
    const bytes = valueBytes + key.length + this.overheadBytes;
    // One entry larger than the whole bound is not kept at all.
    if (bytes > this.maxBytes) return;
    this.entries.set(key, { value, bytes });
    this.total += bytes;
    for (const [oldest, { bytes: size }] of this.entries) {
      if (this.total <= this.maxBytes) break;
      this.entries.delete(oldest);
      this.total -= size;
    }
  }

  /**
   * Removes `key` only while it still holds `value`: a reader that judged an
   * entry and then waited must not remove a newer one written meanwhile.
   */
  deleteIf(key: string, value: V): void {
    if (this.entries.get(key)?.value === value) this.delete(key);
  }

  /**
   * Puts `next` in the place of `value` only while `key` still holds it, for
   * the same reason: what was derived from an entry never replaces a newer one.
   */
  replaceIf(key: string, value: V, next: V, valueBytes: number): void {
    if (this.entries.get(key)?.value === value) this.set(key, next, valueBytes);
  }

  delete(key: string): void {
    const found = this.entries.get(key);
    if (found === undefined) return;
    this.entries.delete(key);
    this.total -= found.bytes;
  }

  /** The bytes held, for the bound's tests. */
  get bytes(): number {
    return this.total;
  }
}

const globalForEntries = globalThis as unknown as {
  __nextly_cache_entries?: Map<string, BoundedEntries<unknown>>;
};

/**
 * The one store named `name` in this process, made on first use. Next.js
 * builds a new incremental cache, and a new handler with it, for each
 * request, so a store kept on the handler would hold nothing past the request
 * that filled it; it lives here instead, beside every module copy.
 */
export function sharedEntries<V>(name: string): BoundedEntries<V> {
  globalForEntries.__nextly_cache_entries ??= new Map();
  const stores = globalForEntries.__nextly_cache_entries;
  let store = stores.get(name);
  if (store === undefined) {
    store = new BoundedEntries<unknown>();
    stores.set(name, store);
  }
  return store as BoundedEntries<V>;
}
