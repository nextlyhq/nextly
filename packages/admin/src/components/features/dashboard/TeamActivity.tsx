/**
 * Who changed what, most recent first: each row says who created, saved,
 * published, unpublished or deleted which entry or Single.
 *
 * Drawn as the dashboard card `core/team-activity`, inside the dashboard's
 * frame, which draws its heading and every state; this component draws the
 * rows, and reports an empty feed or an unreadable answer for the frame to say.
 * The server answers only events about what the reader may read, so every row
 * drawn, and the one row more its `load` asks for, is one they may see.
 *
 * ## It shows a fixed page, and "View all" opens the Activity log
 *
 * 🔴 That is the decision, not a gap. The server publishes `{ activities,
 * hasMore }` and deliberately no total -- counting the feed would mean
 * authorizing every matching row against its document's read rule, which is
 * unbounded over a table that only grows. So there is no "showing 5 of N" to
 * write, and the surveyed products (Strapi's audit widget, WordPress's activity
 * section, Sanity's document list) all answer the same way: a fixed handful of
 * rows, no in-widget pagination, no count.
 *
 * This component previously carried both of the controls that implies and
 * NEITHER worked: a "Detailed Log" link whose href was the dashboard the card
 * sits on, and a "Sync Previous Events" button with no handler. Each promised a
 * destination that does not exist -- there is no audit-log route in `ROUTES` at
 * all -- and both were removed rather than wired, because a feed with a
 * pagination affordance is the shape nothing else ships and the missing page is
 * a feature to decide on, not a link to point somewhere plausible.
 *
 * That page is now the Activity log. "View all" opens it filtered to what the
 * card shows, content and settings changes by people and the agents working
 * for them, and only for a reader who may open it: the card itself keeps every
 * reader it had.
 *
 * @module components/features/dashboard/TeamActivity
 */

import { Avatar, AvatarFallback, AvatarImage } from "@nextlyhq/ui";
import type { CoreListWidgetData } from "nextly/core-widget-data";
import type {
  ActivityEvent,
  DeclaredComponentProps,
} from "nextly/widget-result";
import type React from "react";

import { TeamActivityViewAll } from "@admin/components/features/activity-log/TeamActivityViewAll";
import {
  actorPhraseParts,
  actorSubject,
  agentDoorWord,
} from "@admin/components/features/versions/history-story-attribution";
import { FrameState } from "@admin/components/features/widgets/frame/card-state";
import { useCollectionLabel } from "@admin/components/features/widgets/frame/collection-label";
import {
  ListCard,
  type ListField,
  type ListModel,
  type ListTotal,
} from "@admin/components/features/widgets/frame/list-card";
import { useListCard } from "@admin/components/features/widgets/frame/list-card-hook";
import {
  activityFromRow,
  activityHref,
} from "@admin/hooks/queries/useRecentActivity";
import { useMediaQuery } from "@admin/hooks/useMediaQuery";
import { formatRelativeTime } from "@admin/lib/dashboard";
import { adminMediaSrc } from "@admin/lib/media-utils";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";
import type { Activity } from "@admin/types/dashboard/activity";

/**
 * The verb each event the source names is told in, one for every event of the server's closed
 * set: an event added to it fails to compile here until it has its words. The source names it
 * from the trail's own record of the change, so a publish reads as one and not as a save.
 */
const EVENT_VERBS = {
  created: "created",
  saved: "saved",
  published: "published",
  unpublished: "unpublished",
  deleted: "deleted",
} as const satisfies Record<ActivityEvent, string>;

/**
 * The row's verb: the event the source names, or, for a row that names none, the verb its
 * action reads as.
 */
function verbOf(activity: Activity): string {
  return activity.event === undefined
    ? activity.action
    : EVENT_VERBS[activity.event];
}

/**
 * One feed row: the activity it reads as, where it leads, if anywhere, and whether it is an
 * install-level settings change, which is about no entry.
 */
