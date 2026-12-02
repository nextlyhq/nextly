/**
 * `ctx.services.media`: the plugin view of the media library, with its writes
 * checked when the plugin says who it acts for.
 *
 * Each write takes {@link ServiceOpts} where the service takes a caller, as
 * `ctx.services.collections` does. A write made as a signed-in person is judged
 * as REST's media routes judge that person, by `SYSTEM_WRITE_POLICY.media`:
 * `create-media` to upload or make a folder, `update-media` to edit or move,
 * `delete-media` to delete. A write as `{ as: "public" }`, or
 * as a plugin-defined person, is refused as REST refuses an anonymous caller,
 * since the library has no rule such a caller can be judged by. A refusal runs
 * before any work, so the library stays as it was.
 *
 * The plugin acting as itself, with no options or `{ as: "system" }`, stays
 * trusted. A `user` named beside `system` is the one the write is attributed
 * to: a folder records them as its creator.
 *
 * @module plugins/plugin-media
 */

import { runWithCallerScope } from "../auth/caller-scope";
import type { AuthContext } from "../auth/middleware";
import { runAsPrincipal } from "../auth/principal-scope";
import type { RequestActor } from "../auth/request-actor";
import {
  checkMediaRead,
  checkWrite,
  directApiActor,
} from "../direct-api/namespaces/helpers";
import type { DirectAPIConfig } from "../direct-api/types";
import { SYSTEM_WRITE_POLICY } from "../domains/auth/system-write-policy";
import { NextlyError } from "../errors/nextly-error";
import type { MediaService } from "../services/media/media-service";
import type { RequestContext } from "../services/shared";

import { methodFacade } from "./service-facade";
import { MEDIA_OPTIONS_AT, MEDIA_READ_OPTIONS_AT } from "./service-options-at";
import {
  callerConfig,
  resolveServiceOpts,
  type ServiceOpts,
} from "./service-opts";

/**
 * The media helpers a plugin is handed as they are: none reads a stored
 * record, so there is no reader to check. The reads of stored records are
 * {@link PluginMediaReads}, checked.
 */
export const PLUGIN_MEDIA_READS = [
  "getStorageType",
  "hasStorage",
  "isImage",
  "validateImage",
  "getImageDimensions",
] as const satisfies readonly (keyof MediaService)[];

/**
 * @deprecated Pass {@link ServiceOpts}. A `RequestContext` is still accepted
 * and read as `ServiceOpts`: its `user` is checked as that user, and its `role`
 * and `permissions` are ignored, since the roles a person holds are read from
 * their account on every plugin path.
 */
export type LegacyMediaCaller = RequestContext;

/** Who a media write is made as. */
export type PluginMediaCaller = ServiceOpts | LegacyMediaCaller;

type Arg<M extends keyof MediaService, I extends number> = Parameters<
  MediaService[M]
>[I];
type Result<M extends keyof MediaService> = ReturnType<MediaService[M]>;

/**
 * The media writes, each checked when the plugin says who it acts for. Where
 * a write also takes an `actor`, a checked one records the caller as the actor,
 * and refuses an actor naming anyone else.
 */
export interface PluginMediaWrites {
  /** @experimental Upload a file. Needs `create-media` when checked. */
  upload(
    input: Arg<"upload", 0>,
    opts?: PluginMediaCaller,
    actor?: RequestActor
  ): Result<"upload">;
  /** @experimental Upload several files. Needs `create-media` when checked. */
  bulkUpload(
    inputs: Arg<"bulkUpload", 0>,
    opts?: PluginMediaCaller,
    actor?: RequestActor
  ): Result<"bulkUpload">;
  /** @experimental Edit a file. Needs `update-media` when checked. */
  update(
    mediaId: string,
    input: Arg<"update", 1>,
    opts?: PluginMediaCaller,
    actor?: RequestActor
  ): Result<"update">;
  /** @experimental Move a file. Needs `update-media` when checked. */
  moveToFolder(
    mediaId: string,
    folderId: string | null,
    opts?: PluginMediaCaller,
    actor?: RequestActor
  ): Result<"moveToFolder">;
  /**
   * @experimental Delete a file. Needs `delete-media` when checked. Its
   * stored files are removed durably: recorded as left to remove in the
   * delete's own transaction, and tried again by the jobs queue until they
   * are gone, so a storage failure never leaves a file behind for good.
   */
  delete(
    mediaId: string,
    opts?: PluginMediaCaller,
    actor?: RequestActor
  ): Result<"delete">;
  /** @experimental Delete several files. Needs `delete-media` when checked. */
  bulkDelete(
    mediaIds: string[],
    opts?: PluginMediaCaller,
    actor?: RequestActor
  ): Result<"bulkDelete">;
  /** @experimental Make a folder. Needs `create-media` when checked. */
  createFolder(
    input: Arg<"createFolder", 0>,
    opts?: PluginMediaCaller
  ): Result<"createFolder">;
  /** @experimental Rename or edit a folder. Needs `update-media` when checked. */
  updateFolder(
    folderId: string,
    input: Arg<"updateFolder", 1>,
    opts?: PluginMediaCaller
  ): Result<"updateFolder">;
  /** @experimental Delete a folder. Needs `delete-media` when checked. */
  deleteFolder(
    folderId: string,
    deleteContents?: boolean,
    opts?: PluginMediaCaller
  ): Result<"deleteFolder">;
}

