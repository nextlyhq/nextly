/**
 * Why a site is held, as the admin words it: the stamp's environment and the
 * deploy's, a bad `NEXTLY_ENV` value, or another project of the host, and
 * nothing that names a project, a database or an address. A module of types
 * alone, so System health's answer can name it without loading the start.
 *
 * @module domains/environments/held/reason
 * @experimental
 */

import type { SiteEnvironment } from "../environments";

/** Why a site is held, as the admin words it. @experimental */
export type HeldReasonView =
  | {
      kind: "unknown-environment-value";
      value: string;
      allowed: readonly SiteEnvironment[];
    }
  | {
      kind: "differs-from-stamp";
      stamped: SiteEnvironment;
      environment: SiteEnvironment;
    }
  | {
      kind: "another-host-project";
      host: string;
      /** The held site runs on the very database the stamp was written in. */
      sameDatabase: boolean;
    }
  | { kind: "stamp-unreadable" };