interface ActivityRow {
  activity: Activity;
  href: string | undefined;
  settings: boolean;
}

/**
 * How many saves one row stands for, as its title says it: " · 12 times", or " · 1000+ times"
 * when the server stopped reading inside the run. A floor is said even at one: "1+" says the
 * server stopped reading inside it. Nothing for a row of one save.
 */
function repeatText(activity: Activity): string {
  const count = activity.count ?? 1;
  if (count <= 1 && activity.countAtLeast !== true) return "";
  return ` · ${count}${activity.countAtLeast === true ? "+" : ""} times`;
}

/**
 * The width from which a person's row says the whole phrase in its title: Tailwind's `xl`. Below
 * it the title keeps who acted and what they did ("Ana saved Doc 1"), and what stood behind them
 * (from the command line, approved in the admin) moves to the meta line, so the sentence's verb
 * is not pushed past what the row shows. An agent's row is split at every width (`isAgentRow`).
 */
const WHOLE_PHRASE_QUERY = "(min-width: 80rem)";

/** What a row's actor phrase splits into, from the one phrase builder. */
function partsOf({ activity }: ActivityRow) {
  return actorPhraseParts(activity.user.name, activity.attribution ?? {});
}

/**
 * Whether an agent made the row for someone. Its title leads with the agent at every width
 * ("Docs Agent published Spring menu"), and who it acted for goes on the line under it, so agent
 * work reads as the agent's rather than disappearing into the person's own rows.
 */
function isAgentRow({ activity }: ActivityRow): boolean {
  return Boolean(activity.attribution?.agentName);
}

/**
 * How the card lays its rows out: `narrow` stacked rows split every phrase, below the width
 * that holds it; a `table` (the large tier) gives the split phrase its own column, which it
 * draws only when an agent's row is among those drawn (`howColumn`), and then splits every row,
 * so one table never says the clauses in two places.
 */
interface ActivityLayout {
  narrow: boolean;
  table: boolean;
  howColumn: boolean;
}

/** Whether `row`'s title holds only who acted, its clauses going to the meta line or column. */
function isSplit(row: ActivityRow, layout: ActivityLayout): boolean {
  return layout.narrow || (layout.table && layout.howColumn) || isAgentRow(row);
}

/**
 * The door an agent's row came through, in words ("Command line"); nothing on any other row, and
 * nothing where the phrase's clauses already name it: "from the command line", or "with" the key
 * the agent used.
 */
function doorWordOf(row: ActivityRow): string | undefined {
  const attribution = row.activity.attribution;
  if (!isAgentRow(row) || attribution?.actorIsKey === true) return undefined;
  return agentDoorWord(attribution?.door);
}

/**
 * What stood behind a split row's actor, in order: the phrase's clauses ("for Ana", "approved on
 * phone"), then the door ("Command line").
 */
function howParts(row: ActivityRow): string[] {
  const { clauses } = partsOf(row);
  const door = doorWordOf(row);
  return door === undefined ? clauses : [...clauses, door];
}

/**
 * The same as a screen reader hears it: the dot is a pause to the eye and is said as a comma,
 * "Ana updated Site style, 12 times". Where a stacked row's title is split, the whole sentence,
 * clauses in place, since the meta line's clauses read badly after the title; then the door
 * word, the collection and when, which the row's hidden text would otherwise have said. A
 * table's cells are read on their own, so there only the count is added. Nothing for a row
 * whose title already reads well.
 */
function activitySpoken(
  row: ActivityRow,
  layout: ActivityLayout,
  now: number
): string | undefined {
  const { activity, settings } = row;
  const repeat = repeatText(activity);
  const how = howParts(row);
  const split = !layout.table && isSplit(row, layout) && how.length > 0;
  if (repeat === "" && !split) return undefined;
  const subject = activitySubject(activity, settings);
  const sentence = `${actorSubject(activity.user.name, activity.attribution ?? {})} ${activity.action} ${subject}`;
  const counted = repeat === "" ? sentence : `${sentence}, ${repeat.slice(3)}`;
  if (!split) return counted;
  const where = [
    doorWordOf(row),
    activity.collectionLabel,
    formatRelativeTime(activity.timestamp, now),
  ].filter(part => part !== undefined && part !== "");
  return [counted, ...where].join(", ");
}

