/**
 * What a plugin's tab at an edit page's place is handed: everything a place's
 * tab is (the place's `context` and `entry`, `setBadge`, and `setLeftOut`,
 * which leaves the tab out of the row where it does not apply), the document
 * form it writes through or the past version it only reads, and the lock a
 * side panel section is told, at a collection entry and a Single alike; and
 * what a tab's count is made of.
 *
 * Every assertion is one the checker evaluates; none rests on
 * `@ts-expect-error`.
 */
import { expectTypeOf } from "vitest";

import type {
  DocumentLockGates,
  DocumentTabProps,
  PlaceTabBadge,
  PlaceTabProps,
} from "@nextlyhq/plugin-sdk/admin";

/** The tab's props at the place whose context is `Context`. */
type TabAt<Context> = Extract<DocumentTabProps, { context: Context }>;

/** The live arm's props at the place whose context is `Context`. */
type LiveTabAt<Context> = Extract<TabAt<Context>, { control: unknown }>;

/** The past-version arm's props at the place whose context is `Context`. */
type PastTabAt<Context> = Extract<TabAt<Context>, { pastVersion: unknown }>;

expectTypeOf<{
  lock: DocumentTabProps["documentLock"];
  setBadge: PlaceTabProps["setBadge"];
  setLeftOut: PlaceTabProps["setLeftOut"];
  badge: PlaceTabBadge;
  liveAtEntry: keyof LiveTabAt<{ collection: string; entryId: string | null }>;
  liveAtSingle: keyof LiveTabAt<{ single: string }>;
  pastAtEntry: keyof PastTabAt<{ collection: string; entryId: string | null }>;
  pastAtSingle: keyof PastTabAt<{ single: string }>;
}>().toEqualTypeOf<{
  lock:
    | DocumentLockGates
    | (DocumentLockGates & { readOnly: true; actionsDisabled: true });
  setBadge: (badge: PlaceTabBadge | null) => void;
  setLeftOut: (leftOut: boolean) => void;
  badge: { count: number; label: string; tone?: "neutral" | "attention" };
  liveAtEntry:
    | "context"
    | "entry"
    | "setBadge"
    | "setLeftOut"
    | "control"
    | "documentLock";
  liveAtSingle:
    | "context"
    | "entry"
    | "setBadge"
    | "setLeftOut"
    | "control"
    | "documentLock";
  pastAtEntry:
    | "context"
    | "entry"
    | "setBadge"
    | "setLeftOut"
    | "documentLock"
    | "pastVersion";
  pastAtSingle:
    | "context"
    | "entry"
    | "setBadge"
    | "setLeftOut"
    | "documentLock"
    | "pastVersion";
}>();

// The live arm keeps the form's own control, typed by the form library,
// never widened away.
expectTypeOf<
  LiveTabAt<{ collection: string; entryId: string | null }>["control"]
>().not.toBeAny();

// The live arm's lock is the one a side panel section is told, as before.
expectTypeOf<
  LiveTabAt<{ collection: string; entryId: string | null }>["documentLock"]
>().toEqualTypeOf<DocumentLockGates>();

// On a past version the lock is held: both gates are on.
expectTypeOf<
  PastTabAt<{ collection: string; entryId: string | null }>["documentLock"]
>().toEqualTypeOf<
  DocumentLockGates & { readOnly: true; actionsDisabled: true }
>();
expectTypeOf<PastTabAt<{ single: string }>["documentLock"]>().toEqualTypeOf<
  DocumentLockGates & { readOnly: true; actionsDisabled: true }
>();

// The past version's values arrive read only, with whether they are
// still being read and whether that read failed.
expectTypeOf<
  PastTabAt<{ collection: string; entryId: string | null }>["pastVersion"]
>().toEqualTypeOf<{
  values: Readonly<Record<string, unknown>>;
  loading: boolean;
  failed: boolean;
}>();
expectTypeOf<PastTabAt<{ single: string }>["pastVersion"]>().toEqualTypeOf<{
  values: Readonly<Record<string, unknown>>;
  loading: boolean;
  failed: boolean;
}>();

// A tab tells the arms apart by `"pastVersion" in props`, which narrows the
// union: the past-version arm in the `true` branch, the live arm in the
// `false` one.
declare const props: DocumentTabProps;
if ("pastVersion" in props) {
  expectTypeOf(props).toEqualTypeOf<
    Extract<DocumentTabProps, { pastVersion: unknown }>
  >();
  expectTypeOf(props.pastVersion.values).toEqualTypeOf<
    Readonly<Record<string, unknown>>
  >();
  expectTypeOf(props.pastVersion.loading).toEqualTypeOf<boolean>();
  expectTypeOf(props.pastVersion.failed).toEqualTypeOf<boolean>();
} else {
  expectTypeOf(props).toEqualTypeOf<
    Extract<DocumentTabProps, { control: unknown }>
  >();
}
