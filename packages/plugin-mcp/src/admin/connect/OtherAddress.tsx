/**
 * Whether the admin is open on another address than the one apps connect to,
 * and saying so: a key or an app made there may not be known here, and the
 * other way round, since a preview can keep a database of its own.
 *
 * @module admin/connect/OtherAddress
 */
import type { JSX } from "react";

import { Notice } from "../status/parts";
import * as words from "../status/words";

/** The origin whose admin belongs to `address`, or null for the one open now. */
export function otherAdminOf(address: string): string | null {
  const { origin } = new URL(address);
  return origin === window.location.origin ? null : origin;
}

/** The notice, on an address that isn't the one apps connect to. */
export function OtherAddress({
  address,
}: {
  address: string;
}): JSX.Element | null {
  if (otherAdminOf(address) === null) return null;
  return (
    <Notice
      text={words.otherAddress(
        new URL(address),
        new URL(window.location.origin)
      )}
    />
  );
}
