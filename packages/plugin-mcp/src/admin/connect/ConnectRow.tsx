/**
 * "Connect an AI app": the button everyone who may open the page has, what it
 * waits for, and its dialog. On a site no app can reach, what is missing stands
 * in the button's place.
 *
 * @module admin/connect/ConnectRow
 */
import { Button, Dialog, DialogTrigger } from "@nextlyhq/plugin-sdk/admin";
import { useId, useState, type JSX } from "react";

import type { AiAppsFacts } from "../contract";
import { Notice, QUIET, Row } from "../status/parts";
import * as words from "../status/words";

import { ConnectDialog } from "./ConnectDialog";

/** Everything that keeps an app this person connects now from getting in. */
function waitsFor(facts: AiAppsFacts): string[] {
  const site = words.WAITS[facts.may];
  const role = facts.signIn === "on" && facts.mayConnect === false;
  return [
    ...(site === undefined ? [] : [site]),
    ...(role ? [words.ROLE_MAY_NOT] : []),
  ];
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
  // Kept while the dialog is closed: adding an app by hand is a step of some.
  const [app, setApp] = useState<string | null>(null);
  const { address } = facts;
  return (
    <Row title={words.CONNECT_AN_APP} about={words.ABOUT_CONNECTING}>
      {address === null ? (
        <Notice text={words.NO_ADDRESS} />
      ) : (
        <div className="grid justify-items-start gap-2">
          <Dialog>
            <DialogTrigger asChild>
              <Button
                type="button"
                variant="outline"
                aria-describedby={waits.length === 0 ? undefined : waitsId}
              >
                <Plug />
                {words.CONNECT_AN_APP}
              </Button>
            </DialogTrigger>
            <ConnectDialog
              signIn={facts.signIn}
              address={address}
              waits={waits}
              app={app}
              onApp={setApp}
            />
          </Dialog>
          {waits.length === 0 ? null : (
            <div id={waitsId} className={`grid gap-1 ${QUIET}`}>
              {waits.map(each => (
                <p key={each}>{each}</p>
              ))}
            </div>
          )}
        </div>
      )}
    </Row>
  );
}
