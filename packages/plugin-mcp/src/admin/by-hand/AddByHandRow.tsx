/**
 * "Add an app by hand", for whoever manages AI access: an app that can't say
 * who it is by itself is given a name and the addresses it returns to, and the
 * site makes a client ID to paste into it. Under the button stand the apps
 * added so, each with a way to remove it.
 *
 * @module admin/by-hand/AddByHandRow
 */
import {
  apiErrorMessage,
  Button,
  Dialog,
  DialogContent,
  DialogTrigger,
  isApiError,
  usePluginClientConfig,
  usePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { useRef, useState, type JSX } from "react";

import { MCP_PLUGIN } from "../contract";
import { Row } from "../status/parts";
import { Unread, useRetry } from "../status/Unread";
import * as words from "../status/words";

import { AddedApps, MOST_LISTED, type AddedAppsPage } from "./AddedApps";
import { AddForm } from "./AddForm";

/** Why the list couldn't be read, in words. */
const whyUnread = (error: Error): string =>
  isApiError(error)
    ? apiErrorMessage(error, words.LIST_UNREAD)
    : `${words.LIST_UNREAD} ${words.UNANSWERED}`;

function ByHand({
  endpoint,
  address,
}: {
  endpoint: string;
  address: string;
}): JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const added = usePluginRoute<AddedAppsPage>({
    plugin: MCP_PLUGIN,
    mount: "root",
    path: `${endpoint}/apps?limit=${String(MOST_LISTED)}`,
    // Somebody else may add and remove apps too.
    staleTime: 0,
  });
  const retry = useRetry(added.data, added.refetch, button);
  return (
    <Row title={words.ADD_BY_HAND} about={words.ABOUT_BY_HAND}>
      <Dialog
        open={isOpen}
        // Open until the site has answered: closed before, nobody would learn
        // the client ID, or that the app may be there.
        onOpenChange={open => {
          if (!isSending) setIsOpen(open);
        }}
      >
        <DialogTrigger asChild>
          <Button ref={button} type="button" variant="outline">
            {words.ADD_BY_HAND}
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <AddForm
            endpoint={endpoint}
            address={address}
            isSending={isSending}
            onSending={setIsSending}
            onAdded={added.refetch}
            onClose={() => {
              if (!isSending) setIsOpen(false);
            }}
          />
        </DialogContent>
      </Dialog>
      {added.data !== undefined ? (
        <AddedApps
          endpoint={endpoint}
          page={added.data}
          onRemoved={added.refetch}
          focusAfterRemoval={() => button.current?.focus()}
        />
      ) : (
        <Unread
          className="mt-4"
          error={added.error}
          why={whyUnread}
          onRetry={retry}
        />
      )}
    </Row>
  );
}

export function AddByHandRow({
  address,
}: {
  /** The address apps connect to. */
  address: string;
}): JSX.Element | null {
  const endpoint = usePluginClientConfig(MCP_PLUGIN)?.["endpoint"];
  // Until the admin knows the plugin's options, it can't say where to send one.
  if (typeof endpoint !== "string") return null;
  return <ByHand endpoint={endpoint} address={address} />;
}
