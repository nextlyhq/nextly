/**
 * What a plugin reads of the site it runs on, and its held bulk sends.
 */

import type {
  BulkSendDeclaration,
  BulkSendDecision,
} from "../../domains/environments/bulk-sends/declare";
import type {
  BulkSendHandlers,
  HeldKindDeclaration,
} from "../../domains/environments/bulk-sends/registry";
import type { SiteEnvironment } from "../../domains/environments/environments";

/**
 * @experimental What `ctx.site.read()` answers. Frozen.
 */
export interface PluginSiteReading {
  /** The site's one environment, decided at start from its deploy. */
  readonly environment: SiteEnvironment;
  /**
   * Whether the site started held: its deploy and its database's stamp
   * disagree (a copied database), or `NEXTLY_ENV` holds no environment. A held
   * site keeps its outgoing sends waiting until a person says what it is.
   */
  readonly held: boolean;
}

/**
 * @experimental A plugin's bulk and scheduled sends (`ctx.site.bulkSends`): a
 * send to many people, or one scheduled for later (a newsletter, a campaign),
 * held unsent while the site is not production or is held, and listed in
 * Settings › Environments until a person releases or discards it.
 */
interface PluginBulkSends {
  /**
   * Declare what releasing and discarding this plugin's held sends of `kind`
   * does, and what one is called. Call it when the plugin starts, before
   * declaring a send of that kind. `release` sends it now through core's
   * email (`ctx.services.email`), which follows the site's email rule; it
   * must send, never declare the send again.
   */
  handle(kind: string, handlers: BulkSendHandlers): void;
  /**
   * Ask before a bulk or scheduled send. `{ held: false }`: the site is
   * production and not held, so send it now. `{ held: true, id }`: it is
   * held, and nothing is to be sent; a person's Release later calls the
   * kind's `release`. Declaring the same `ref` again holds it once, and a
   * send already held stays held, for a person to release, even once the
   * site sends normally.
   */
  declare(send: BulkSendDeclaration): Promise<BulkSendDecision>;
}

/**
 * @experimental The read-only `site` view of the plugin context.
 */
export interface PluginSiteView {
  /**
   * The site's environment and whether it is held: decided once, at the first ask
   * after the database connects, and the same answer at every later one. A
   * promise because a plugin's `init` can run before the start decides it;
   * asking then decides it.
   */
  read(): Promise<PluginSiteReading>;
  /** This plugin's bulk and scheduled sends, held outside production. */
  readonly bulkSends: PluginBulkSends;
  /**
   * Declare a kind of outgoing side effect this plugin holds itself while the
   * site is held (a search ping), so what waits counts it beside core's own:
   * the held banner and Settings › Environments. The plugin keeps what it
   * holds in its own package; `count` answers how many wait now.
   */
  declareHeld(kind: string, held: HeldKindDeclaration): void;
  /**
   * The site's production addresses, the origins its real visitors use, as
   * the deploy names them in `NEXTLY_PRODUCTION_ADDRESSES`: http(s) origins,
   * in order, each once; none where it names none. Read from the deploy
   * alone, with no database, so a plugin may read it anywhere, a save's
   * transaction included, and never reads the variable itself.
   */
  readonly productionAddresses: readonly string[];
  /**
   * The hostnames this site is served from, lower-case and without a port,
   * each once: its own origin (`NEXT_PUBLIC_APP_URL`, else the request's
   * known address), the origins in `NEXTLY_ALLOWED_ORIGINS` and
   * `NEXTLY_PRODUCTION_ADDRESSES`, Vercel's addresses for the deployment,
   * and the host each storage adapter serves its public files from: its
   * bucket, the CDN or custom domain in front of it, or a public Vercel Blob
   * store's own host. For a plugin that accepts an
   * address from outside and must refuse one on the site's own domains,
   * where anyone who can upload a file can put content the site appears to
   * publish. Read at each ask, with no database. Frozen.
   */
  readonly ownHosts: readonly string[];
}
