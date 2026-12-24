import { request, type FullConfig } from "@playwright/test";

import { claimFirstFill } from "./support/claim-first-fill";
import { e2eDatabase } from "./support/e2e-database.mjs";
import { startFontCatalogue } from "./support/font-catalogue-server.mjs";
import { removeOwedMigrations } from "./support/owed-migrations.mjs";
import { dropServerDatabase } from "./support/server-database.mjs";
import { judgeStrays, STRAYS_ENV } from "./support/usage-strays.mjs";
import { newContextsSendPageOrigin } from "./tests/support/page-origin";
import { signIn, STORAGE_STATE } from "./tests/support/session.mjs";

export { STORAGE_STATE } from "./tests/support/session.mjs";

/**
 * Signs the seeded dev user in once, before the first test, and stores the
 * session that `tests/support/test` makes each spec file's own account with,
 * and renews as the suite runs.
 *
 * Doing it here once is Playwright's documented shape for authentication.
 *
 * Runs after `webServer` is up, which is Playwright's order and the order this
 * needs: the database is empty until the server boots, applies the schema and
 * seeds the user this depends on.
 *
 * Then spends the site default's one "first header fills it" and puts the
 * starter back (`claimFirstFill`), so no spec's seeded header can change the
 * default a later spec reads; not on the run of that fill's own spec, nor on
 * a site drawing its header and footer in code, which has no default to fill.
 *
 * Also starts the stand-in Google Fonts catalogue, which nothing reaches until
 * a spec adds a font. The run's teardown removes the migrations the run's
 * tests wrote (`removeOwedMigrations`), stops the catalogue and, on PostgreSQL
 * and MySQL, drops the database `scripts/reset-e2e-db.mjs` created for the run.
 */
async function globalSetup(config: FullConfig): Promise<() => Promise<void>> {
  const baseURL = config.projects[0]?.use?.baseURL;
  if (!baseURL) throw new Error("[e2e] No baseURL configured.");
  // Every request client this setup makes (`request.newContext`, as
  // `claimFirstFill` does) sends its writes as the admin's own pages do,
  // naming the origin they come from, as the test workers' clients do
  // (`./tests/support/visible`). This process loads no fixture, so it is
  // said here.
  newContextsSendPageOrigin(request);
  // The run's database, by the port the server was started on, as the
  // config named it.
  const database = e2eDatabase({ port: Number(new URL(baseURL).port) });
  const stopCatalogue = await startFontCatalogue();
  await signIn(baseURL);
  if (
    process.env.E2E_FIRST_FILL_ONLY !== "1" &&
    process.env.E2E_HEADER_FOOTER_IN_CODE_ONLY !== "1"
  ) {
    await claimFirstFill(baseURL, STORAGE_STATE);
  }
  return async () => {
    try {
      await removeOwedMigrations();
      await stopCatalogue();
    } finally {
      if (database.dialect !== "sqlite") await dropServerDatabase(database);
    }
    // Last, once every test has run: a request any server of the run
    // made to the usage-data ingest fails a run that is a test run by the
    // site's own rules.
    const strays = process.env[STRAYS_ENV];
    if (strays) await judgeStrays(strays);
  };
}

export default globalSetup;
