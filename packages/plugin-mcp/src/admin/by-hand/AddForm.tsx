/**
 * What "Add an app by hand" opens: a form for the app's name and the addresses
 * it returns to, then the client ID the site made for it.
 *
 * @module admin/by-hand/AddForm
 */
import {
  Button,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldShell,
  Input,
  Textarea,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useRef, useState, type FormEvent, type JSX } from "react";

import { OtherAddress } from "../connect/OtherAddress";
import { MCP_PLUGIN } from "../contract";
import { CopyLine } from "../status/parts";
import * as words from "../status/words";

import { refusalsOf, type Refusals } from "./refusals";

/** The app as the site added it, as far as the dialog shows it. */
interface Added {
  readonly name: string;
  readonly clientId: string;
}

/** The addresses typed, one on each line, with its number; blank lines are none. */
const addressesIn = (text: string): { uri: string; line: number }[] =>
  text
    .split("\n")
    .map((each, index) => ({ uri: each.trim(), line: index + 1 }))
    .filter(({ uri }) => uri !== "");

/** A field's refusals, one under the other, a long word in them broken. */
function Refused({ lines }: { lines: readonly string[] }): JSX.Element {
  return (
    <span className="grid gap-1 [overflow-wrap:anywhere]">
      {lines.map(line => (
        <span key={line}>{line}</span>
      ))}
    </span>
  );
}

function Form({
  endpoint,
  address,
  isSending,
  onSending,
  onAdded,
  onCancel,
}: {
  endpoint: string;
  address: string;
  isSending: boolean;
  onSending: (isSending: boolean) => void;
  onAdded: (app: Added) => void;
  onCancel: () => void;
}): JSX.Element {
  const [name, setName] = useState("");
  const [addresses, setAddresses] = useState("");
  const [refused, setRefused] = useState<Refusals>({});
  const form = useRef<HTMLFormElement>(null);

  // To the first field that was refused, which is read with why.
  useEffect(() => {
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refused]);

  const send = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (isSending) return;
    onSending(true);
    setRefused({});
    const typed = addressesIn(addresses);
    try {
      const answer = await writePluginRoute<{ item: Added }>({
        plugin: MCP_PLUGIN,
        mount: "root",
        path: `${endpoint}/apps`,
        body: { name, redirectUris: typed.map(({ uri }) => uri) },
      });
      if (answer === undefined) throw new Error("No answer.");
      onAdded(answer.item);
    } catch (error) {
      setRefused(
        refusalsOf(
          error,
          typed.map(({ line }) => line)
        )
      );
    } finally {
      onSending(false);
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
      <OtherAddress address={address} />
      {refused.form === undefined ? null : (
        <p
          role="alert"
          className="text-sm [overflow-wrap:anywhere] text-danger-text"
        >
          {refused.form}
        </p>
      )}
      <FieldShell
        label={words.NAME}
        description={words.ABOUT_NAME}
        error={refused.name && <Refused lines={refused.name} />}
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
        error={refused.redirectUris && <Refused lines={refused.redirectUris} />}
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
        <Button
          type="button"
          variant="outline"
          aria-disabled={isSending || undefined}
          onClick={onCancel}
        >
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

/** The form, then the client ID. Begun anew each time the dialog opens. */
export function AddForm({
  onAdded,
  onClose,
  ...form
}: {
  endpoint: string;
  /** The address apps connect to. */
  address: string;
  isSending: boolean;
  onSending: (isSending: boolean) => void;
  onAdded: () => void;
  onClose: () => void;
}): JSX.Element {
  const [added, setAdded] = useState<Added | null>(null);
  return added === null ? (
    <Form
      {...form}
      onAdded={app => {
        setAdded(app);
        onAdded();
      }}
      onCancel={onClose}
    />
  ) : (
    <ClientId app={added} onDone={onClose} />
  );
}
