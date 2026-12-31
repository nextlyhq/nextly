/**
 * The consent page's one request: what the site says about it, whether the
 * page may offer "Allow", and sending the person's answer.
 *
 * @module admin/consent/use-consent
 */
import {
  isApiError,
  readPluginRoute,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { useCallback, useEffect, useRef, useState } from "react";

import type {
  AskAnswer,
  ConsentAnswer,
  ReturnAnswer,
} from "../../oauth/sign-in/consent-request";
import { MCP_PLUGIN } from "../contract";

import type { Decision } from "./AskCard";
import { startingChoice, type Choice } from "./choice";
import { loadAgain } from "./leave";
import { mayOfferAllow } from "./own-headers";
import type { Granted } from "./words";

/** What the page shows. */
export type Consent =
  | { readonly state: "loading" }
  | {
      /** The app's own request was wrong. */
      readonly state: "returns";
      readonly answer: ReturnAnswer;
    }
  | {
      readonly state: "asks";
      readonly answer: AskAnswer;
      /** What the person has chosen so far. */
      readonly choice: Choice;
      readonly mayAllow: boolean;
      /** Whether the page is shown inside another one. */
      readonly isFramed: boolean;
      /** Which asking this is: each has a number of its own. */
      readonly asking: number;
      /** Why the question is asked again, where it is. */
      readonly notice: string | null;
      readonly sending: Decision | null;
    }
  | {
      /** The site took the person's answer. */
      readonly state: "done";
      readonly app: string;
      readonly granted: Granted | null;
      readonly redirectTo: string;
    }
  | { readonly state: "failed"; readonly error: unknown };

/** Refusals after which the same request is asked again, as things are now. */
const ASKED_AGAIN: readonly [
  "MCP_SIGN_IN_DETAILS_CHANGED",
  "MCP_SIGN_IN_CONTENT_NOT_OFFERED",
  "MCP_SIGN_IN_LEVEL_NOT_OFFERED",
] = [
  "MCP_SIGN_IN_DETAILS_CHANGED",
  "MCP_SIGN_IN_CONTENT_NOT_OFFERED",
  "MCP_SIGN_IN_LEVEL_NOT_OFFERED",
];

/** Those refusals: the page never tells them as the end of a request. */
export type AskedAgain = (typeof ASKED_AGAIN)[number];

const isAskedAgain = (code: string | undefined): boolean =>
  ASKED_AGAIN.some(each => each === code);

/** What this page's own address is answered with now, or null. */
async function askOwnAddress(): Promise<Response | null> {
  try {
    return await fetch(window.location.href, {
      method: "HEAD",
      cache: "no-store",
      credentials: "same-origin",
    });
  } catch {
    return null;
  }
}

export interface ConsentActions {
  readonly consent: Consent;
  readonly choose: (choice: Choice) => void;
  readonly decide: (decision: Decision) => void;
  /** Ask the site again. */
  readonly retry: () => void;
}

/** The request this page was opened with, under the endpoint's `path`. */
export function useConsent(path: string | undefined): ConsentActions {
  const [consent, setConsent] = useState<Consent>({ state: "loading" });
  const askings = useRef(0);
  // Kept while the page says that something failed, for when it asks again.
  const lastChoice = useRef<Choice | null>(null);
  const handle =
    new URLSearchParams(window.location.search).get("request") ?? "";

  const ask = useCallback(
    async (notice: string | null, signal?: AbortSignal) => {
      try {
        const [answer, own] = await Promise.all([
          readPluginRoute<ConsentAnswer>({
            plugin: MCP_PLUGIN,
            mount: "root",
            path: `${path}/oauth/request?request=${encodeURIComponent(handle)}`,
            ...(signal === undefined ? {} : { signal }),
          }),
          askOwnAddress(),
        ]);
        if (signal?.aborted) return;
        if (answer === undefined) throw new Error("No answer.");
        if (answer.status === "return") {
          setConsent({ state: "returns", answer });
          return;
        }
        askings.current += 1;
        lastChoice.current = startingChoice(answer, lastChoice.current);
        const isFramed = window.top !== window.self;
        setConsent({
          state: "asks",
          asking: askings.current,
          answer,
          choice: lastChoice.current,
          mayAllow: mayOfferAllow(own, isFramed),
          isFramed,
          notice,
          sending: null,
        });
      } catch (error) {
        if (!signal?.aborted) setConsent({ state: "failed", error });
      }
    },
    [path, handle]
  );

  useEffect(() => {
    // Until the admin knows its plugins, it can't say where this one answers.
    if (path === undefined) return;
    const leaving = new AbortController();
    void ask(null, leaving.signal);
    return () => leaving.abort();
  }, [ask, path]);

  // Come back to with the browser's back button, the page may be shown as it
  // was left: its request is answered since, so it is asked about again.
  useEffect(() => {
    const shown = ({ persisted }: PageTransitionEvent) => {
      if (persisted) loadAgain();
    };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);

  const choose = (choice: Choice) => {
    if (consent.state !== "asks") return;
    lastChoice.current = choice;
    setConsent({ ...consent, choice });
  };

  const decide = (decision: Decision) => {
    if (consent.state !== "asks") return;
    const { app, content, details, tools } = consent.answer;
    setConsent({ ...consent, sending: decision });
    writePluginRoute<{ redirectTo: string }>({
      plugin: MCP_PLUGIN,
      mount: "root",
      path: `${path}/oauth/grant`,
      body: decision.allow
        ? {
            request: handle,
            decision: "allow",
            ceiling: decision.ceiling,
            details,
          }
        : { request: handle, decision: "deny" },
    }).then(
      sent => {
        if (sent === undefined) {
          setConsent({ state: "failed", error: new Error("No answer.") });
          return;
        }
        setConsent({
          state: "done",
          app: app.name,
          granted: decision.allow
            ? {
                level: decision.ceiling.level,
                tools,
                chosen: decision.ceiling.collections.length,
                all: content.length,
              }
            : null,
          redirectTo: sent.redirectTo,
        });
      },
      (error: unknown) => {
        if (isApiError(error) && isAskedAgain(error.code)) {
          return ask(error.message);
        }
        setConsent({ state: "failed", error });
      }
    );
  };

  const retry = () => {
    setConsent({ state: "loading" });
    void ask(null);
  };

  return { consent, choose, decide, retry };
}
