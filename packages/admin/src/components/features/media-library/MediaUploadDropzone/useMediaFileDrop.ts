"use client";

/**
 * useMediaFileDrop
 *
 * Makes an element take files dropped from outside the page, and gives it a
 * file chooser to open, with the checks the admin can make before an upload:
 * the types and the per-file size the server accepts. What passes, and what
 * is refused with its reason, goes to `onFiles` as one batch, for the upload
 * queue. The library's whole page and the media picker's drop area are both
 * built on it, so they refuse the same files for the same reasons.
 *
 * Only files count. React Dropzone shows a drag as active only when it
 * carries files (a "Files" entry in `dataTransfer.types`, or an item of kind
 * "file"), and a drag that started on this page, such as an image dragged off
 * a tile, is ignored outright, because some browsers offer a dragged image as
 * a file too.
 */

import * as React from "react";
import {
  useDropzone,
  type DropzoneState,
  type FileError,
} from "react-dropzone";

import { useBranding } from "@admin/context/providers/BrandingProvider";

import type { DroppedFiles } from "../UploadTray/useUploadQueue";

import {
  DEFAULT_ACCEPTED_FILE_TYPES,
  describeFileError,
  getAcceptDescription,
  parseAcceptString,
} from "./upload-limits";

/**
 * Splits what React Dropzone hands back into the files to send and the files
 * refused, each refusal with a reason a person can read. Every file a person
 * drops is taken: there is no cap on how many.
 *
 * A refusal's file is a plain `File`: React Dropzone hands back its own
 * `FileWithPath`, whose `path` this never reads, and a plain `File` is no
 * longer assignable to that type, so naming it here would refuse the files
 * the upload queue itself holds.
 */
export function sortDroppedFiles(
  acceptedFiles: File[],
  fileRejections: readonly { file: File; errors: readonly FileError[] }[],
  maxSize: number | undefined
): DroppedFiles {
  return {
    accepted: acceptedFiles,
    refused: fileRejections.map(({ file, errors }) => ({
      file,
      reason: errors.map(e => describeFileError(e, maxSize)).join(", "),
    })),
  };
}

/**
 * True from the moment a drag starts on this page until it ends, so a drop
 * target can tell a drag from inside the page from files from outside: only
 * the first fires `dragstart` in this document.
 */
function useDragFromThisPage(): boolean {
  const [dragging, setDragging] = React.useState(false);
  React.useEffect(() => {
    const start = () => setDragging(true);
    const end = () => setDragging(false);
    // `drop` as well as `dragend`: a drag whose source left the page while
    // it moved never brings its `dragend` back to the document, and the
    // flag would then refuse every later drop of real files.
    document.addEventListener("dragstart", start);
    document.addEventListener("dragend", end);
    document.addEventListener("drop", end);
    return () => {
      document.removeEventListener("dragstart", start);
      document.removeEventListener("dragend", end);
      document.removeEventListener("drop", end);
    };
  }, []);
  return dragging;
}

export interface MediaFileDrop
  extends Pick<
    DropzoneState,
    | "getRootProps"
    | "getInputProps"
    | "isDragActive"
    | "isDragReject"
    | "open"
    | "rootRef"
  > {
  /** The types and size the drop takes, to state before an upload. */
  description: string;
  /** The per-file size the drop refuses above, in bytes; none while the server's isn't known. */
  maxSize: number | undefined;
}

export function useMediaFileDrop({
  accept,
  maxFileSize,
  disabled = false,
  onFiles,
}: {
  /** A MIME filter such as "image/*"; the server's own list when absent. */
  accept?: string;
  /** A field's own limit, in bytes; the server's when absent or larger. */
  maxFileSize?: number;
  /** For a person who may not upload: no drop target and no chooser. */
  disabled?: boolean;
  onFiles: (files: DroppedFiles) => void;
}): MediaFileDrop {
  const acceptedFileTypes = React.useMemo(
    () => parseAcceptString(accept) || DEFAULT_ACCEPTED_FILE_TYPES,
    [accept]
  );
  // The server's limit, as it works it out (its `limits.fileSize`, lowered to
  // what the host lets a request carry), and a field's own where smaller:
  // never a number of the admin's own, which a host's lower limit would
  // contradict after the file had been sent.
  const serverLimit = useBranding().uploads?.maxFileSize;
  const maxSize = smallestLimit(maxFileSize, serverLimit);
  const description = React.useMemo(
    () => getAcceptDescription(accept, maxSize),
    [accept, maxSize]
  );
  const dragFromThisPage = useDragFromThisPage();

  // `noClick` and `noKeyboard`: the element is a region of the page, not a
  // button, and the chooser opens only through `open`, from a real button.
  //
  // `noPaste`: React Dropzone otherwise uploads files pasted anywhere inside
  // its root. The library's root is the whole page, which holds the search
  // box and the details fields, so a copied image or file pasted into one of
  // them would become an upload in place of the paste the person meant.
  //
  // `noDrag` turns the root's drag handling off for a drag from this page, so
  // nothing reaches `onFiles`; the browser's own drop, which could open a
  // tile's image or link in place of the admin, is still cancelled by React
  // Dropzone's document listener (`preventDropOnDocument`, on by default),
  // which cancels a drop inside a root that took no drag.
  //
  // No `maxFiles`: past the limit it refuses files, and a drop of any size is
  // taken.
  const {
    getRootProps,
    getInputProps,
    isDragActive,
    isDragReject,
    open,
    rootRef,
  } = useDropzone({
    accept: acceptedFileTypes,
    maxSize,
    multiple: true,
    disabled,
    noDrag: dragFromThisPage,
    noClick: true,
    noKeyboard: true,
    noPaste: true,
    onDrop: (acceptedFiles, fileRejections) => {
      onFiles(sortDroppedFiles(acceptedFiles, fileRejections, maxSize));
    },
  });

  return {
    getRootProps,
    getInputProps,
    isDragActive,
    isDragReject,
    open,
    rootRef,
    description,
    maxSize,
  };
}

/**
 * The smaller of a field's own limit, where it sets one (0 sets none), and the
 * server's, where known. The server's is kept even at 0: a host's body limit
 * that leaves no room beside the form's other parts takes no file at all.
 */
function smallestLimit(
  field: number | undefined,
  server: number | undefined
): number | undefined {
  const known = [field && field > 0 ? field : undefined, server].filter(
    (limit): limit is number => limit !== undefined
  );
  return known.length === 0 ? undefined : Math.min(...known);
}
