import { z } from "zod";

import {
  defineNoticeKind,
  type ActivityNoticeKind,
  type NoticeEmailTiming,
  type NoticeIntent,
  type NoticeKind,
  type OperationalNoticeKind,
} from "../notice-kinds";
import type { RecordNoticeInput } from "../notices-service";

// Compile-time half of the notice-kind contract: a kind's data type is
// inferred from its schema, and `record()` takes the kind object, so its data
// is typed by that kind. In a `.test-d.ts` because `pnpm check-types` compiles
// these files, which is what makes the assertions bite.

/** `Exact<A, B>` is `false` when the two types differ in either direction. */
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

declare function assertType<T extends true>(proof: T): void;

/** The data type a kind declares. */
type DataOf<K> = K extends NoticeKind<infer T> ? T : never;

const stopped = defineNoticeKind({
  key: "releases.stopped",
  intent: "operational",
  label: "Release stopped",
  subjectType: "release",
  data: z.object({ title: z.string(), revision: z.number() }),
  render: data => ({ title: data.title }),
});

// Inferred from the schema, not widened to `unknown`.
assertType<Exact<DataOf<typeof stopped>, { title: string; revision: number }>>(
  true
);

// What `record()` accepts for this kind's data is exactly that type.
assertType<
  Exact<
    RecordNoticeInput<DataOf<typeof stopped>>["data"],
    { title: string; revision: number }
  >
>(true);

// And the renderer receives it typed: a property the schema does not declare
// is not on it.
assertType<
  Exact<"subtitle" extends keyof DataOf<typeof stopped> ? true : false, false>
>(true);

// A kind declares what it is for. Each assertion below is a conditional type
// the checker evaluates, not a suppressed error, so a widened declaration type
// turns it false and fails `check-types` for exactly that reason.

type Data = { n: number };
type Resolve = (ids: readonly string[]) => Promise<ReadonlySet<string>>;

// Only two intents exist: no third value, such as an advert's, can be named.
assertType<Exact<NoticeIntent, "activity" | "operational">>(true);

// The intent is required: a declaration without one is no kind at all.
assertType<
  Exact<
    Omit<ActivityNoticeKind<Data>, "intent"> extends NoticeKind<Data>
      ? true
      : false,
    false
  >
>(true);
// Positive control: the same declaration with an intent is a kind.
assertType<
  Exact<ActivityNoticeKind<Data> extends NoticeKind<Data> ? true : false, true>
>(true);

// A label is required too: it names the kind where people choose it.
assertType<
  Exact<
    Omit<OperationalNoticeKind<Data>, "label"> extends NoticeKind<Data>
      ? true
      : false,
    false
  >
>(true);

// `resolve` belongs to alerts: an activity kind that declares one is refused,
// while an operational kind may.
assertType<
  Exact<
    Omit<ActivityNoticeKind<Data>, "resolve"> & {
      resolve: Resolve;
    } extends NoticeKind<Data>
      ? true
      : false,
    false
  >
>(true);
assertType<
  Exact<
    OperationalNoticeKind<Data> & { resolve: Resolve } extends NoticeKind<Data>
      ? true
      : false,
    true
  >
>(true);

// Only an alert can be critical.
assertType<
  Exact<
    Omit<ActivityNoticeKind<Data>, "critical"> & {
      critical: true;
    } extends NoticeKind<Data>
      ? true
      : false,
    false
  >
>(true);

// An email goes at once only where nobody can turn it off: a critical alert's,
// or one that always goes. Every other kind waits, so its declaration cannot
// name "immediate". Each declaration below differs from its control in that
// one field only.
type Declared = Omit<
  ActivityNoticeKind<Data>,
  "intent" | "critical" | "channels" | "resolve"
>;
type AtOnce = { email: true; emailTiming: "immediate" };
type IsKind<T> = T extends NoticeKind<Data> ? true : false;

// An activity kind: refused at once, accepted when it waits.
assertType<
  Exact<IsKind<Declared & { intent: "activity"; channels: AtOnce }>, false>
>(true);
assertType<
  Exact<
    IsKind<
      Declared & {
        intent: "activity";
        channels: { email: true; emailTiming: "ifUnread" };
      }
    >,
    true
  >
>(true);
// An alert that is not critical, saying so or not: refused.
assertType<
  Exact<IsKind<Declared & { intent: "operational"; channels: AtOnce }>, false>
>(true);
assertType<
  Exact<
    IsKind<
      Declared & { intent: "operational"; critical: false; channels: AtOnce }
    >,
    false
  >
>(true);
// A critical alert: accepted.
assertType<
  Exact<
    IsKind<
      Declared & { intent: "operational"; critical: true; channels: AtOnce }
    >,
    true
  >
>(true);
// An alert whose email always goes: accepted, critical or not.
assertType<
  Exact<
    IsKind<
      Declared & {
        intent: "operational";
        channels: {
          email: "always";
          emailAlwaysReason: string;
          emailTiming: "immediate";
        };
      }
    >,
    true
  >
>(true);
// The four timings, and no fifth.
assertType<
  Exact<NoticeEmailTiming, "immediate" | "ifUnread" | "hourly" | "daily">
>(true);

// `defineNoticeKind` keeps an alert's kind an alert's, which `resolve()` of
// the notices service takes.
assertType<
  Exact<typeof stopped, OperationalNoticeKind<DataOf<typeof stopped>>>
>(true);
