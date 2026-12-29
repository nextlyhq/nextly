"use client";

/**
 * Controls the person's role does not let them use, drawn as they are and
 * disabled with the reason, the way a lock holds them (`HeldByLock`).
 *
 * Held for one kind of change (`pageEditKinds`' kinds): the kind every
 * change the controls inside make is, so a control is held exactly where a
 * save would be refused for the person, and the sentence says what their
 * role can do and who to ask.
 *
 * @module held-for-role
 */
import type { PageEditKind } from "@nextlyhq/blocks-engine";
import * as React from "react";

import {
  heldForRole,
  heldUnlessAny,
  useAllowedEdits,
} from "../rights/editor-rights";

import { HeldByLock } from "./held-by-lock";

/**
 * `children`, held when the person may not make `kind`, under the reason;
 * as they are otherwise.
 */
export function HeldForRole({
  kind,
  children,
}: {
  /**
   * The kind of change every control inside makes; or, for controls that
   * may each make one of several, the kinds: held only where the person may
   * make none of them.
   */
  kind: PageEditKind | ReadonlySet<PageEditKind>;
  children: React.ReactNode;
}): React.JSX.Element {
  const allowed = useAllowedEdits();
  const reason =
    typeof kind === "string"
      ? heldForRole(allowed, kind)
      : heldUnlessAny(allowed, kind);
  const reasonId = React.useId();
  if (reason === undefined) return <>{children}</>;
  return (
    <div className="nx-inspector__held-for-role">
      <p id={reasonId} className="nx-inspector__held-reason">
        {reason}
      </p>
      <HeldByLock reasonId={reasonId}>{children}</HeldByLock>
    </div>
  );
}
