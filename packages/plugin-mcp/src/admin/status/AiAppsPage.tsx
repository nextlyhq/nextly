"use client";

/**
 * Settings › AI › AI apps: how to connect an AI app to this site, what AI apps
 * may do on it now, and how many are connected. Everyone with a role may open
 * it; adding an app by hand, and how to turn signing in on, are for people who
 * manage AI access.
 *
 * @module admin/status/AiAppsPage
 */
import {
  apiErrorMessage,
  Badge,
  Button,
  FormSection,
  isApiError,
  PageFrame,
  PageHeader,
  usePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import type { JSX } from "react";

import { AddByHandRow } from "../by-hand/AddByHandRow";
import { ConnectRow } from "../connect/ConnectRow";
import { SignInOffRow } from "../connect/SignInOffRow";
import {
  ACCESS_PAGE,
  AI_APPS_ROUTE,
  MCP_PLUGIN,
  type AiAppsFacts,
} from "../contract";

import { AccessLink, QUIET, Row } from "./parts";
import * as words from "./words";

function ConnectSection({ facts }: { facts: AiAppsFacts }): JSX.Element {
  return (
    <FormSection label={words.CONNECT}>
      <ConnectRow facts={facts} />
      {facts.signIn === "off" ? <SignInOffRow manages={facts.manages} /> : null}
      {/* An app added where none can sign in could never be connected. */}
      {facts.signIn === "on" && facts.manages && facts.address !== null ? (
        <AddByHandRow />
      ) : null}
    </FormSection>
  );
}

/** What AI apps may do now, in one line, with what decides it. */
function SettingsSection({ facts }: { facts: AiAppsFacts }): JSX.Element {
  // At a level that lets agents in, a key's own permissions decide.
  const isUpToTheKey =
    facts.signIn === "off" && (facts.may === "read" || facts.may === "draft");
  return (
    <FormSection label={words.APP_SETTINGS}>
      <Row
        title={words.MAY_DO}
        about={
          <>
            {words.FOLLOWS} <AccessLink />.
          </>
        }
      >
        <p className="text-sm font-medium text-foreground">
          {isUpToTheKey ? words.AS_THE_KEY : words.MAY[facts.may]}
        </p>
        {isUpToTheKey ? (
          <p className={`mt-0.5 ${QUIET}`}>{words.ABOUT_THE_KEY}</p>
        ) : null}
      </Row>
    </FormSection>
  );
}

/** How many are connected, and where they are listed. */
function countOf(facts: AiAppsFacts): string {
  if (facts.signIn === "off") {
    return `${words.NONE_SIGNED_IN} ${words.KEYS_LISTED}`;
  }
  const count =
    facts.connected === null
      ? words.COUNT_UNREAD
      : words.connected(facts.connected, facts.manages);
  return `${count} ${words.LISTED}`;
}

function ConnectedSection({ facts }: { facts: AiAppsFacts }): JSX.Element {
  return (
    <FormSection label={words.CONNECTED_APPS}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-1 basis-64 text-sm text-foreground">
          {countOf(facts)}
        </p>
        <Button asChild variant="outline" size="sm">
          <a href={ACCESS_PAGE}>{words.SEE_THEM}</a>
        </Button>
      </div>
    </FormSection>
  );
}

/** Why there is nothing to draw, and asking again where that can help. */
function Unread({
  error,
  onRetry,
}: {
  error: Error;
  onRetry: () => void;
}): JSX.Element {
  if (isApiError(error) && error.status === 403) {
    return <p className="text-sm text-foreground">{words.NO_RIGHTS}</p>;
  }
  return (
    <div role="alert" className="grid justify-items-start gap-3">
      <p className="text-sm text-danger-text">
        {apiErrorMessage(error, words.UNREADABLE)}
      </p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        {words.TRY_AGAIN}
      </Button>
    </div>
  );
}

export function AiAppsPage(): JSX.Element {
  const { data, error, refetch } = usePluginRoute<AiAppsFacts>({
    plugin: MCP_PLUGIN,
    path: AI_APPS_ROUTE,
    // The level and the connections change elsewhere: asked each time it opens.
    staleTime: 0,
  });
  return (
    <PageFrame type="form">
      <PageHeader
        title={words.TITLE}
        meta={<Badge variant="outline">{words.FROM}</Badge>}
        description={words.INTRO}
      />
      {data !== undefined ? (
        <div className="grid min-w-0 gap-8">
          <ConnectSection facts={data} />
          <SettingsSection facts={data} />
          <ConnectedSection facts={data} />
        </div>
      ) : error !== null ? (
        <Unread error={error} onRetry={refetch} />
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {words.LOADING}
        </p>
      )}
    </PageFrame>
  );
}
