/**
 * What a person's change of one of the site's stored switches runs on, for
 * the routes that change them (`api/usage-data`, `api/system-alert-emails`):
 * the running site's meta store, and one transaction of its adapter
 * (`storedSwitchTransaction`) for the switch and the activity row
 * `recordChange` writes, run again when it loses a deadlock. Also how those
 * routes answer the change (`respondSwitchChange`), so both word it alike.
 *
 * @module api/site-switch-change-deps
 */

import { getService } from "../di/service-access";
import {
  storedSwitchTransaction,
  type StoredSwitchChangeDeps,
} from "../domains/meta/stored-switch";

import { respondMutation } from "./response-shapes";

export function siteSwitchChangeDeps(
  recordChange: StoredSwitchChangeDeps["recordChange"]
): StoredSwitchChangeDeps {
  return {
    meta: getService("metaService"),
    transaction: storedSwitchTransaction(getService("adapter")),
    recordChange,
  };
}

/**
 * The answer to a person's change of a stored switch: the mutation envelope,
 * its message saying whether the change moved the switch ("Usage data turned
 * on." or "Usage data is already on."), and the switch's state as its item.
 * `verb` agrees with the name ("is" or "are").
 */
export function respondSwitchChange<TState>(
  switchName: { name: string; verb: "is" | "are" },
  enabled: boolean,
  result: { changed: boolean; state: TState }
): Response {
  const word = enabled ? "on" : "off";
  const { name, verb } = switchName;
  return respondMutation(
    result.changed
      ? `${name} turned ${word}.`
      : `${name} ${verb} already ${word}.`,
    result.state
  );
}
