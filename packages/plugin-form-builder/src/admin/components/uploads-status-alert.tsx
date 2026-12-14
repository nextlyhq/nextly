"use client";

/**
 * Says, in plain words, when this site cannot keep visitors' files, so file
 * uploads on forms are refused: the files would be kept on a serverless
 * host's own disk, which does not keep them, or by a storage that cannot
 * keep them private, or storing one failed lately. Nothing is drawn while
 * the site can keep them, while the status loads, or if it cannot be read.
 *
 * @module admin/components/uploads-status-alert
 */

import { Alert, AlertDescription, AlertTitle } from "@nextlyhq/ui";
import { TriangleAlert } from "lucide-react";
import { type JSX, useEffect, useState } from "react";

/** Whether visitors' files can be kept, as the route answers it. */
interface UploadsStatus {
  ok: boolean;
  problem?: "ephemeral-disk" | "not-private" | "store-failed";
  host?: string;
  failedAt?: string;
  docs: string;
}

/**
 * Whether this site can keep visitors' files now; `undefined` until known or
 * when it cannot be read. Read once per mount with a plain request, so the
 * alert needs nothing of the page around it.
 */
function useUploadsStatus(): UploadsStatus | undefined {
  const [status, setStatus] = useState<UploadsStatus | undefined>();
  useEffect(() => {
    let cancelled = false;
    void fetch(
      "/admin/api/plugins/@nextlyhq/plugin-form-builder/uploads-status",
      { credentials: "include" }
    )
      .then(response =>
        response.ok ? (response.json() as Promise<UploadsStatus>) : undefined
      )
      .then(body => {
        if (!cancelled) setStatus(body);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return status;
}

/** What is wrong, in a person's words. */
function whatIsWrong(status: UploadsStatus): string {
  switch (status.problem) {
    case "ephemeral-disk":
      return `Visitors' files would be kept on this server's own disk, and ${status.host ?? "this host"} does not keep that disk.`;
    case "not-private":
      return "The storage set up for visitors' files cannot keep them private.";
    default:
      return "Storing a visitor's file failed recently.";
  }
}

/**
 * The private storage that fits where the site runs: on Vercel, whose Blob
 * stores can be private, a private Blob store; elsewhere a bucket.
 */
function storageExample(status: UploadsStatus): string {
  return status.host === "Vercel"
    ? "a private Vercel Blob store"
    : "an S3 or R2 bucket with no public address";
}

/** The alert, or nothing while visitors' files can be kept. */
export function UploadsStatusAlert(): JSX.Element | null {
  const status = useUploadsStatus();
  if (!status || status.ok) return null;
  return (
    <Alert variant="destructive">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      {/* Title over text, beside the icon, as the alert lays them out. */}
      <div>
        <AlertTitle>File uploads are turned off on your forms</AlertTitle>
        <AlertDescription>
          {whatIsWrong(status)} Until a private storage, such as{" "}
          {storageExample(status)}, takes the form-files collection, visitors
          cannot send files, and a form with a file field cannot be submitted
          with one. Your site&apos;s developer can set this up in a few lines.{" "}
          <a
            href={status.docs}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-4"
          >
            How to set it up
          </a>
        </AlertDescription>
      </div>
    </Alert>
  );
}