/**
 * The media reads of stored records, each checked as the Direct API's media
 * reads are: with no options, or a request context naming nobody, as a
 * signed-out visitor, answered by the Public role's `read-media`; as a person
 * by `read-media`; and trusted with `{ as: "system" }`.
 */
export interface PluginMediaReads {
  /** @experimental One file. */
  findById(mediaId: string, opts?: PluginMediaCaller): Result<"findById">;
  /** @experimental A page of the library. */
  listMedia(
    options?: Arg<"listMedia", 0>,
    opts?: PluginMediaCaller
  ): Result<"listMedia">;
  /** @experimental One folder. */
  findFolderById(
    folderId: string,
    opts?: PluginMediaCaller
  ): Result<"findFolderById">;
  /** @experimental The folders at the library's top level. */
  listRootFolders(opts?: PluginMediaCaller): Result<"listRootFolders">;
  /** @experimental The folders inside one folder. */
  listSubfolders(
    parentId: string,
    opts?: PluginMediaCaller
  ): Result<"listSubfolders">;
  /** @experimental A folder's folders and files, a page at a time. */
  getFolderContents(
    folderId: string | null,
    opts?: PluginMediaCaller,
    query?: Arg<"getFolderContents", 2>
  ): Result<"getFolderContents">;
  /** @experimental A resized copy of an image, for showing it at a known width. */
  copyOf(
    source: Arg<"copyOf", 0>,
    width: number,
    opts?: PluginMediaCaller
  ): Result<"copyOf">;
  /** @experimental An image's resized copies, up to a width. */
  copiesOf(
    source: Arg<"copiesOf", 0>,
    upTo: number,
    opts?: PluginMediaCaller
  ): Result<"copiesOf">;
  /** @experimental Whether anything uses a file, for a plugin freeing its own uploads. */
  isInUse(mediaId: string, opts?: PluginMediaCaller): Result<"isInUse">;
}

/** `ctx.services.media`. */
export type PluginMediaService = Pick<
  MediaService,
  (typeof PLUGIN_MEDIA_READS)[number]
> &
  PluginMediaReads &
  PluginMediaWrites;

/** The service's durable delete, bound to it: what a plugin's `delete` runs. */
function durableDelete(service: MediaService): MediaService["deleteDurably"] {
  return service.deleteDurably.bind(service);
}

/** How one write is run: see {@link MEDIA_WRITES}. */
interface MediaWriteEntry {
  at: number;
  actor: boolean;
  via?: (service: MediaService) => (...args: never[]) => Promise<unknown>;
}

/**
 * Where each write takes its caller, whether an `actor` follows it, and the
 * service method it runs when that is not the write's own name. What each
 * asks of a checked caller is `SYSTEM_WRITE_POLICY.media`, the entry the
 * Direct API reads, so the two doors cannot ask different questions.
 *
 * `delete` runs `deleteDurably`: a plugin deleting its own files (an upload
 * nobody claimed, a submission's attachment) has no later chance to remove
 * bytes a storage failure left, so core keeps the record and retries. Named
 * through the service itself, so the method is read where it is used.
 */
// Each write's options position comes from the one table the codemod
// rewriting plugin calls reads too (`service-options-at`).
const MEDIA_WRITES = {
  upload: { at: MEDIA_OPTIONS_AT.upload, actor: true },
  bulkUpload: { at: MEDIA_OPTIONS_AT.bulkUpload, actor: true },
  createFolder: { at: MEDIA_OPTIONS_AT.createFolder, actor: false },
  update: { at: MEDIA_OPTIONS_AT.update, actor: true },
  moveToFolder: { at: MEDIA_OPTIONS_AT.moveToFolder, actor: true },
  updateFolder: { at: MEDIA_OPTIONS_AT.updateFolder, actor: false },
  delete: { at: MEDIA_OPTIONS_AT.delete, actor: true, via: durableDelete },
  bulkDelete: { at: MEDIA_OPTIONS_AT.bulkDelete, actor: true },
  deleteFolder: { at: MEDIA_OPTIONS_AT.deleteFolder, actor: false },
} as const satisfies Record<
  keyof PluginMediaWrites & keyof typeof SYSTEM_WRITE_POLICY.media,
  MediaWriteEntry
>;

/**
 * Whether `named` is someone other than `own`. An id is compared only when
 * both carry one: `{ type: "user" }` names no one else, and a key's own id is
 * not known here.
 */
