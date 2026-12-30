/**
 * "Add an app by hand", for whoever manages AI access: an app that can't say
 * who it is by itself is given a name and the addresses it returns to, and the
 * site makes a client ID to paste into it.
 *
 * @module admin/by-hand/AddByHandRow
 */
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  FieldShell,
  Input,
  Textarea,
  usePluginClientConfig,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useRef, useState, type FormEvent, type JSX } from "react";

import { MCP_PLUGIN } from "../contract";
import { CopyLine, Row } from "../status/parts";
import * as words from "../status/words";

import { refusalsOf, type Refusals } from "./refusals";

/** The app as the site added it, as far as the dialog shows it. */
interface Added {
  readonly name: string;
  readonly clientId: string;
}

/** The addresses typed, one on each line; blank lines are none. */
const addressesIn = (text: string): string[] =>
  text
    .split("\n")
    .map(line => line.trim())
    .filter(line => line !== "");

function AddForm({
  endpoint,
  onAdded,
  onCancel,
}: {
  endpoint: string;
  onAdded: (app: Added) => void;
  onCancel: () => void;
}): JSX.Element {
  const [name, setName] = useState("");
  const [addresses, setAddresses] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [refused, setRefused] = useState<Refusals>({});
  const form = useRef<HTMLFormElement>(null);

  // To the first field that was refused, which is read with why.
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refused]);

  const send = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (isSending) return;
    setIsSending(true);
    setRefused({});
    const redirectUris = addressesIn(addresses);
    try {
      const answer = await writePluginRoute<{ item: Added }>({
        plugin: MCP_PLUGIN,
        mount: "root",
        path: `${endpoint}/apps`,
        body: { name, redirectUris },
      });
      if (answer === undefined) throw new Error(words.NOT_ADDED);
      onAdded(answer.item);
    } catch (error) {
      setRefused(refusalsOf(error, redirectUris));
      setIsSending(false);
    }
  };

  return (
    <form
      ref={form}
      noValidate
      className="grid min-w-0 gap-4"
      onSubmit={event => void send(event)}
    >
      <DialogHeader>
        <DialogTitle>{words.ADD_BY_HAND}</DialogTitle>
        <DialogDescription>{words.BY_HAND_INTRO}</DialogDescription>
      </DialogHeader>
      {refused.form === undefined ? null : (
        <p role="alert" className="text-sm text-danger-text">
          {refused.form}
        </p>
      )}
      <FieldShell
        label={words.NAME}
        description={words.ABOUT_NAME}
        error={refused.name}
        width="fill"
      >
        <Input
          autoComplete="off"
          required
          value={name}
          onChange={event => setName(event.target.value)}
        />
      </FieldShell>
      <FieldShell
        label={words.RETURN_ADDRESSES}
        description={words.ABOUT_RETURN_ADDRESSES}
        error={refused.redirectUris}
        width="fill"
      >
        <Textarea
          rows={3}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
          value={addresses}
          onChange={event => setAddresses(event.target.value)}
        />
      </FieldShell>
      <DialogFooter className="gap-2 sm:space-x-0">
        <Button type="button" variant="outline" onClick={onCancel}>
          {words.CANCEL}
        </Button>
        <Button
          type="submit"
          // Not disabled: it keeps the focus while the site answers.
          aria-disabled={isSending || undefined}
          aria-busy={isSending}
        >
          {isSending ? words.ADDING : words.ADD}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** The client ID, in the form's place. Its heading takes the focus the form had. */
function ClientId({
  app,
  onDone,
}: {
  app: Added;
  onDone: () => void;
}): JSX.Element {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="grid min-w-0 gap-4">
      <DialogHeader>
        <DialogTitle
          ref={heading}
          tabIndex={-1}
          className="leading-snug [overflow-wrap:anywhere] focus:outline-none"
        >
          {words.isAdded(app.name)}
        </DialogTitle>
        <DialogDescription>{words.PASTE_CLIENT_ID}</DialogDescription>
      </DialogHeader>
      <CopyLine label={words.CLIENT_ID} value={app.clientId} />
      <DialogFooter>
        <Button type="button" onClick={onDone}>
          {words.DONE}
        </Button>
      </DialogFooter>
    </div>
  );
}

/** What the dialog holds: the form, then the client ID. Begun anew each time it opens. */
function AddDialog({
  endpoint,
  onClose,
}: {
  endpoint: string;
  onClose: () => void;
}): JSX.Element {
  const [added, setAdded] = useState<Added | null>(null);
  return added === null ? (
    <AddForm endpoint={endpoint} onAdded={setAdded} onCancel={onClose} />
  ) : (
    <ClientId app={added} onDone={onClose} />
  );
}

export function AddByHandRow(): JSX.Element | null {
  const [isOpen, setIsOpen] = useState(false);
  const endpoint = usePluginClientConfig(MCP_PLUGIN)?.["endpoint"];
  // Until the admin knows the plugin's options, it can't say where to send one.
  if (typeof endpoint !== "string") return null;
  return (
    <Row title={words.ADD_BY_HAND} about={words.ABOUT_BY_HAND}>
      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogTrigger asChild>
          <Button type="button" variant="outline">
            {words.ADD_BY_HAND}
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <AddDialog endpoint={endpoint} onClose={() => setIsOpen(false)} />
        </DialogContent>
      </Dialog>
    </Row>
  );
}
