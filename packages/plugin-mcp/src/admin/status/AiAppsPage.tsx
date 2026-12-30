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
import { useRef, type JSX } from "react";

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
import { Unread, useRetry } from "./Unread";
import * as words from "./words";

function ConnectSection({ facts }: { facts: AiAppsFacts }): JSX.Element {
  return (
    <FormSection label={words.CONNECT}>
      <ConnectRow facts={facts} />
      {facts.signIn === "off" ? <SignInOffRow manages={facts.manages} /> : null}
      {/* An app added where none can sign in could never be connected. */}
      {facts.signIn === "on" && facts.manages && facts.address !== null ? (
        <AddByHandRow address={facts.address} />
      ) : null}
    </FormSection>
  );
}

/** What AI apps may do now, and what to know of an app that brings a key. */
function mayDoNow(facts: AiAppsFacts): { what: string; note: string | null } {
  const what = words.mayDo(facts);
  if (facts.may === "unread") return { what, note: null };
  if (facts.may !== "draft") return { what, note: words.OTHER_KEYS };
  // Where no app signs in, only its key says what it may do at this level.
  return facts.signIn === "off"
    ? { what: words.AS_THE_KEY, note: words.ABOUT_THE_KEY }
    : { what, note: null };
}

function SettingsSection({ facts }: { facts: AiAppsFacts }): JSX.Element {
  const { what, note } = mayDoNow(facts);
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
        <p className="text-sm font-medium text-foreground">{what}</p>
        {note === null ? null : <p className={`mt-0.5 ${QUIET}`}>{note}</p>}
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

/** Why the page couldn't be read, in words. */
const whyUnread = (error: Error): string =>
  isApiError(error)
    ? apiErrorMessage(error, words.UNREADABLE)
    : words.UNANSWERED;

export function AiAppsPage(): JSX.Element {
  const { data, error, refetch } = usePluginRoute<AiAppsFacts>({
    plugin: MCP_PLUGIN,
    path: AI_APPS_ROUTE,
    // The level and the connections change elsewhere: asked each time it opens.
    staleTime: 0,
  });
  const content = useRef<HTMLDivElement>(null);
  const retry = useRetry(data, refetch, content);
  return (
    <PageFrame type="form">
      <PageHeader
        title={words.TITLE}
        meta={<Badge variant="outline">{words.FROM}</Badge>}
        description={words.INTRO}
      />
      {data !== undefined ? (
        <div
          ref={content}
          tabIndex={-1}
          className="grid min-w-0 gap-8 outline-none"
        >
          <ConnectSection facts={data} />
          <SettingsSection facts={data} />
          <ConnectedSection facts={data} />
        </div>
      ) : isApiError(error) && error.status === 403 ? (
        <p className="text-sm text-foreground">{words.NO_RIGHTS}</p>
      ) : (
        <Unread error={error} why={whyUnread} onRetry={retry} />
      )}
    </PageFrame>
  );
}
