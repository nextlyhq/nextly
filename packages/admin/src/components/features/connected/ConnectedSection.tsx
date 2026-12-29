"use client";

/**
 * Settings › AI › Access, "Connected apps and devices": what can work on the
 * site for somebody, and ending it. Whoever manages AI access sees
 * everybody's; anyone else sees their own, and nothing says that there are
 * others.
 *
 * Each part of the list is read on its own, so one that can't be loaded says
 * so and hides none of the others.
 *
 * @module components/features/connected/ConnectedSection
 */
import { Button } from "@nextlyhq/ui";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type JSX,
  type ReactNode,
} from "react";

import {
  useConnections,
  useConnectionSources,
} from "@admin/hooks/queries/useConnected";
import { isApiError } from "@admin/lib/api/parseApiError";
import type {
  Connection,
  ConnectionSource,
} from "@admin/services/connectedApi";

import { AGENT_KEYS, CONNECTED_WORDS, SIGN_INS } from "./connected-words";
import { ConnectionRow } from "./ConnectionRow";
import { RevokeAllDialog, RevokeOneDialog } from "./RevokeDialogs";

/** The command that signs a computer in. */
const Login = (): JSX.Element => <code>nextly login</code>;

/** The part of core's own sources; a source's name holds a colon. */
const COMPUTERS = "computers";

/** One heading of the list, and the sources that stand under it. */
interface Part {
  /** One name for each part: its source's, or `computers` for core's own. */
  name: string;
  title: string;
  about: ReactNode;
  sources: ConnectionSource[];
}

/** The parts: core's two sources under one heading, and each other's alone. */
function partsOf(sources: readonly ConnectionSource[]): Part[] {
  const core = [SIGN_INS, AGENT_KEYS];
  const computers = sources.filter(each => core.includes(each.source));
  return [
    ...(computers.length === 0
      ? []
      : [
          {
            name: COMPUTERS,
            title: CONNECTED_WORDS.computers,
            about: (
              <>
                Command-line sign-ins made with <Login />, the agents working
                through them, and API keys made for agents.
              </>
            ),
            sources: computers,
          },
        ]),
    ...sources
      .filter(each => !core.includes(each.source))
      .map(each => ({
        name: each.source,
        title: each.title,
        about: each.about,
        sources: [each],
      })),
  ];
}

export function ConnectedSection({
  accessOff,
}: {
  /** Whether AI access is at Off, where what is connected waits. */
  accessOff: boolean;
}): JSX.Element | null {
  const parts = useConnectionSources();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [asked, setAsked] = useState<Connection | "all" | null>(null);
  // Which sources hold nothing, as each answers: one that isn't read yet, or
  // can't be, is not known to.
  const [empty, setEmpty] = useState<Readonly<Record<string, boolean>>>({});
  const sayEmpty = useCallback(
    (source: string, isEmpty: boolean) =>
      setEmpty(before =>
        before[source] === isEmpty ? before : { ...before, [source]: isEmpty }
      ),
    []
  );

  // Somebody without a role is told nothing of it, as the server answers them.
  if (isApiError(parts.error) && parts.error.status === 403) return null;

  const everybody = parts.data?.everybody === true;
  const nothing =
    parts.data?.sources.every(each => empty[each.source] === true) ?? true;
  const close = {
    onClose: () => setAsked(null),
    // The row, and its button, may be gone by the time the question closes.
    returnFocus: () => heading.current?.focus(),
  };
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2
            id={headingId}
            ref={heading}
            tabIndex={-1}
            className="text-xs font-semibold uppercase tracking-wider text-muted-foreground outline-none"
          >
            {CONNECTED_WORDS.title}
          </h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {accessOff ? CONNECTED_WORDS.whileOff : CONNECTED_WORDS.atOnce}
          </p>
        </div>
        {nothing ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-danger-text"
            onClick={() => setAsked("all")}
          >
            {everybody
              ? CONNECTED_WORDS.revokeAll
              : CONNECTED_WORDS.revokeAllMine}
          </Button>
        )}
      </div>
      {parts.isError ? (
        <Failed
          words={CONNECTED_WORDS.allFailed}
          onRetry={() => void parts.refetch()}
        />
      ) : null}
      {parts.data === undefined ? (
        parts.isError ? null : (
          <p role="status" className="text-sm text-muted-foreground">
            {CONNECTED_WORDS.loading}
          </p>
        )
      ) : (
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          {partsOf(parts.data.sources).map((part, at) => (
            <PartOfList
              key={part.name}
              part={part}
              first={at === 0}
              everybody={everybody}
              empty={empty}
              onEmpty={sayEmpty}
              onRevoke={setAsked}
            />
          ))}
          <p className="border-t border-border px-4 py-3 text-xs leading-relaxed text-muted-foreground">
            {CONNECTED_WORDS.local[0]}
            <code>npx nextly mcp</code>
            {CONNECTED_WORDS.local[1]}
          </p>
        </div>
      )}
      {asked === null || parts.data === undefined ? null : asked === "all" ? (
        <RevokeAllDialog
          sources={parts.data.sources}
          everybody={everybody}
          {...close}
        />
      ) : (
        <RevokeOneDialog connection={asked} {...close} />
      )}
    </section>
  );
}

