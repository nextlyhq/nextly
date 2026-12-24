/**
 * The media routes (`/media/*`), declared as rows of the REST operations table: every route the
 * media handlers answer, each once, on the mounts that serve it. The gated mount (the admin's API)
 * serves every route behind its permission; the public mount serves the reads alone, to visitors
 * the Public role lets read media. The media handlers match a request against these rows through
 * the shared matcher (`match.ts`), and read each route's permission and mounts from here.
 *
 * @module api/rest-operations/table-media
 * @experimental
 */
import type { DeclaredOperation, RestAuth } from "./operation";

/** One media route: a declared operation, named by the route the media handlers answer it as. */
export interface MediaOperation extends DeclaredOperation {
  /** The route the media handlers answer it as (`ParsedMediaRoute["type"]`). */
  readonly route: string;
  /**
   * Whether the word after `media` belongs to this route's group alone: a path that starts with
   * it is answered by the group's routes and by no other, at this route's own length or at any.
   * So `GET /media/deletions/raw` is not read as the bytes of a media item named `deletions`.
   */
  readonly ownsWord?: "at-its-length" | "at-any-length";
}

/** A permission on `media`, as the gated mount asks it. */
function media(action: "create" | "read" | "update" | "delete"): RestAuth {
  return { kind: "permission", action, target: "media" };
}

/** Reading media, where a visitor is judged by the Public role. */
const READ_OR_VISITOR: RestAuth = {
  kind: "permission",
  action: "read",
  target: "media",
  visitor: true,
};

/** Served on both mounts: the gated one, and the public one's reads. */
const BOTH = ["gated", "public"] as const;

/** Served on the gated mount alone. */
const GATED = ["gated"] as const;

