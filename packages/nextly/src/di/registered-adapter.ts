/**
 * The database adapter the service container holds, for the questions asked
 * of the calling flow's transaction (`transactionOpenOn`, `readsRoutedOn`).
 *
 * @module di/registered-adapter
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "./container";

/**
 * The adapter registered in the container, or undefined where none is: a
 * process that has not registered its services yet, or a unit run without a
 * database. Handed to `transactionOpenOn` or `readsRoutedOn` as the lookup,
 * no adapter answers that the flow holds no transaction, and the caller goes
 * on as it does outside one: its own reads find no adapter, and fail or
 * degrade as they always have. Any other failure of the lookup is thrown.
 */
export function registeredAdapter(): DrizzleAdapter | undefined {
  return container.has("adapter")
    ? container.get<DrizzleAdapter>("adapter")
    : undefined;
}