/** What can't be read, and asking again. */
function Failed({
  words,
  onRetry,
}: {
  words: string;
  onRetry: () => void;
}): JSX.Element {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3">
      <p className="text-sm text-destructive">{words}</p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        {CONNECTED_WORDS.retry}
      </Button>
    </div>
  );
}

interface PartProps {
  part: Part;
  first: boolean;
  everybody: boolean;
  /** Which sources are known to hold nothing, and saying so of one. */
  empty: Readonly<Record<string, boolean>>;
  onEmpty: (source: string, isEmpty: boolean) => void;
  onRevoke: (connection: Connection) => void;
}

function PartOfList({
  part,
  first,
  everybody,
  empty,
  onEmpty,
  onRevoke,
}: PartProps): JSX.Element {
  const titleId = useId();
  const none = part.sources.every(each => empty[each.source] === true);
  const sentence = everybody
    ? CONNECTED_WORDS.noneOfAnyone
    : CONNECTED_WORDS.noneOfMine;
  return (
    <section
      aria-labelledby={titleId}
      className={first ? undefined : "border-t border-border"}
    >
      <div className="flex flex-col gap-0.5 px-4 py-3">
        <h3 id={titleId} className="text-sm font-semibold text-foreground">
          {part.title}
        </h3>
        {part.about === null ? null : (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {part.about}
          </p>
        )}
      </div>
      {part.sources.map(each => (
        <SourceRows
          key={each.source}
          source={each.source}
          everybody={everybody}
          onRevoke={onRevoke}
          onEmpty={onEmpty}
        />
      ))}
      {none ? (
        <p className="px-4 pb-3 text-sm text-muted-foreground">
          {part.name === COMPUTERS ? (
            <>
              {sentence[0]} <Login />
              {everybody ? " " : ""}
              {sentence[1]}
            </>
          ) : (
            CONNECTED_WORDS.none
          )}
        </p>
      ) : null}
    </section>
  );
}

/** One source's connections, a page at a time. */
function SourceRows({
  source,
  everybody,
  onRevoke,
  onEmpty,
}: {
  source: string;
  everybody: boolean;
  onRevoke: (connection: Connection) => void;
  onEmpty: (source: string, isEmpty: boolean) => void;
}): JSX.Element | null {
  const rows = useConnections(source);
  const isEmpty = rows.data?.pages[0]?.meta.total === 0;
  useEffect(() => onEmpty(source, isEmpty), [source, isEmpty, onEmpty]);

  if (rows.data === undefined) {
    return (
      <div className="border-t border-border px-4 py-3">
        {rows.isError ? (
          <Failed
            words={CONNECTED_WORDS.failed}
            onRetry={() => void rows.refetch()}
          />
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {CONNECTED_WORDS.loading}
          </p>
        )}
      </div>
    );
  }
  if (isEmpty) return null;
  return (
    <>
      <ul>
        {rows.data.pages
          .flatMap(page => page.items)
          .map(connection => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              everybody={everybody}
              onRevoke={onRevoke}
            />
          ))}
      </ul>
      {rows.isError ? (
        <div className="border-t border-border px-4 py-3">
          <Failed
            words={CONNECTED_WORDS.failed}
            // What failed is what is asked again: the next page, or all that
            // is shown, which may hold what stands no more.
            onRetry={() =>
              void (rows.isFetchNextPageError
                ? rows.fetchNextPage()
                : rows.refetch())
            }
          />
        </div>
      ) : rows.hasNextPage ? (
        <div className="border-t border-border px-4 py-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={rows.isFetchingNextPage}
            onClick={() => void rows.fetchNextPage()}
          >
            {rows.isFetchingNextPage
              ? CONNECTED_WORDS.loadingMore
              : CONNECTED_WORDS.more}
          </Button>
        </div>
      ) : null}
    </>
  );
}