/**
 * What a row names: its entry's title, or a Single's own name, when the row carries one. A row
 * without one names "an entry in" its collection, by the label the row shows on its meta line so
 * the two never name it differently, and a Single without one is "a Single". Never the bare
 * label: "Ana deleted Posts" reads as though the whole collection went. A settings change is about
 * no entry, so it names what it changed by its label alone.
 *
 * A row carries no title for an entry that has none, and for one whose title the reader may not
 * be told: the server drops the title of a document that no longer exists, whose read rule went
 * with it. The two read alike here, so a hidden title is never called an empty one.
 */
function activitySubject(activity: Activity, settings: boolean): string {
  if (activity.entryTitle !== undefined) return activity.entryTitle;
  if (settings && activity.collectionLabel !== undefined) {
    return activity.collectionLabel;
  }
  if (activity.collectionLabel !== undefined) {
    return `an entry in ${activity.collectionLabel}`;
  }
  return activity.target;
}

/**
 * What a row's title says: who did what to which document, and how many times. A split row says
 * only the phrase's lead ("Docs Agent saved Doc 1"), the clauses going to the meta line; an
 * unsplit one says the actor with what stood behind them ("Ana, from the command line,") as the
 * sentence's subject.
 */
function activityTitle(row: ActivityRow, layout: ActivityLayout): string {
  const { activity, settings } = row;
  const subject = activitySubject(activity, settings);
  const actor = isSplit(row, layout)
    ? partsOf(row).lead
    : actorSubject(activity.user.name, activity.attribution ?? {});
  return `${actor} ${activity.action} ${subject}${repeatText(activity)}`;
}

/**
 * The meta field a split row's clauses go to, before the collection, each its own part of the
 * line: "for Ana · approved on phone · Command line · Posts". Nothing for a row that is not
 * split, whose title already says them.
 */
function howField(layout: ActivityLayout): ListField<ActivityRow> {
  return {
    key: "how",
    label: "How",
    role: "meta",
    present: row => {
      const how = isSplit(row, layout) ? howParts(row) : [];
      return how.length > 0 ? how.join(" · ") : undefined;
    },
  };
}

/**
 * The feed's rows as a list: the actor's avatar leads, the title says who did what, the meta
 * line names the collection, and when sits at the end. The kind of change is the title's verb,
 * so no badge repeats it. A Single's row has no collection to name: its title is the Single's
 * label.
 *
 * The time is derived HERE rather than carried on the entry: a relative time is a function of
 * when it is read, and `dateTime` carries the absolute instant, so the machine-readable value is
 * exact whatever the prose says.
 */
function activityListModel(
  now: number,
  layout: ActivityLayout
): ListModel<ActivityRow> {
  return {
    titleLabel: "Activity",
    titleOf: row => activityTitle(row, layout),
    spokenOf: row => activitySpoken(row, layout, now),
    hrefOf: ({ href }) => href,
    // The person's avatar, on an agent's row too: the agent acted as them, with their access,
    // and the line under the title names them.
    leadingOf: ({ activity }) => (
      <Avatar className="size-full">
        <AvatarImage src={adminMediaSrc(activity.user.avatar)} alt="" />
        {/* The initials take the page's ink, not `text-primary`: a site's brand primary sets
            that token, so 10px initials on its own 5% tint fall under 4.5:1 for many brands. */}
        <AvatarFallback className="bg-primary/5 text-foreground text-[10px] font-semibold">
          {activity.user.initials}
        </AvatarFallback>
      </Avatar>
    ),
    // A table draws a column for every field, so there the clauses' column is drawn only when
    // a row needs it; a stacked row drops a meta field it has nothing for.
    fields: [
      ...(layout.table && !layout.howColumn ? [] : [howField(layout)]),
      {
        key: "collection",
        label: "Collection",
        role: "meta",
        present: ({ activity }) => activity.collectionLabel,
      },
      {
        key: "when",
        label: "When",
        role: "trailing",
        align: "end",
        present: ({ activity }) => (
          <time dateTime={activity.timestamp}>
            {formatRelativeTime(activity.timestamp, now)}
          </time>
        ),
      },
    ],
  };
}

