/**
 * A value that redacts itself wherever it might leak.
 *
 * Kept in core rather than in `@nextlyhq/plugin-sdk`, which re-exports it,
 * so that the one class is what core hands a plugin (an opened
 * `ctx.security.sealed` value) and what a plugin wraps its own secrets in.
 * Two classes would answer `isSecret` differently for the same kind of value.
 *
 * @module plugins/security/secret-value
 */

const REDACTED = "[redacted]";

/**
 * @experimental A secret value that auto-redacts at every common leak vector —
 * `JSON.stringify` (`toJSON`), `String()`/template interpolation (`toString`),
 * and `console.log`/`util.inspect` (the node inspect symbol). The real value is
 * available only via the explicit, greppable `.reveal()`. Wrap secret config /
 * env values: `secret(process.env.API_KEY)`.
 */
export class Secret<T = string> {
  readonly #value: T;
  constructor(value: T) {
    this.#value = value;
  }
  /** Return the underlying secret value. The only way to read it. */
  reveal(): T {
    return this.#value;
  }
  // Called by `JSON.stringify`, never by name.
  // fallow-ignore-next-line unused-class-member
  toJSON(): string {
    return REDACTED;
  }
  // Called by `String()` and template interpolation, never by name.
  // fallow-ignore-next-line unused-class-member
  toString(): string {
    return REDACTED;
  }
}

// `util.inspect` and `console.log` read a custom rendering from Node's own
// registered symbol, which `Symbol.for` returns without importing `node:util`.
// Defined on the prototype as a class method would be (not enumerable), rather
// than in the class: a member under a computed key cannot be declared from the
// source alone, and the published declaration never named it.
Object.defineProperty(
  Secret.prototype,
  Symbol.for("nodejs.util.inspect.custom"),
  {
    value(): string {
      return REDACTED;
    },
    writable: true,
    configurable: true,
  }
);

/** @experimental Wrap a value so it redacts unless explicitly `.reveal()`ed. */
export function secret<T>(value: T): Secret<T> {
  return new Secret(value);
}

/** @experimental True if `value` is a {@link Secret}. */
export function isSecret(value: unknown): value is Secret<unknown> {
  return value instanceof Secret;
}
