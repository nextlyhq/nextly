/**
 * The question itself: who asks, how much it may do, what it may see, and the
 * two answers. "Don't allow" comes first and "Allow" is never focused for the
 * person. Inside another page there is nothing to choose or press at all.
 *
 * @module admin/consent/AskCard
 */
import { Button } from "@nextlyhq/plugin-sdk/admin";
import { useId, type JSX } from "react";

import type { AccessCeiling } from "../../oauth/sign-in/ceiling";
import type { AskAnswer } from "../../oauth/sign-in/consent-request";

import type { Choice } from "./choice";
import { Content, contentProblem, Levels } from "./Choices";
import { NAMED_BUTTON, QUIET, Technical, Warning, WhoAsks } from "./parts";
import * as words from "./words";

/** A person's answer. */
export type Decision =
  | { readonly allow: true; readonly ceiling: AccessCeiling }
  | { readonly allow: false };

const BUTTON = `${NAMED_BUTTON} w-full px-3`;

/** Why "Allow" isn't there, and how the site brings it back. */
const CantAllow = (): JSX.Element => (
  <Warning>
    {words.CANT_ALLOW_HERE}{" "}
    <a
      href={words.FRAMING_DOCS}
      className="underline underline-offset-2"
      rel="noreferrer"
    >
      {words.CANT_ALLOW_HOW}
    </a>
  </Warning>
);

/** "Allow", never focused for the person. */
function Allow({
  waits,
  problemId,
  sending,
  onAllow,
}: {
  /** Whether a choice is missing. */
  waits: boolean;
  /** Names the line that says which one. */
  problemId: string;
  sending: Decision | null;
  onAllow: () => void;
}): JSX.Element {
  return (
    <Button
      type="button"
      className={`${BUTTON} aria-disabled:opacity-50`}
      disabled={sending !== null}
      aria-busy={sending?.allow === true}
      // Not disabled while a choice is missing: it stays reachable, and says
      // what it waits for.
      aria-disabled={waits || undefined}
      aria-describedby={waits ? problemId : undefined}
      onClick={() => {
        if (!waits) onAllow();
      }}
    >
      Allow
    </Button>
  );
}

export function AskCard({
  answer,
  choice,
  onChoice,
  site,
  person,
  isFramed,
  mayAllow,
  notice,
  sending,
  onDecide,
}: {
  answer: AskAnswer;
  choice: Choice;
  onChoice: (choice: Choice) => void;
  site: string;
  person: string | null;
  /** Whether the page is shown inside another one. */
  isFramed: boolean;
  /** Whether the page's own headers let "Allow" be drawn. */
  mayAllow: boolean;
  /** Why the question is asked again, where it is. */
  notice: string | null;
  /** The answer being sent. */
  sending: Decision | null;
  onDecide: (decision: Decision) => void;
}): JSX.Element {
  const { app, content, mostContent } = answer;
  const { level, chosen } = choice;
  const problemId = useId();
  const deny = (label: string) => (
    <Button
      type="button"
      variant="outline"
      className={BUTTON}
      disabled={sending !== null}
      aria-busy={sending?.allow === false}
      onClick={() => onDecide({ allow: false })}
    >
      {label}
    </Button>
  );
  const asks = (
    <>
      {notice === null ? null : (
        <p role="alert" className="text-sm font-medium">
          {notice}
        </p>
      )}
      <WhoAsks
        app={app}
        site={site}
        person={person}
        heading={words.wantsToConnect(app.name, site)}
        detailsChanged={answer.detailsChanged}
      />
    </>
  );
  if (isFramed) {
    return (
      <>
        {asks}
        <CantAllow />
      </>
    );
  }
  const technical = <Technical>{words.clientIdOf(app.clientId)}</Technical>;
  if (content.length === 0) {
    return (
      <>
        {asks}
        <p className="text-sm leading-5 [overflow-wrap:anywhere]">
          <strong className="font-semibold">
            {words.nothingToRead(app.name)}
          </strong>{" "}
          {words.NOTHING_TO_READ_WHY}
        </p>
        {deny(words.goBackTo(app.name))}
        {technical}
      </>
    );
  }
  return (
    <>
      {asks}
      <Levels
        answer={answer}
        level={level}
        onLevel={next => onChoice({ level: next, chosen })}
      />
      <Content
        answer={answer}
        chosen={chosen}
        onChosen={next => onChoice({ level, chosen: next })}
        problemId={problemId}
      />
      {words.warningsOf(app).map(line => (
        <Warning key={line}>{line}</Warning>
      ))}
      {mayAllow ? null : <CantAllow />}
      <div className="grid gap-2.5">
        <div
          className={`grid gap-2.5 ${mayAllow ? "grid-cols-2" : "grid-cols-1"}`}
        >
          {deny("Don’t allow")}
          {mayAllow ? (
            <Allow
              waits={contentProblem(chosen, mostContent) !== null}
              problemId={problemId}
              sending={sending}
              onAllow={() => {
                // In the order they were shown.
                const collections = content
                  .map(({ slug }) => slug)
                  .filter(slug => chosen.has(slug));
                onDecide({ allow: true, ceiling: { level, collections } });
              }}
            />
          ) : null}
        </div>
        <p className={QUIET}>{words.LASTS}</p>
      </div>
      {technical}
    </>
  );
}
