/**
 * What a person's change of one of the site's stored switches runs on, for
 * the routes that change them (`api/usage-data`, `api/system-alert-emails`):
 * the running site's meta store, and one transaction of its adapter
 * (`storedSwitchTransaction`) for the switch and the activity row
 * `recordChange` writes, run again when it loses a deadlock.
 *
 * @module api/site-switch-change-deps
 */

import { getService } from "../di/service-access";
import {
  storedSwitchTransaction,
  type StoredSwitchChangeDeps,
} from "../domains/meta/stored-switch";

export function siteSwitchChangeDeps(
  recordChange: StoredSwitchChangeDeps["recordChange"]
): StoredSwitchChangeDeps {
  return {
    meta: getService("metaService"),
    transaction: storedSwitchTransaction(getService("adapter")),
    recordChange,
  };
}
