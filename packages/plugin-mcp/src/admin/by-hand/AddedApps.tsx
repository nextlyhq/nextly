/**
 * The apps added by hand, newest first, each with its client ID to read again
 * and the addresses it returns to, and a way to remove it: an app's name is
 * free for another only once it is gone, and its addresses never change.
 *
 * @module admin/by-hand/AddedApps
 */
import { Button } from "@nextlyhq/plugin-sdk/admin";
import { useId, useRef, useState, type JSX } from "react";

import { QUIET } from "../status/parts";
import * as words from "../status/words";

import { RemoveDialog } from "./RemoveDialog";

/** The most the route answers at once; older ones come as these go. */
export const MOST_LISTED = 100;

/** An app added by hand, as its route answers it. */
interface AddedApp {
  readonly id: string;
  readonly name: string;
  readonly clientId: string;
  readonly redirectUris: readonly string[];
}

/** The newest of them, as the route answers it. */
export interface AddedAppsPage {
  readonly items: readonly AddedApp[];
  readonly meta: { readonly hasNext: boolean };
}

function AppRow({
  app: { name, clientId, redirectUris },
  onRemove,
}: {
  app: AddedApp;
  /** Told with the button, which takes the focus back. */
  onRemove: (button: HTMLElement) => void;
}): JSX.Element {
  return (
    <li className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
      <div className="grid min-w-0 gap-0.5 [overflow-wrap:anywhere]">
        <span className="text-sm font-medium text-foreground">{name}</span>
        <code className="font-mono text-xs text-foreground">{clientId}</code>
        <span className={QUIET}>
          {words.RETURNS_TO} {redirectUris.join(", ")}
        </span>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="shrink-0"
        onClick={event => onRemove(event.currentTarget)}
      >
        <span>
          {/* The space stands outside: a name is read without the spaces a
              part begins with. */}
          {words.REMOVE} <span className="sr-only">{name}</span>
        </span>
      </Button>
    </li>
  );
}

export function AddedApps({
  endpoint,
  page: { items, meta },
  onRemoved,
  focusAfterRemoval,
}: {
  endpoint: string;
  page: AddedAppsPage;
  onRemoved: () => void;
  /** Puts the focus on what stays when a row, with its button, goes. */
  focusAfterRemoval: () => void;
}): JSX.Element | null {
  const headingId = useId();
  const [asked, setAsked] = useState<AddedApp | null>(null);
  const [removed, setRemoved] = useState<string | null>(null);
  // The button that asked; none once its app is gone.
  const opener = useRef<HTMLElement | null>(null);
  const isEmpty = items.length === 0;
  if (isEmpty && asked === null && removed === null) return null;
  return (
    <div className="mt-4 grid min-w-0 gap-2">
      {isEmpty ? null : (
        <>
          <h3
            id={headingId}
            className="text-xs font-semibold text-muted-foreground"
          >
            {words.ADDED_BY_HAND}
          </h3>
          <ul
            aria-labelledby={headingId}
            className="m-0 grid min-w-0 list-none divide-y divide-border p-0"
          >
            {items.map(app => (
              <AppRow
                key={app.id}
                app={app}
                onRemove={button => {
                  opener.current = button;
                  setRemoved(null);
                  setAsked(app);
                }}
              />
            ))}
          </ul>
        </>
      )}
      {meta.hasNext ? (
        <p className={QUIET}>{words.onlyNewest(MOST_LISTED)}</p>
      ) : null}
      <p role="status" className={removed === null ? "sr-only" : QUIET}>
        {removed === null ? "" : words.isRemoved(removed)}
      </p>
      {asked === null ? null : (
        <RemoveDialog
          key={asked.id}
          endpoint={endpoint}
          app={asked}
          onClose={() => setAsked(null)}
          onRemoved={() => {
            opener.current = null;
            setRemoved(asked.name);
            setAsked(null);
            onRemoved();
          }}
          returnFocus={() =>
            opener.current === null
              ? focusAfterRemoval()
              : opener.current.focus()
          }
        />
      )}
    </div>
  );
}