function namesAnother(
  named: RequestActor | undefined,
  own: RequestActor | undefined
): boolean {
  if (!named) return false;
  if (!own || named.type !== own.type) return true;
  return named.id !== undefined && own.id !== undefined && named.id !== own.id;
}

/**
 * The actor a write records. A trusted write records whatever the plugin
 * named, as before. A checked write records its caller, and refuses an actor
 * naming anyone else. An actor naming only the caller's kind is the caller, and
 * a key carries no id the caller can be matched on, so a named key is matched
 * by kind alone; the actor recorded is still the caller's.
 */
function actorFor(
  name: keyof PluginMediaWrites,
  named: RequestActor | undefined,
  caller: AuthContext | null,
  config: DirectAPIConfig
): RequestActor | undefined {
  if (!caller) return named;
  const own = directApiActor({}, config);
  if (namesAnother(named, own)) {
    throw NextlyError.forbidden({
      logContext: {
        reason: "checked-media-write-names-another-actor",
        write: name,
        userId: caller.userId,
      },
    });
  }
  return own;
}

/** One write, with its caller resolved and, when checked, judged first. */
function checkedWrite(
  service: MediaService,
  name: keyof PluginMediaWrites
): (...args: unknown[]) => Promise<unknown> {
  const entry: MediaWriteEntry = MEDIA_WRITES[name];
  const { at, actor: takesActor } = entry;
  return async (...args: unknown[]) => {
    // Read from the service when the write is called, not when the facade is
    // built: every plugin context builds this facade, so a host service that
    // lacks one method must fail only the write that needs it, never the
    // context and every other write and read with it.
    const write = (entry.via?.(service) ?? Reflect.get(service, name)) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    const opts = (args[at] ?? {}) as ServiceOpts;
    const resolved = await resolveServiceOpts(opts);
    const config = callerConfig(resolved);
    // The whole write runs as the call names it, as `services.collections`
    // runs its calls: with the person it names (or none) and the scope it
    // resolved. Without the fresh frame, a write made inside one of the
    // plugin's people's frames is recorded as that person, and anything the
    // write sets going runs with grants the call gave up.
    return runAsPrincipal(opts.principal ?? null, () =>
      runWithCallerScope(resolved.authenticatedScope, async () => {
        // The precondition, before any work: the Direct API's own write gate,
        // so a caller refused there is refused here, and on REST.
        const caller = await checkWrite(
          {},
          config,
          SYSTEM_WRITE_POLICY.media[name]
        );

        // Nothing past the caller travels but the service's own `actor`.
        const next: unknown[] = args.slice(0, at);
        next[at] = { ...resolved } satisfies RequestContext;
        if (takesActor) {
          next[at + 1] = actorFor(
            name,
            args[at + 1] as RequestActor | undefined,
            caller,
            config
          );
        }
        return write.apply(service, next);
      })
    );
  };
}

/**
 * One read of stored records, with its caller resolved and judged first by
 * the Direct API's own media read check, so a caller refused there is
 * refused here. `isInUse` is the one read whose service method takes no
 * request context, so none is passed on to it.
 */
function checkedRead(
  service: MediaService,
  name: keyof PluginMediaReads
): (...args: unknown[]) => Promise<unknown> {
  const at = MEDIA_READ_OPTIONS_AT[name];
  return async (...args: unknown[]) => {
    // Read from the service when called, as the writes are, so a host service
    // lacking one method fails only the call that needs it.
    const read = Reflect.get(service, name) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    const opts = (args[at] ?? {}) as ServiceOpts;
    const resolved = await resolveServiceOpts(opts);
    return runAsPrincipal(opts.principal ?? null, () =>
      runWithCallerScope(resolved.authenticatedScope, async () => {
        // The precondition, before anything is read.
        await checkMediaRead({}, callerConfig(resolved));
        const next: unknown[] = args.slice(0, at);
        if (name !== "isInUse") {
          next[at] = { ...resolved } satisfies RequestContext;
        }
        return read.apply(service, [...next, ...args.slice(at + 1)]);
      })
    );
  };
}

/** `ctx.services.media`, over the host's media service. */
export function mediaForPlugin(service: MediaService): PluginMediaService {
  const writes = Object.fromEntries(
    (Object.keys(MEDIA_WRITES) as (keyof PluginMediaWrites)[]).map(name => [
      name,
      checkedWrite(service, name),
    ])
  ) as unknown as PluginMediaWrites;
  const reads = Object.fromEntries(
    (Object.keys(MEDIA_READ_OPTIONS_AT) as (keyof PluginMediaReads)[]).map(
      name => [name, checkedRead(service, name)]
    )
  ) as unknown as PluginMediaReads;
  return Object.freeze({
    ...methodFacade(service, PLUGIN_MEDIA_READS),
    ...reads,
    ...writes,
  });
}
