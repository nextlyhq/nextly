"use client";

/**
 * A visitor's private file, as a submission's page shows it: its type, name
 * and size, marked Private, with a download for a person who may open it
 * and, for one who may also add media, a copy to the media library.
 *
 * The files a submission holds are read once for its page
 * (`GET /submissions/:id/files`) and handed down by context, so each file
 * answer finds its own without a request of its own. An answer the list does
 * not name is a media item from before visitors' files were private, and is
 * shown from the media library as before.
 *
 * The download is Nextly's checked one, which judges the person again and
 * records it. The copy is two requests as the person: that download, then a
 * media upload, which asks their own media permission.
 *
 * @module admin/components/submissions/PrivateFileCard
 */

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  toast,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@nextlyhq/ui";
import { useQuery } from "@tanstack/react-query";
import { Download, Lock, MoreHorizontal } from "lucide-react";
import {
  createContext,
  useContext,
  useState,
  type JSX,
  type ReactNode,
} from "react";

/** A private file a submission holds, as the route answers it. */
export interface SubmissionFile {
  id: string;
  field: string;
  filename: string;
  mimeType: string;
  size: number;
  /** Nextly's checked download, or `null` when the person may not open it. */
  download: string | null;
  canCopyToMedia: boolean;
}

/** The submission's files while they load, once read, or if reading failed. */
export interface SubmissionFiles {
  readonly loading: boolean;
  readonly byId: ReadonlyMap<string, SubmissionFile>;
}

const NONE: SubmissionFiles = { loading: false, byId: new Map() };

const SubmissionFilesContext = createContext<SubmissionFiles>(NONE);

const PLUGIN_API = "/admin/api/plugins/@nextlyhq/plugin-form-builder";

/** What the person is told where they may not download. */
const ASK_FOR_DOWNLOAD = "Ask an admin for permission to download files";

/** Reads the submission's private files once, for every file answer on it. */
export function SubmissionFilesProvider({
  submissionId,
  children,
}: {
  submissionId: string;
  children: ReactNode;
}): JSX.Element {
  const query = useQuery({
    queryKey: ["form-builder", "submission-files", submissionId],
    queryFn: async (): Promise<SubmissionFile[]> => {
      const response = await fetch(
        `${PLUGIN_API}/submissions/${encodeURIComponent(submissionId)}/files`,
        { credentials: "include" }
      );
      if (!response.ok) return [];
      const body = (await response.json()) as { items?: SubmissionFile[] };
      return body.items ?? [];
    },
    staleTime: 60_000,
  });
  const files: SubmissionFiles = {
    loading: query.isLoading,
    byId: new Map((query.data ?? []).map(file => [file.id, file])),
  };
  return (
    <SubmissionFilesContext.Provider value={files}>
      {children}
    </SubmissionFilesContext.Provider>
  );
}

/** The submission's private files, from the nearest provider. */
export function useSubmissionFiles(): SubmissionFiles {
  return useContext(SubmissionFilesContext);
}

/** A file's size in the units a person reads. */
export function fileSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A file's type as its card's badge: its extension, at most four letters. */
export function extensionOf(name: string): string {
  const extension = name.includes(".") ? name.split(".").pop() : undefined;
  return extension ? extension.slice(0, 4).toUpperCase() : "FILE";
}

const iconButton =
  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** The download, or why there is none. */
function DownloadButton({ file }: { file: SubmissionFile }): JSX.Element {
  if (file.download !== null) {
    return (
      <a
        href={file.download}
        download={file.filename}
        aria-label={`Download ${file.filename}`}
        className={iconButton}
      >
        <Download className="h-4 w-4" aria-hidden="true" />
      </a>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          tabIndex={0}
          aria-label={ASK_FOR_DOWNLOAD}
          className={`${iconButton} cursor-not-allowed opacity-50`}
        >
          <Download className="h-4 w-4" aria-hidden="true" />
        </span>
      </TooltipTrigger>
      <TooltipContent>{ASK_FOR_DOWNLOAD}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Copy the file into the media library as the person: Nextly's download of
 * it, then a media upload of those bytes. Answers what went wrong, or
 * `undefined`.
 */
async function copyToMedia(file: SubmissionFile): Promise<string | undefined> {
  if (file.download === null) return ASK_FOR_DOWNLOAD;
  const opened = await fetch(file.download, { credentials: "include" });
  if (!opened.ok) return "The file could not be read.";
  const body = new FormData();
  body.append(
    "file",
    new File([await opened.blob()], file.filename, { type: file.mimeType })
  );
  const added = await fetch("/admin/api/media", {
    method: "POST",
    body,
    credentials: "include",
  });
  if (added.ok) return undefined;
  const refused = (await added.json().catch(() => null)) as {
    error?: { message?: string };
  } | null;
  return refused?.error?.message ?? "The media library refused the file.";
}

/** The ⋯ menu, and the confirmation its one choice asks. */
function CopyToMediaMenu({ file }: { file: SubmissionFile }): JSX.Element {
  const [confirming, setConfirming] = useState(false);
  const [copying, setCopying] = useState(false);
  const confirm = async () => {
    setCopying(true);
    const failure = await copyToMedia(file).catch(
      () => "The file could not be copied."
    );
    setCopying(false);
    setConfirming(false);
    if (failure === undefined) {
      toast.success(`${file.filename} was added to the media library.`);
    } else {
      toast.error(failure);
    }
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`More for ${file.filename}`}
            className={iconButton}
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setConfirming(true)}>
            Add to media library…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Add a copy to the media library?
            </AlertDialogTitle>
            <AlertDialogDescription>
              A copy of {file.filename} is added to the media library, where
              everyone who can see media can open it, and where it can be
              reached at a public address. The original stays private with this
              submission.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={copying}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={copying}
              onClick={event => {
                event.preventDefault();
                void confirm();
              }}
            >
              {copying ? "Adding…" : "Add a copy"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** A visitor's private file, as the card shows it. */
export function PrivateFileCard({
  file,
}: {
  file: SubmissionFile;
}): JSX.Element {
  const type = extensionOf(file.filename);
  return (
    <TooltipProvider>
      <div className="flex max-w-md items-center gap-3 rounded-md border border-border bg-card px-3 py-2">
        <span
          aria-hidden="true"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded bg-muted text-[10px] font-semibold text-muted-foreground"
        >
          {type}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground">
            {file.filename}
          </span>
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            {[type, fileSize(file.size)].filter(Boolean).join(" · ")}
            <span aria-hidden="true">·</span>
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  tabIndex={0}
                  className="inline-flex items-center gap-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  Private
                </span>
              </TooltipTrigger>
              <TooltipContent className="max-w-64">
                Kept with this submission, not in the media library. Only people
                who may read submissions can download it, and each download is
                recorded.
              </TooltipContent>
            </Tooltip>
          </span>
        </span>
        <DownloadButton file={file} />
        {file.canCopyToMedia ? <CopyToMediaMenu file={file} /> : null}
      </div>
    </TooltipProvider>
  );
}

/** A card's place while the submission's files load. */
export function LoadingFileCard(): JSX.Element {
  return (
    <div className="flex max-w-md items-center gap-3 rounded-md border border-border bg-card px-3 py-2">
      <span className="h-9 w-9 shrink-0 rounded bg-muted" aria-hidden="true" />
      <span className="text-sm text-muted-foreground">Loading file…</span>
    </div>
  );
}
