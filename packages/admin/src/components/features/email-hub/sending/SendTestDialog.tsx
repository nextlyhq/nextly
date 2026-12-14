"use client";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nextlyhq/ui";
import type { JSX } from "react";

import { useSendingSettings } from "@admin/hooks/queries/useEmailProviders";

import { LazySendTestPanel } from "./LazySendTestPanel";
import type { TestableProvider } from "./SendTestPanel";

/**
 * What a test of the provider is: a real email through it, unless the site's
 * environment writes every email to the log, which the panel then says why.
 * Read once the dialog is open, as its content is drawn only then.
 */
function TestPromise({ providerName }: { providerName: string }): JSX.Element {
  if (useSendingSettings().data?.rule?.route === "log") {
    return (
      <>
        A test of <strong>{providerName}</strong>, written to the log instead of
        sent.
      </>
    );
  }
  return (
    <>
      A real email through <strong>{providerName}</strong>.
    </>
  );
}

/**
 * "Send a test" for an existing provider, from its row or its page: the same
 * panel the setup ends with, so a test reads the same wherever it is sent.
 */
export function SendTestDialog({
  open,
  onOpenChange,
  provider,
  providerName,
  providerLabel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  provider: TestableProvider | null;
  /** The provider's own name, such as "Office SMTP". */
  providerName: string;
  /** The provider type's label, such as "SMTP". */
  providerLabel: string;
}): JSX.Element | null {
  if (!provider) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Send a test</DialogTitle>
          <DialogDescription>
            <TestPromise providerName={providerName} />
          </DialogDescription>
        </DialogHeader>
        {/* Keyed by provider, so a test's result never carries over to the
            next provider the dialog opens for. */}
        <LazySendTestPanel
          key={provider.id}
          provider={provider}
          providerLabel={providerLabel}
        />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
