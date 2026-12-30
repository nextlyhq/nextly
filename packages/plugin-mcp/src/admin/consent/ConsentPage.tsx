"use client";

/**
 * The page on which a person allows an AI app, or doesn't: opened by the
 * app's own request, drawn alone in the approval page's bar and card. It asks
 * nothing until the site has said who the app is and what may be allowed, and
 * offers "Allow" only where no other site can frame it (`own-headers.ts`).
 *
 * @module admin/consent/ConsentPage
 */
import {
  ApprovalFrame,
  Button,
  usePluginClientConfig,
} from "@nextlyhq/plugin-sdk/admin";
import type { JSX } from "react";

import type { ReturnAnswer } from "../../oauth/sign-in/consent-request";
import { MCP_PLUGIN } from "../contract";

import { AskCard } from "./AskCard";
import { leaveFor } from "./leave";
import { NAMED_BUTTON, WhoAsks } from "./parts";
import { tellingOf } from "./tellings";
import { Answered, Told } from "./Told";
import { useConsent, type ConsentActions } from "./use-consent";
import * as words from "./words";

/** The MCP endpoint's path, once the admin knows this plugin's options. */
function useEndpoint(): string | undefined {
  const endpoint = usePluginClientConfig(MCP_PLUGIN)?.["endpoint"];
  return typeof endpoint === "string" ? endpoint : undefined;
}

/** The app's own request was wrong: nothing to allow, and only a way back. */
function WrongRequest({
  answer,
  site,
  person,
}: {
  answer: ReturnAnswer;
  site: string;
  person: string | null;
}): JSX.Element {
  const { app, redirectTo } = answer;
  return (
    <>
      <WhoAsks
        app={app}
        site={site}
        person={person}
        heading={words.wrongRequest(app.name)}
      />
      <p className="text-sm leading-5">{words.WRONG_REQUEST_WHY}</p>
      {/* A click: a link to this site never sends anyone on by itself. */}
      <Button
        type="button"
        variant="outline"
        className={NAMED_BUTTON}
        onClick={() => leaveFor(redirectTo)}
      >
        {words.goBackTo(app.name)}
      </Button>
    </>
  );
}

function Card({
  consent,
  choose,
  decide,
  retry,
  site,
  person,
}: ConsentActions & { site: string; person: string | null }): JSX.Element {
  if (consent.state === "loading") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Checking the app…
      </p>
    );
  }
  if (consent.state === "failed") {
    return <Told telling={tellingOf(consent.error, site)} onRetry={retry} />;
  }
  if (consent.state === "done") {
    const { app, granted, redirectTo } = consent;
    return (
      <Answered
        app={app}
        site={site}
        granted={granted}
        redirectTo={redirectTo}
      />
    );
  }
  if (consent.state === "returns") {
    return <WrongRequest answer={consent.answer} site={site} person={person} />;
  }
  return (
    <AskCard
      // Asked again, it is another card: what can be chosen may have changed.
      key={consent.asking}
      answer={consent.answer}
      choice={consent.choice}
      onChoice={choose}
      site={site}
      person={person}
      isFramed={consent.isFramed}
      mayAllow={consent.mayAllow}
      notice={consent.notice}
      sending={consent.sending}
      onDecide={decide}
    />
  );
}

export function ConsentPage(): JSX.Element {
  const actions = useConsent(useEndpoint());
  const { consent } = actions;
  const startAgain =
    consent.state === "asks" ? consent.answer.startAgain : null;
  return (
    <ApprovalFrame
      {...(startAgain === null ? {} : { nextPersonOpens: startAgain })}
    >
      {({ site, personName }) => (
        <Card {...actions} site={site} person={personName} />
      )}
    </ApprovalFrame>
  );
}
