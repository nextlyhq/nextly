/**
 * A command set as code in a sentence, with a button that copies it.
 *
 * The button is named for its command, since a notice can hold several, and
 * keeps that name once pressed: the tick shows that it was copied, and a line
 * read only by assistive technology says so. A copy the browser refuses (no
 * permission, or a page not served securely) is said to everyone, with what to
 * do instead: the command stays on screen to select.
 *
 * @module components/features/entries/CopyableCommand
 */
import { Button } from "@nextlyhq/ui";
import { useCallback, useState, type JSX } from "react";

import { Check, Copy } from "@admin/components/icons";
import { useCopyToClipboard } from "@admin/hooks/useCopyToClipboard";

export function CopyableCommand({ command }: { command: string }): JSX.Element {
  const [refused, setRefused] = useState(false);
  const { copied, copy } = useCopyToClipboard(
    command,
    useCallback(() => setRefused(true), [])
  );
  return (
    <>
      <span className="inline-flex max-w-full items-center gap-1 align-middle">
        <code className="min-w-0 rounded-sm border border-border bg-background px-1 py-0.5 font-mono text-xs text-foreground [overflow-wrap:anywhere]">
          {command}
        </code>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-6 shrink-0"
          aria-label={`Copy the command ${command}`}
          onClick={() => {
            setRefused(false);
            copy();
          }}
        >
          {copied ? (
            <Check className="size-3.5 text-success" aria-hidden />
          ) : (
            <Copy className="size-3.5" aria-hidden />
          )}
        </Button>
      </span>
      {copied && <span className="sr-only"> Copied.</span>}
      {refused && !copied && (
        <span className="text-destructive">
          {" "}
          Couldn&apos;t copy it. Select the command and copy it by hand.
        </span>
      )}
    </>
  );
}
