"use client";

/**
 * ProjectStatsGrid Component
 *
 * Displays a compact 2x4 grid of project-wide statistics including
 * Entries, Media, Content Types, Components, Singles, Users, API Keys,
 * and Locales. Each card links to the relevant admin page.
 *
 * @module components/features/dashboard/ProjectStatsGrid
 */

"use client";

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Skeleton,
} from "@nextlyhq/ui";
import {
  AlertCircle,
  FileText,
  Globe,
  Image,
  Key,
  Languages,
  Layers,
  Puzzle,
  Users,
  ChevronRight,
} from "lucide-react";
import type React from "react";
import { useMemo } from "react";

import { StatsCard } from "@admin/components/features/dashboard/StatsCard";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { useBranding } from "@admin/context/providers/BrandingProvider";
import { useDashboardStats } from "@admin/hooks/queries/useDashboardStats";
import { builderLinkFor } from "@admin/lib/permissions/authorization";
import type { StatsCardProps } from "@admin/types/dashboard/stats";

function LoadingSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-4" aria-busy="true">
      <span className="sr-only">Loading metrics...</span>
      {Array.from({ length: 8 }, (_, i) => (
        <Skeleton key={i} className="h-20 rounded-lg" />
      ))}
    </div>
  );
}

export const ProjectStatsGrid: React.FC = () => {
  const { data, isLoading, error } = useDashboardStats();
  const branding = useBranding();
  const localeCount = branding.locales?.locales.length ?? 1;
  // The schema builder's screens refuse a reader who may not change the
  // schema, so for them the model cards keep their figures without a link
  // (`builderLinkFor`), as they do where no workspace answer is given.
  const collectionsLink = builderLinkFor(branding, ROUTES.BUILDER_COLLECTIONS);
  const fieldGroupsLink = builderLinkFor(branding, ROUTES.BUILDER_FIELD_GROUPS);
  const singlesLink = builderLinkFor(branding, ROUTES.BUILDER_SINGLES);

  const stats: Pick<StatsCardProps, "title" | "value" | "icon" | "href">[] =
    useMemo(() => {
      if (!data) return [];
      // A count the summary left out (the reader may not read it) is left out
      // of the grid too, rather than drawn as 0.
      const figures: Array<
        Omit<
          Pick<StatsCardProps, "title" | "value" | "icon" | "href">,
          "value"
        > & {
          value: number | undefined;
        }
      > = [
        {
          title: "Entries",
          value: data.content.totalEntries,
          icon: <FileText className="h-5 w-5" />,
          href: collectionsLink,
        },
        {
          title: "Media",
          value: data.content.totalMedia,
          icon: <Image className="h-5 w-5" />,
          href: ROUTES.MEDIA,
        },
        {
          title: "Models",
          value: data.content.contentTypes,
          icon: <Layers className="h-5 w-5" />,
          href: collectionsLink,
        },
        {
          title: "Field Groups",
          value: data.fieldGroups,
          icon: <Puzzle className="h-5 w-5" />,
          href: fieldGroupsLink,
        },
        {
          title: "Singles",
          value: data.singles,
          icon: <Globe className="h-5 w-5" />,
          href: singlesLink,
        },
        {
          title: "Users",
          value: data.users,
          icon: <Users className="h-5 w-5" />,
          href: ROUTES.USERS,
        },
        {
          title: "Security",
          value: data.apiKeys,
          icon: <Key className="h-5 w-5" />,
          href: ROUTES.SETTINGS_API_KEYS,
        },
        {
          title: "Locales",
          value: localeCount,
          icon: <Languages className="h-5 w-5" />,
        },
      ];
      return figures.flatMap(({ value, ...figure }) =>
        value === undefined ? [] : [{ ...figure, value }]
      );
    }, [data, localeCount, collectionsLink, fieldGroupsLink, singlesLink]);

  return (
    <Card className="border-border bg-card/80 backdrop-blur-md rounded-lg overflow-hidden transition-all duration-500 hover:border-border">
      <CardHeader
        noBorder
        className="flex flex-row items-center justify-between space-y-0 px-8 pt-8 pb-4"
      >
        <div className="space-y-1">
          <CardTitle className="text-xs font-black uppercase tracking-[0.25em] text-muted-foreground">
            Resource Inventory
          </CardTitle>
          <div className="h-1 w-6 bg-primary/30 rounded-sm" />
        </div>
        {/* In the text colour: the primary token is a fill a brand may set
            to any colour, and small text drawn in it, on its own tint, can
            fall under AA. */}
        <Link
          href={ROUTES.SETTINGS}
          className="text-xs font-black uppercase tracking-[0.2em] text-foreground hover-unified transition-all flex items-center gap-2 px-4 py-2 rounded-md bg-primary/5 hover-unified"
        >
          Infrastructure <ChevronRight className="h-3 w-3" />
        </Link>
      </CardHeader>
      <CardContent className="px-6 pb-8">
        {isLoading ? (
          <LoadingSkeleton />
        ) : error ? (
          <div className="flex items-center justify-center gap-3 rounded-md border border-danger-border bg-danger-surface py-10 text-xs font-bold uppercase tracking-widest text-foreground">
            <AlertCircle
              aria-hidden="true"
              className="h-4 w-4 text-danger-text"
            />
            <span>Resource index synchronization failed</span>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-4">
            {stats.map(stat => (
              <StatsCard
                key={stat.title}
                variant="compact"
                title={stat.title}
                value={stat.value}
                icon={stat.icon}
                href={stat.href}
                className="rounded-lg bg-primary/5 border-border"
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
};
