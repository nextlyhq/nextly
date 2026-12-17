"use client";

import { Alert, AlertDescription, Button } from "@nextlyhq/ui";
import type { JSX } from "react";
import { useCallback, useState } from "react";

import { Check, Copy, Info } from "@admin/components/icons";
import { toast } from "@admin/components/ui";
import { UI } from "@admin/constants/ui";

export interface InviteLinkPanelProps {
  /** The person the link was created for — for a friendly heading. */
  userName: string;
  /**
   * The set-password link as the server returned it: a full link, or the
   * path alone when the site has no address set.
   */
  link: string;
  /** When the link stops working (ISO string from the API). */
  expiresAt: string;
  /** Create another user — resets the form. */
  onCreateAnother: () => void;
  /** Finish — go back to the users list. */
  onDone: () => void;
}

/**
 * The link to show and copy. A path-only link, which a site with no address
 * set returns, is completed with the admin's own origin: the address the admin
 * is open on, never one a request's `Host` could name. A full link is kept.
 */
function completeInviteLink(link: string): string {
  if (!isPathOnly(link) || typeof window === "undefined") return link;
  return `${window.location.origin}${link}`;
}

/** Whether `link` is a path on this site rather than a full link. */
function isPathOnly(link: string): boolean {
  return link.startsWith("/") && !link.startsWith("//");
}

/**
 * Success panel shown after a user is created in invite mode. The link is the
 * artifact: it is not emailed automatically, so the admin copies it here and
 * delivers it however they choose. Modelled on the API-key reveal — copy now,
 * because the link is what gives the new person access.
 */
export function InviteLinkPanel({
  userName,
  link,
  expiresAt,
  onCreateAnother,
  onDone,
}: InviteLinkPanelProps): JSX.Element {
  const [copied, setCopied] = useState(false);
  // The server sends a path alone when the site has no address set; the
  // panel shows and copies it completed, and says which setting fixes it.
  const addressMissing = isPathOnly(link);
  const fullLink = completeInviteLink(link);

  const handleCopy = useCallback(() => {
    // Clipboard access can be unavailable (insecure context) or rejected
    // (permission). The link stays visible in the field either way, so on
    // failure we just point the admin at it rather than silently doing nothing.
    const notifyManualCopy = () =>
      toast.error("Couldn't copy automatically", {
        description: "Select and copy the link from the field above.",
      });

    if (!navigator.clipboard?.writeText) {
      notifyManualCopy();
      return;
    }

    navigator.clipboard.writeText(fullLink).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), UI.COPY_FEEDBACK_TIMEOUT_MS);
    }, notifyManualCopy);
  }, [fullLink]);

  // Format the expiry as a plain date; fall back to the raw value if the
  // string is not a parseable date.
  const parsed = new Date(expiresAt);
  const expiryLabel = Number.isNaN(parsed.getTime())
    ? expiresAt
    : parsed.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });

  return (
    <div className="bg-card border border-border rounded-lg p-6 shadow-none">
      <div className="mb-6">
        <h2 className="text-xl font-semibold text-foreground">
          {userName} was created
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          Share this set-password link so they can choose their own password and
          sign in.
        </p>
      </div>

      <Alert variant="info" role="status" className="mb-4">
        <Info className="h-4 w-4" />
        <AlertDescription>
          This link is not emailed automatically — copy it now and send it to
          the person. It expires on {expiryLabel}.
          {addressMissing ? (
            <span className="mt-1 block">
              Set NEXT_PUBLIC_APP_URL so invite links and emails carry your
              site&apos;s address.
            </span>
          ) : null}
        </AlertDescription>
      </Alert>

      <div className="space-y-2">
        <p className="text-sm font-medium">Set-password link</p>
        <div className="flex items-center gap-2">
          <code className="flex-1 overflow-x-auto rounded-sm border border-border bg-primary/5 px-3 py-2 font-mono text-sm break-all">
            {fullLink}
          </code>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            onClick={handleCopy}
            aria-label={copied ? "Copied" : "Copy link"}
            className="shrink-0"
          >
            {copied ? (
              // Copy confirmation uses the per-mode success ink rather than a
              // fixed step of the green ramp: `success-600` is a constant
              // darkening that reads at 4.38:1 on the dark surface, under the
              // 4.5:1 text minimum. `--color-success` flips with the mode and
              // clears AA on both (5.30:1 light, 5.29:1 dark).
              <Check className="h-4 w-4 text-success" />
            ) : (
              <Copy className="h-4 w-4" />
            )}
          </Button>
        </div>
      </div>

      <div className="mt-8 flex items-center gap-3">
        <Button type="button" onClick={onDone}>
          Back to Users
        </Button>
        <Button type="button" variant="outline" onClick={onCreateAnother}>
          Create Another User
        </Button>
      </div>
    </div>
  );
}
