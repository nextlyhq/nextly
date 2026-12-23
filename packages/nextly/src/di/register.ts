/**
 * Service Registration for DI Container
 *
 * Provides the async entrypoint `registerServices()` that bootstraps the
 * database adapter, media storage, and every Nextly domain service. The
 * individual domain registrations live in `./registrations/`, and the boot
 * sequence that stitches them together lives in `./boot/`.
 *
 * **IMPORTANT:** `registerServices()` is async and must be awaited.
 * The database adapter is created and connected during registration for
 * fail-fast error handling and predictable initialization.
 *
 * @example
 * ```typescript
 * import { registerServices, getService } from 'nextly';
 *
 * await registerServices({
 *   imageProcessor: getImageProcessor(),
 *   logger: customLogger, // optional
 * });
 *
 * const userService = getService('userService');
 * const user = await userService.findById(userId, context);
 * ```
 */

// The boot sequence lives in `./boot/`, one module per area; this file
// re-exports what it always exported, so every import of it keeps working.

export type {
  NextlyServiceConfig,
  ServiceMap,
  RegisterServicesOptions,
} from "./boot/service-config";

export { resolveBootPlugins } from "./boot/boot-config";

export {
  createSchemaRegistry,
  initializeSchemaRegistry,
} from "./boot/boot-schema";

export { publishRecordingPoliciesForCommand } from "./boot/recording-policies";

export { createMissingCodeFirstTables } from "./boot/code-first-table-work";

export { readyPluginsAfterBootApply } from "./boot/plugin-init";

export {
  getInitializedPluginContext,
  destroyRegisteredPlugins,
  shutdownServices,
  clearServices,
} from "./boot/teardown";

export { registerDomainServices } from "./boot/domain-services";

export { registerServices } from "./boot/register-services";
