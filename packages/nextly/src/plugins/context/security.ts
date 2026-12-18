/**
 * Core's security and audit helpers, as a plugin sees them.
 */

import type { PrincipalRef } from "../principals/types";
import type { PluginReceivedWebhooks } from "../security/inbound-webhooks";
import type { KeyedDigests } from "../security/keyed-digest";
import type { OneTimeSecrets } from "../security/one-time-secrets";
import type { OpaqueSecrets } from "../security/opaque-secrets";
import type { PasswordHelper } from "../security/password-helper";
import type { PluginSealedValues } from "../security/sealed-values";

/** @experimental Core's security helpers on `ctx.security`. */
export interface PluginSecurityApi {
  /** Hashing, verifying and checking passwords. */
  readonly passwords: PasswordHelper;
  /** Random secrets for the plugin's own records, with a stable hash. */
  readonly opaque: OpaqueSecrets;
  /** One-purpose links and codes, spent once. */
  readonly secrets: OneTimeSecrets;
  /**
   * Keyed one-way digests of values to compare without keeping them, under
   * the plugin's own key, stable across secret rotations.
   */
  readonly digests: KeyedDigests;
  /** Verifying the webhooks the plugin receives, in a common scheme or its own. */
  readonly webhooks: PluginReceivedWebhooks;
  /**
   * Sealing and opening the plugin's own secret values, such as an API key
   * kept in one of its tables, under the site's secret and bound to the
   * plugin's name and the path given.
   *
   * On every plugin's context, like `digests` and `secrets`, rather than
   * behind a capability: it reaches only the plugin's own data, bound to its
   * boot name under the site's secret, so it widens nothing a reviewer reads
   * a manifest for. `capabilities.secrets` names settings paths that core
   * encrypts, and needs a settings schema, so it is not a switch for this.
   */
  readonly sealed: PluginSealedValues;
}

/** @experimental Writing one plugin's declared audit events. */
export interface PluginAuditApi {
  write(event: {
    kind: string;
    actorUserId?: string | null;
    /**
     * The account the event is about. Must be an existing user's id, or the
     * row is stored without its `metadata` and a warning is logged naming the
     * kind, with only this value's length and whether it has a user id's
     * shape, never the value: a deleted target and one that never existed
     * look the same, and neither may keep data about them.
     */
    targetUserId?: string | null;
    /**
     * @experimental A plugin-defined signed-in person who acted, by kind and
     * id (a `Principal` will do). Never pass a person's id as `actorUserId`:
     * that column names staff users, and an id naming none is stored as an
     * erased account's. A row naming a person keeps its address, client and
     * metadata until their plugin reports them deleted; one written after
     * that is stored already erased. Not with `actorUserId`.
     */
    actorPrincipal?: PrincipalRef | null;
    /**
     * @experimental A plugin-defined signed-in person the event is about, as
     * `actorPrincipal` names one. Never pass a person's id as
     * `targetUserId`. Not with `targetUserId`.
     */
    targetPrincipal?: PrincipalRef | null;
    request?: Request;
    metadata?: Record<string, string | number | boolean>;
  }): Promise<void>;
}