/**
 * Nothing to show: reported to the frame, which draws the dashboard's one empty
 * state in this card's words, as every other card says it.
 */
const EmptyState: React.FC = () => (
  <FrameState
    state={{
      kind: "empty",
      empty: {
        title: "No activity yet",
        detail: "Changes people make to your content show here.",
      },
    }}
  />
);

/**
 * The dashboard's Team activity card, drawn from the rows its `load` read from
 * `system:activity`: framed, so the heading and the size are the card's.
 *
 * It draws the "Number of entries" its reader chose, through the one list card
 * core's lists use, each row leading to the entry or Single it is about. Its `load` asks one row more than the card
 * draws, and that row is not drawn: it says only that more exist, which the
 * footer's "View all" counts for a reader who may open the Activity log. Anyone
 * else gets no footer, since a footer only ever draws a link. A run of one
 * person's saves is one row.
 *
 * The frame draws loading, no permission and error; an empty feed this card
 * reports itself, saying what the feed holds.
 */
/** How many events the read counted in all, as the footer counts them; nothing when it did not. */
function listTotal(data: CoreListWidgetData): ListTotal | undefined {
  if (data.total === undefined) return undefined;
  return data.atLeast === true
    ? { count: data.total, atLeast: true }
    : { count: data.total };
}

/** What the Team activity card is handed: its declaration's props, with the rows its `load` read. */
export type TeamActivityCardProps = Omit<DeclaredComponentProps, "data"> & {
  data: CoreListWidgetData;
};

export const TeamActivityCard: React.FC<TeamActivityCardProps> = ({
  data,
  settings,
}) => {
  // A relative time is read again as time passes: the clock ticks.
  const { tier, drawn, density, now } = useListCard(settings.limit);
  // The large tier draws a table, whose title column has the room for a person's whole phrase;
  // stacked rows split it below the width that holds it.
  const table = tier === "large";
  const narrow = !useMediaQuery(WHOLE_PHRASE_QUERY) && !table;
  const labelOf = useCollectionLabel();
  // Each row opens where every other link to its document opens.
  const addressOf = useDocumentAddress();
  // A row this build cannot read is left out rather than drawn from guesses.
  const rows = data.items.flatMap(row => {
    const activity = activityFromRow(row);
    if (!activity) return [];
    // The feed names a collection by its slug; the row names it as the reader is shown it, and
    // says what happened in the event's own verb.
    const told = { ...activity, action: verbOf(activity) };
    const named =
      told.collectionLabel === undefined
        ? told
        : { ...told, collectionLabel: labelOf(told.collectionLabel) };
    return [
      {
        activity: named,
        href: activityHref(row, addressOf),
        settings: row.subjectKind === "settings",
      },
    ];
  });
  if (rows.length === 0) return <EmptyState />;
  const howColumn = rows.slice(0, drawn).some(isAgentRow);
  // The Activity log, filtered to what the card shows: undefined for a reader
  // who may not open it, who then gets no footer.
  return (
    <TeamActivityViewAll>
      {viewAllHref => (
        <ListCard
          model={activityListModel(now, { narrow, table, howColumn })}
          rows={rows}
          drawn={drawn}
          total={listTotal(data)}
          {...(viewAllHref === undefined ? {} : { viewAllHref })}
          tier={tier}
          density={density}
        />
      )}
    </TeamActivityViewAll>
  );
};

TeamActivityCard.displayName = "TeamActivityCard";
