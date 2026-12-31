/**
 * @public Stable string constants for the D69 document/auth/media event
 * families. Use these instead of hand-typing event names when subscribing via
 * `ctx.events.on(...)`. (Collection events are dynamic `collection.<slug>.*` and
 * are not enumerated here.) Event names + payloads are semver-protected (D40).
 */
export const DocumentEvents = {
  Published: "document.published",
  StatusChanged: "document.statusChanged",
  // General "the status field changed" seam: fires on every status transition
  // (carries previousStatus/status), where Published/StatusChanged are the
  // narrower events. Enumerated so plugins can subscribe without string casts.
  StatusTransition: "document.statusTransition",
} as const;

export const AuthEvents = {
  Registered: "auth.registered",
  LoggedIn: "auth.loggedIn",
  EmailVerified: "auth.emailVerified",
  PasswordChanged: "auth.passwordChanged",
  PasswordReset: "auth.passwordReset",
} as const;

export const MediaEvents = {
  Uploaded: "media.uploaded",
  Deleted: "media.deleted",
} as const;

/**
 * @experimental Account lifecycle events core emits after the change commits. Plugins
 * subscribe to these; the per-plugin bus refuses to let one emit them.
 */
export const UserEvents = {
  Created: "user.created",
  Deleted: "user.deleted",
} as const;

/** @experimental The payload of `user.created`. */
export interface UserCreatedPayload {
  userId: string;
}

/** @experimental The payload of `user.deleted`. */
export interface UserDeletedPayload {
  userId: string;
}

/**
 * @experimental A Single's lifecycle events, emitted by core after the change
 * commits, whichever way the Single changed: the Schema Builder, code, or a
 * migration applied where plugins are set up (not `nextly migrate`, nor a
 * production boot, which applies migrations before plugins are set up).
 * Plugins subscribe to these; the per-plugin bus
 * refuses to let one emit them. The same changes reach `ctx.hooks.onSingleCreate`,
 * `onSingleDelete`, `onSingleRename` and `onSingleFirstSave` inside the change's
 * transaction.
 */
export const SingleEvents = {
  Created: "single.created",
  Deleted: "single.deleted",
  Renamed: "single.renamed",
  /**
   * The first time someone saves the Single's document. A read that stores its
   * defaults is not a save, and emits nothing.
   */
  FirstSaved: "single.firstSaved",
} as const;

/** @experimental The payload of `single.created`: the new Single's slug. */
export interface SingleCreatedPayload {
  slug: string;
}

/** @experimental The payload of `single.deleted`: the removed Single's slug. */
export interface SingleDeletedPayload {
  slug: string;
}

/**
 * @experimental The payload of `single.renamed`: its slug and its label, each
 * as it was and as it is. A change of only one carries the other unchanged
 * (`from` equal to `to`), so a listener reads one shape for every rename.
 */
export interface SingleRenamedPayload {
  slug: { from: string; to: string };
  label: { from: string; to: string };
}

/** @experimental The payload of `single.firstSaved`: the Single's slug and its document's id. */
export interface SingleFirstSavedPayload {
  slug: string;
  id: string;
}

/**
 * Emitted by core after a plugin's stored settings change, with
 * `{ plugin, changedKeys }`. Not part of the SDK's constant objects: plugins
 * subscribe by this name, which the generated event types include.
 */
export const PLUGIN_SETTINGS_CHANGED_EVENT = "plugin.settings.changed";

export type DocumentEventName =
  (typeof DocumentEvents)[keyof typeof DocumentEvents];
export type AuthEventName = (typeof AuthEvents)[keyof typeof AuthEvents];
export type MediaEventName = (typeof MediaEvents)[keyof typeof MediaEvents];
export type UserEventName = (typeof UserEvents)[keyof typeof UserEvents];
export type SingleEventName = (typeof SingleEvents)[keyof typeof SingleEvents];