export const MEDIA_OPERATIONS = [
  {
    id: "listMedia",
    route: "list-media",
    verb: "GET",
    path: ["media"],
    summary: "List the media library, a page at a time.",
    auth: READ_OR_VISITOR,
    envelope: "list",
    stability: "stable",
    mounts: BOTH,
  },
  {
    id: "uploadMedia",
    route: "upload-media",
    verb: "POST",
    path: ["media"],
    summary: "Upload a file to the media library, as a multipart form.",
    auth: media("create"),
    envelope: "mutation",
    stability: "stable",
    mounts: GATED,
  },
  {
    id: "serveStoredFile",
    route: "serve-stored-file",
    verb: "GET",
    path: ["media", "file", ":address"],
    summary:
      "Serve a stored file by its address, to a caller who may read the collections it belongs to.",
    auth: { kind: "checked-when-called" },
    envelope: "bytes",
    stability: "experimental",
    mounts: GATED,
    trailing: true,
    ownsWord: "at-any-length",
    internal: true,
  },
  {
    id: "countMedia",
    route: "media-counts",
    verb: "GET",
    path: ["media", "counts"],
    summary: "Count the media library's items, by kind.",
    auth: media("read"),
    envelope: "data",
    stability: "experimental",
    mounts: BOTH,
    ownsWord: "at-its-length",
  },
  {
    id: "deleteMediaLater",
    route: "delete-media-later",
    verb: "POST",
    path: ["media", "deletions"],
    summary: "Delete media items after a moment, while it can still be undone.",
    auth: media("delete"),
    envelope: "action",
    stability: "experimental",
    mounts: GATED,
    ownsWord: "at-any-length",
  },
  {
    id: "undoMediaDeletion",
    route: "undo-delete-media",
    verb: "POST",
    path: ["media", "deletions", "undo"],
    summary: "Undo a deletion of media items before it happens.",
    auth: media("delete"),
    envelope: "action",
    stability: "experimental",
    mounts: GATED,
    ownsWord: "at-any-length",
  },
  {
    id: "bulkDeleteMedia",
    route: "bulk-delete-media",
    verb: "DELETE",
    path: ["media", "bulk"],
    summary: "Delete several media items at once.",
    auth: media("delete"),
    envelope: "bulk",
    stability: "stable",
    mounts: GATED,
    ownsWord: "at-its-length",
  },
  {
    id: "listMediaFolders",
    route: "list-folders",
    verb: "GET",
    path: ["media", "folders"],
    summary: "List the media library's folders, at its root or in one folder.",
    auth: media("read"),
    envelope: "data",
    stability: "stable",
    mounts: BOTH,
    ownsWord: "at-any-length",
  },
  {
    id: "createMediaFolder",
    route: "create-folder",
    verb: "POST",
    path: ["media", "folders"],
    summary: "Create a media folder.",
    auth: media("create"),
    envelope: "mutation",
    stability: "stable",
    mounts: GATED,
    ownsWord: "at-any-length",
  },
  {
    id: "getMediaRootContents",
    route: "get-root-contents",
    verb: "GET",
    path: ["media", "folders", "root", "contents"],
    summary: "List what the media library's root holds: its folders and items.",
    auth: media("read"),
    envelope: "data",
    stability: "stable",
    mounts: BOTH,
    trailing: true,
    ownsWord: "at-any-length",
  },
  {
    id: "getMediaFolderContents",
    route: "get-folder-contents",
    verb: "GET",
    path: ["media", "folders", ":folderId", "contents"],
    summary: "List what a media folder holds: its folders and items.",
    auth: media("read"),
    envelope: "data",
    stability: "stable",
    mounts: BOTH,
    ownsWord: "at-any-length",
  },
  {
    id: "getMediaFolder",
    route: "get-folder",
    verb: "GET",
    path: ["media", "folders", ":folderId"],
    summary: "Get a media folder.",
    auth: media("read"),
    envelope: "document",
    stability: "stable",
    mounts: BOTH,
    ownsWord: "at-any-length",
  },
  {
    id: "updateMediaFolder",
    route: "update-folder",
    verb: "PATCH",
    path: ["media", "folders", ":folderId"],
    summary: "Rename a media folder or move it.",
    auth: media("update"),
    envelope: "mutation",
    stability: "stable",
    mounts: GATED,
    ownsWord: "at-any-length",
  },
  {
    id: "deleteMediaFolder",
    route: "delete-folder",
    verb: "DELETE",
    path: ["media", "folders", ":folderId"],
    summary: "Delete a media folder, and what it holds where asked.",
    auth: media("delete"),
    envelope: "action",
    stability: "stable",
    mounts: GATED,
    ownsWord: "at-any-length",
  },
  {
    id: "serveMediaBytes",
    route: "serve-media-bytes",
    verb: "GET",
    path: ["media", ":mediaId", "raw"],
    summary: "Serve a media item's file; a font to anyone, as a page needs it.",
    auth: READ_OR_VISITOR,
    envelope: "bytes",
    stability: "stable",
    mounts: BOTH,
  },
  {
    id: "serveMediaCopy",
    route: "serve-media-copy",
    verb: "GET",
    path: ["media", ":mediaId", "copy", ":width"],
    summary: "Serve a media item's image resized to a width.",
    auth: READ_OR_VISITOR,
    envelope: "bytes",
    stability: "stable",
    mounts: BOTH,
  },
  {
    id: "getMediaUsage",
    route: "media-usage",
    verb: "GET",
    path: ["media", ":mediaId", "usage"],
    summary: "List where a media item is used.",
    auth: media("read"),
    envelope: "list",
    stability: "experimental",
    mounts: GATED,
  },
  {
    id: "replaceMediaFile",
    route: "replace-media",
    verb: "POST",
    path: ["media", ":mediaId", "replace"],
    summary:
      "Replace a media item's file, keeping the item, as a multipart form.",
    auth: media("update"),
    envelope: "mutation",
    stability: "stable",
    mounts: GATED,
  },
  {
    id: "moveMedia",
    route: "move-media",
    verb: "PATCH",
    path: ["media", ":mediaId", "move"],
    summary: "Move a media item to a folder, or to the root.",
    auth: media("update"),
    envelope: "action",
    stability: "stable",
    mounts: GATED,
  },
  {
    id: "getMedia",
    route: "get-media",
    verb: "GET",
    path: ["media", ":mediaId"],
    summary: "Get a media item.",
    auth: READ_OR_VISITOR,
    envelope: "document",
    stability: "stable",
    mounts: BOTH,
  },
  {
    id: "updateMedia",
    route: "update-media",
    verb: "PATCH",
    path: ["media", ":mediaId"],
    summary: "Update a media item's details.",
    auth: media("update"),
    envelope: "mutation",
    stability: "stable",
    mounts: GATED,
  },
  {
    id: "deleteMedia",
    route: "delete-media",
    verb: "DELETE",
    path: ["media", ":mediaId"],
    summary: "Delete a media item.",
    auth: media("delete"),
    envelope: "action",
    stability: "stable",
    mounts: GATED,
  },
] as const satisfies readonly MediaOperation[];

/** The route a media request names, as the media handlers answer it. */
export type MediaRouteType = (typeof MEDIA_OPERATIONS)[number]["route"];
