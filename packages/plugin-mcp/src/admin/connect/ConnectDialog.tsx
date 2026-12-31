/**
 * What "Connect an AI app" opens: the site's address to copy, and a tab for
 * each app with the steps that work on this site now. The one place of the page
 * that names apps.
 *
 * @module admin/connect/ConnectDialog
 */
import {
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@nextlyhq/plugin-sdk/admin";
import type { JSX } from "react";

import { API_KEYS_PAGE, type AiAppsFacts } from "../contract";
import { CopyLine, Notice, QUIET, Says, TextLink } from "../status/parts";
import * as words from "../status/words";

import { appTabs, type AppTab } from "./app-steps";
import { OtherAddress, otherAdminOf } from "./OtherAddress";

function Steps({
  app: { note, shown },
  adminAt,
}: {
  app: AppTab;
  adminAt: string | null;
}): JSX.Element {
  return (
    <div className="grid min-w-0 gap-3 pt-3">
      {note === undefined ? null : (
        <p className={QUIET}>
          <Says text={note} />
        </p>
      )}
      {shown.by === "nothing" ? (
        <p className="text-sm text-foreground">{shown.why}</p>
      ) : (
        <>
          {shown.by === "key" ? (
            <p className="text-sm text-foreground">
              {words.WITH_A_KEY}{" "}
              <TextLink href={`${adminAt ?? ""}${API_KEYS_PAGE}`} inNewTab>
                {words.OPEN_API_KEYS}
              </TextLink>
            </p>
          ) : null}
          <ol className="m-0 grid min-w-0 list-decimal gap-3 pl-5 text-sm leading-relaxed text-foreground">
            {shown.steps.map(({ says, copies }) => (
              <li key={says} className="min-w-0">
                <Says text={says} />
                {copies === undefined ? null : (
                  <div className="mt-2 grid min-w-0 gap-2">
                    {copies.map(each => (
                      <CopyLine key={each.label} {...each} />
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

/** The dialog's content, inside the `Dialog` its button opens. */
export function ConnectDialog({
  signIn,
  address,
  waits,
  app,
  onApp,
}: {
  signIn: AiAppsFacts["signIn"];
  address: string;
  /** What keeps an app from getting in now. */
  waits: readonly string[];
  /** The app whose tab is open; null for the first. */
  app: string | null;
  onApp: (app: string) => void;
}): JSX.Element {
  const adminAt = otherAdminOf(address);
  const apps = appTabs({ address, signIn, adminAt });
  return (
    <DialogContent
      size="lg"
      className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
    >
      <DialogHeader>
        <DialogTitle>{words.CONNECT_AN_APP}</DialogTitle>
        <DialogDescription>{words.DIALOG_INTRO}</DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 gap-4">
        {waits.map(each => (
          <Notice key={each} text={each} />
        ))}
        <OtherAddress address={address} />
        <CopyLine label={words.ADDRESS} value={address} />
        <Tabs
          value={app ?? apps[0]?.id}
          onValueChange={onApp}
          className="min-w-0"
        >
          <TabsList
            aria-label={words.APPS}
            // Every app in sight, on as many lines as that takes.
            className="flex h-auto flex-wrap justify-start"
          >
            {apps.map(({ id, name }) => (
              <TabsTrigger key={id} value={id}>
                {name}
              </TabsTrigger>
            ))}
          </TabsList>
          {apps.map(each => (
            <TabsContent key={each.id} value={each.id}>
              <Steps app={each} adminAt={adminAt} />
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </DialogContent>
  );
}
