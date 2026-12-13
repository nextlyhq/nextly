"use client";

import { Button } from "@nextlyhq/ui";
import type { JSX, ReactNode } from "react";

import { doorChoiceLabel } from "./activity-log-address";
import { agentPrincipalOf, type RowView } from "./activity-row-model";

/** Where an approval was given, as the panel says it. */
const APPROVAL_PLACES: Readonly<Record<string, string>> = {
  phone: "On phone",
  browser: "In the browser",
  admin: "In the admin",
};

/** One line of a details list. */
export interface DetailLine {
  term: string;
  value: ReactNode;
  note?: ReactNode;
  action?: ReactNode;
}

/** A link-styled button that narrows the list. */
function ListLink({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}): JSX.Element {
  return (
    <Button
      variant="link"
      size="sm"
      className="mt-0.5 block h-auto p-0 text-left text-[13.5px] font-normal"
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** What the "Who" lines can do: narrow the list to a person, a key or a session. */
export interface WhoContext {
  /** Whether agents' sessions can be filtered on: not while AI is off. */
  sessionsOffered: boolean;
  /** The session the list is narrowed to. */
  session: string | undefined;
  onWho: (who: string) => void;
  onSession: (session: string) => void;
}

/** Text after `prefix`, when it starts with it: "Till sync" from "API key Till sync". */
function after(prefix: string, words: string): string {
  return words.startsWith(prefix) ? words.slice(prefix.length) : words;
}

/** "For <person>", with what it means for this kind of actor. */
function forLine(row: RowView, note: string): DetailLine[] {
  const person = row.item.actor.person;
  return person ? [{ term: "For", value: person.name, note }] : [];
}

/** A person's row: their name, and their own activity where the read names them by id. */
function personLines(row: RowView, context: WhoContext): DetailLine[] {
  const id = row.item.actor.person?.id;
  return [
    {
      term: "Person",
      value: row.actor.lead,
      ...(id
        ? {
            action: (
              <ListLink onClick={() => context.onWho(`user:${id}`)}>
                Their activity
              </ListLink>
            ),
          }
        : {}),
    },
  ];
}

/** Where an agent's request was approved or refused, when it was. */
function approvalLines(row: RowView): DetailLine[] {
  const agent = row.item.actor.agent;
  const via = agent?.approvedVia;
  if (!via || !Object.hasOwn(APPROVAL_PLACES, via)) return [];
  return [
    {
      term: agent?.decision === "refused" ? "Refused" : "Approved",
      value: APPROVAL_PLACES[via],
    },
  ];
}

/** An agent's session, with the way to show only it. */
function sessionLines(row: RowView, context: WhoContext): DetailLine[] {
  const session = row.item.actor.agent?.session;
  if (!session || !context.sessionsOffered) return [];
  const person = row.item.actor.person;
  return [
    {
      term: "Session",
      value: person ? `${row.actor.lead} for ${person.name}` : row.actor.lead,
      ...(session !== context.session
        ? {
            action: (
              <ListLink onClick={() => context.onSession(session)}>
                Show this session
              </ListLink>
            ),
          }
        : {}),
    },
  ];
}

/**
 * Whom an agent acted for: the person, with what that means; else what the
 * read's words name (a key whose maker has no name). A key the read sends is
 * on its own line.
 */
function agentForLines(row: RowView): DetailLine[] {
  if (row.item.actor.person) {
    return forLine(row, "The agent can never do more than this person can.");
  }
  const principal = agentPrincipalOf(row.item);
  return principal && !principal.isKey
    ? [{ term: "For", value: principal.name }]
    : [];
}

/** An agent's row: the agent, whom it acted for, its door, key, approval and session. */
function agentLines(row: RowView, context: WhoContext): DetailLine[] {
  const door = row.item.actor.agent?.door;
  const doorWords = door ? doorChoiceLabel(door) : undefined;
  const key = row.item.actor.key?.name;
  return [
    { term: "Agent", value: row.actor.lead },
    ...agentForLines(row),
    ...(doorWords ? [{ term: "Door", value: doorWords }] : []),
    ...(key ? [{ term: "Key", value: key }] : []),
    ...approvalLines(row),
    ...sessionLines(row, context),
  ];
}

/** An API key's row: its name, its maker, and what it did where the read names it by id. */
function keyLines(row: RowView, context: WhoContext): DetailLine[] {
  const key = row.item.actor.key;
  const id = key?.id;
  return [
    {
      term: "API key",
      // The key's own name, or the read's words for one that is gone.
      value: key?.name ?? row.actor.lead,
      ...(key?.madeBy ? { note: `Made by ${key.madeBy}` } : {}),
      ...(id
        ? {
            action: (
              <ListLink onClick={() => context.onWho(`key:${id}`)}>
                What this key did
              </ListLink>
            ),
          }
        : {}),
    },
  ];
}

/** A deployment's row: its host and commit. */
function deploymentLines(row: RowView): DetailLine[] {
  const deployment = row.item.actor.deployment;
  return [
    {
      term: "Deployment",
      value: deployment?.host ?? "Unknown host",
      ...(deployment?.commit
        ? {
            note: (
              <>
                Commit{" "}
                <code className="font-mono text-xs">{deployment.commit}</code>
              </>
            ),
          }
        : {}),
    },
  ];
}

/** The "Who" lines of each kind of actor. */
const WHO_LINES: Readonly<
  Record<
    RowView["actor"]["avatar"],
    (row: RowView, context: WhoContext) => DetailLine[]
  >
> = {
  anonymous: row => [
    { term: "Who", value: row.actor.lead, note: "No account was signed in." },
  ],
  unrecorded: row => [{ term: "Who", value: row.actor.lead }],
  person: personLines,
  agent: agentLines,
  "api-key": keyLines,
  automation: row => [
    { term: "Automation", value: row.actor.lead },
    ...forLine(row, "It runs as the person who set it up."),
  ],
  release: row => [
    { term: "Release", value: after("Release ", row.actor.lead) },
    ...forLine(row, "It publishes as the person who scheduled it."),
  ],
  plugin: row => [
    {
      term: "Plugin",
      value: after("Plugin ", row.actor.lead),
      note: "Its own start-up",
    },
  ],
  deployment: deploymentLines,
  system: () => [
    {
      term: "System",
      value: "Nextly itself",
      note: "Work no person or job started",
    },
  ],
};

/** The "Who" lines: the actor in full, and whoever stood behind it. */
export function whoLines(row: RowView, context: WhoContext): DetailLine[] {
  return WHO_LINES[row.actor.avatar](row, context);
}
