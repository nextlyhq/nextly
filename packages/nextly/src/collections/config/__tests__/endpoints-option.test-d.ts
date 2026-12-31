/**
 * A collection config no longer offers `endpoints`, so the type check reports
 * a collection that sets it, beside the refusal a start and every command
 * give. Both the config type and what `defineCollection` accepts are held,
 * since the second is derived from the first and could regain the key on its
 * own. Compiled by `pnpm check-types`.
 *
 * Each assertion is evaluated by the checker, not a suppressed error: `Lacks`
 * answers `false` when the key is there, and `assertType` accepts only
 * `true`. The control below proves `Lacks` sees a key that is there.
 */
import type {
  CollectionConfig,
  CollectionConfigInput,
} from "../define-collection";

declare function assertType<T extends true>(proof: T): void;

/** `true` when `K` is not a key of `T`, `false` when it is. */
type Lacks<T, K extends PropertyKey> = K extends keyof T ? false : true;

assertType<Lacks<CollectionConfig, "endpoints">>(true);
assertType<Lacks<CollectionConfigInput, "endpoints">>(true);

// The control: a key the config does offer reads as present.
assertType<[Lacks<CollectionConfig, "hooks">] extends [false] ? true : false>(
  true
);
