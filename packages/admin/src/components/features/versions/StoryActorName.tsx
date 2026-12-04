/**
 * Who or what did something in a history: a person, an API key, a plugin, a
 * release, the system or an agent, named with an icon for the kind.
 *
 * A module of its own so a history outside the versions screen (a release's
 * page) can name its actors without loading the version rows beside it.
 *
 * @module components/features/versions/StoryActorName
 */

import {
  Bot,
  Cog,
  KeyRound,
  Puzzle,
  Rocket,
  User,
  UserRound,
} from "lucide-react";
import type { JSX } from "react";

import { Link } from "@admin/components/ui/link";
import type { HistoryActorKind } from "@admin/services/versionApi";

import type { StoryActor } from "./history-story-text";

/** The icon for each kind of actor; a person when none was recorded. */
const ACTOR_ICONS: Record<HistoryActorKind, typeof User> = {
  person: User,
  apiKey: KeyRound,
  principal: UserRound,
  // A plugin acting on its own behalf: the icon the admin uses for plugins.
  plugin: Puzzle,
  release: Rocket,
  system: Cog,
  agent: Bot,
};

/**
 * Who or what did it, with an icon for the kind. With `href`, the name links
 * there: a release to its page, where the name is not inside another control.
 */
export function StoryActorName({
  actor,
  href,
}: {
  actor: StoryActor;
  href?: string;
}): JSX.Element {
  const Icon = actor.kind ? ACTOR_ICONS[actor.kind] : User;
  const name =
    actor.kind === "release" ? `Release “${actor.name}”` : actor.name;
  return (
    <span className="inline-flex min-w-0 items-center gap-1 truncate font-medium text-foreground">
      <Icon className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
      {href === undefined ? (
        <span className="truncate">{name}</span>
      ) : (
        <Link
          href={href}
          className="truncate rounded-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {name}
        </Link>
      )}
    </span>
  );
}
