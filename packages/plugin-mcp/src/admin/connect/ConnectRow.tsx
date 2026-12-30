/**
 * "Connect an AI app": the button everyone who may open the page has, what it
 * waits for, and its dialog. On a site no app can reach, what is missing stands
 * in the button's place.
 *
 * @module admin/connect/ConnectRow
 */
import { Button, Dialog, DialogTrigger } from "@nextlyhq/plugin-sdk/admin";
import { useId, type JSX } from "react";

import type { AiAppsFacts } from "../contract";
import { Notice, QUIET, Row } from "../status/parts";
import * as words from "../status/words";

import { ConnectDialog } from "./ConnectDialog";

/** What keeps an app this person connects now from getting in, if anything. */
function waitsFor(facts: AiAppsFacts): string | undefined {
  if (facts.signIn === "on" && facts.mayConnect === false) {
    return words.ROLE_MAY_NOT;
  }
  return words.WAITS[facts.may];
}

function Plug(): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
    </svg>
  );
}

export function ConnectRow({ facts }: { facts: AiAppsFacts }): JSX.Element {
  const waitsId = useId();
  const waits = waitsFor(facts);
  const { address } = facts;
  return (
    <Row title={words.CONNECT_AN_APP} about={words.ABOUT_CONNECTING}>
      {address === null ? (
        <Notice>{words.NO_ADDRESS}</Notice>
      ) : (
        <div className="grid justify-items-start gap-2">
          <Dialog>
            <DialogTrigger asChild>
              <Button
                type="button"
                variant="outline"
                aria-describedby={waits === undefined ? undefined : waitsId}
              >
                <Plug />
                {words.CONNECT_AN_APP}
              </Button>
            </DialogTrigger>
            <ConnectDialog
              signIn={facts.signIn}
              address={address}
              waits={waits}
            />
          </Dialog>
          {waits === undefined ? null : (
            <p id={waitsId} className={QUIET}>
              {waits}
            </p>
          )}
        </div>
      )}
    </Row>
  );
}
