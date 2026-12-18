/**
 * Registering every domain's services in the container.
 */

import {
  registerAuthServices,
  registerCollectionServices,
  registerComponentServices,
  registerDashboardServices,
  registerEmailServices,
  registerJobServices,
  registerNoticeServices,
  registerReleaseServices,
  registerMediaServices,
  registerMetaServices,
  registerRevalidationServices,
  registerSingleServices,
  registerUserServices,
  registerDocumentLockServices,
  registerVersionServices,
  registerWebhookServices,
  registerWorkflowComparisonBaselines,
  registerWorkflowNoticeKinds,
  registerWorkflowPublishGate,
  registerWorkflowReleaseChecks,
  type RegistrationContext,
} from "../registrations";

// ============================================================
// Registration Function
// ============================================================

/**
 * Register all Nextly services in the DI container.
 *
 * This function should be called once during application initialization.
 * Services are registered as singletons and lazily initialized on first access.
 *
 * @param config - Service configuration with required dependencies
 * @throws Error if called multiple times (use `clearServices()` first)
 * @throws Error if database environment configuration is invalid
 * @throws Error if database connection fails
 */
/**
 * Every domain registration, in one place a test can execute.
 *
 * Extracted so the wiring is checkable by RUNNING it rather than by reading
 * this file for the characters of a call. A registration that nothing invokes
 * is how document locking came to ship as three unused tables, and a source
 * scan cannot tell a live call from one sitting in a dead branch or a comment.
 *
 * Order is not strictly required, since every registration is a lazy singleton.
 * The sequence is kept because each comment inside it records a reason.
 */
export function registerDomainServices(ctx: RegistrationContext): void {
  // Order is not strictly required because every registration is a lazy
  // singleton; however, we order domains roughly by dependency depth so
  // that the shape matches the original monolithic implementation.
  registerComponentServices(ctx);
  registerUserServices(ctx);
  registerEmailServices(ctx);
  registerDashboardServices(ctx);
  registerAuthServices(ctx);
  // Before the collection/single services, which resolve the cacheRevalidator
  // lazily when a write flushes its intents.
  registerRevalidationServices(ctx);
  registerCollectionServices(ctx);
  registerMediaServices(ctx);
  registerMetaServices(ctx);
  registerSingleServices(ctx);
  registerDocumentLockServices(ctx);
  registerVersionServices(ctx);
  registerWebhookServices(ctx);
  // LAST of the domain registrations, because the job registry is where every
  // domain's job types are constructed and it therefore reads the widest set of
  // dependencies — content services for the releases drain, the endpoint
  // registry and retention deps for the webhook drain.
  //
  // Singleton factories are lazy, so this would work in any position. Ordering
  // it anyway keeps the reason a fact about this file rather than a property of
  // the container that a future refactor could remove without noticing.
  registerJobServices(ctx);
  // After the jobs registration, which registers the drain that materialises
  // what this service schedules. Order is not load-bearing — both resolve their
  // dependencies from the container — but keeping them adjacent means a reader
  // meets the two halves of releases together.
  // Before releases, so a feature that records notices (releases will, for a
  // release that stops or runs late) can register its kinds against it.
  registerNoticeServices(ctx);
  registerReleaseServices(ctx);
  // Workflows' "Not approved" check beside core's, and the hold the release's run and a reader's
  // projection of a due release ask, so no release goes live past a workflow.
  registerWorkflowReleaseChecks(ctx);
  // The notices a workflow's steps and assignments give the people they name, registered with
  // the notices service as the releases' are, so no move can name a person it cannot tell.
  registerWorkflowNoticeKinds();
  // The comparisons a review shows, "since submitted" and "since approved", registered with the
  // history's baselines so its comparison names them as it names its own.
  registerWorkflowComparisonBaselines();
  // What a publish asks of a workflow: a part goes live only approved, or without review by
  // someone who may, whichever door the publish came through.
  registerWorkflowPublishGate(ctx);
}
