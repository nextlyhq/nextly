"use client";

import type React from "react";
import { useCallback, useState, useMemo } from "react";

import { Database } from "@admin/components/icons";
import { iconByName } from "@admin/components/icons/icon-by-name";
import { RailSearchButton } from "@admin/components/shared/command-palette/PaletteSearchButton";
import { SIDEBAR_NAVIGATION } from "@admin/constants/navigation";
import {
  useBranding,
  useBrandingStatus,
} from "@admin/context/providers/BrandingProvider";
import { useMediaContext } from "@admin/context/providers/MediaProvider";
import {
  NAV_COLLECTIONS_PARAMS,
  useCollections,
} from "@admin/hooks/queries/useCollections";
import {
  useContentMenuCollections,
  useContentMenuSingles,
} from "@admin/hooks/queries/useContentMenu";
import {
  NAV_SINGLES_PARAMS,
  useSingles,
} from "@admin/hooks/queries/useSingles";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { useRouter } from "@admin/hooks/useRouter";
import { useSettingsNav } from "@admin/hooks/useSettingsNav";
import { useSidebarNavigation } from "@admin/hooks/useSidebarNavigation";
import { contentAddressFrom } from "@admin/lib/content-address";
import {
  buildersEntry,
  filterCollectionItems,
  filterSingleItems,
  translationsFor,
} from "@admin/lib/permissions/authorization";
import { resolveCollectionPlacement } from "@admin/lib/plugins/collection-placement";
import { resolveVisibleMenuItems } from "@admin/lib/plugins/menu";
import { hasMainMenuPlace } from "@admin/lib/plugins/plugin-place";
import { pluginSettingsLinks } from "@admin/lib/plugins/plugin-settings-permission";
import { pluginSlug } from "@admin/lib/plugins/plugin-slug";
import { resolvePluginIcon } from "@admin/lib/plugins/resolve-plugin-icon";
import type { ApiCollection } from "@admin/types/entities";
import type { AdminCapabilities } from "@admin/types/permissions";

import { useSuppressedChrome } from "../ChromeSuppression";

import {
  CONTENT_RAIL_ID,
  contentSectionToOpen,
  panelSectionIds,
  railItemOf,
  sectionShown,
} from "./lib/content-rail";
import { hasCollectionsSection as hasCollectionsSectionHelper } from "./lib/has-collections-section";
import { hasPluginsSection } from "./lib/has-plugins-section";
import {
  hasSettingsSection as hasSettingsSectionHelper,
  settingsNavAccess,
} from "./lib/has-settings-section";
import { isPanelReleased, isSubSidebarCategory } from "./lib/has-sub-sidebar";
import {
  placeStandalonePlugins,
  standaloneEntryId,
} from "./lib/place-standalone-plugins";
import { placingInputs } from "./lib/placing-inputs";
import { KeepSidebarMenu } from "./lib/remembered-menu";
import { resolveItemHref as resolveItemHrefHelper } from "./lib/resolve-item-href";
import { resolveActiveSection } from "./lib/resolve-section";
import { resolveSettingsEntry } from "./lib/resolve-settings-landing";
import { resolveStandaloneLabel } from "./lib/resolve-standalone-label";
import { settingsOpenToEveryone } from "./lib/settings-nav";
import {
  railAnswersIn,
  railAnswersPending,
  settledRailItems,
} from "./lib/settled-rail";
import { standalonePluginCollections } from "./lib/standalone-plugin-collections";
import { withPanelCollections } from "./lib/standalone-plugin-landing";
import { standalonePluginsVisibleTo } from "./lib/standalone-plugins-visible-to";
import { RailAccount } from "./RailAccount";
import { RailColumn, RailEntry, RailGhostItems } from "./RailColumn";
import type {
  MainMenuCategory,
  MainMenuItem,
  RailItemId,
} from "./sidebar-types";
import { railMenuItems } from "./sidebar-types";
import { SubSidebarPanel } from "./SubSidebarPanel";
import { initialSidebarSection, useDrawerColumn } from "./use-drawer-column";

/** Whether each rail entry's section has something to show, keyed by entry id. */
type RailSections = Readonly<Record<string, boolean>>;

/**
 * Whether a rail entry's section has anything to show. An entry with no
 * section of its own (Dashboard, Releases) always has.
 */
function sectionHasContent(id: string, sections: RailSections): boolean {
  return sections[id] ?? true;
}

/** What each rail entry's section holds, as the rail's own answers give it. */
interface RailSectionAnswers {
  hasCollectionsSection: boolean;
  hasSinglesSection: boolean;
  pluginsSectionVisible: boolean;
  hasMediaSection: boolean;
  hasSettingsSection: boolean;
  hasBuildersSection: boolean;
  /** Whether Translations is for the reader (`mayUseTranslations`). */
  hasTranslationsSection: boolean;
}

/**
 * Whether each rail entry's section has anything to show, by the entry's id.
 * Six booleans, cheap enough to build on every render.
 */
function railSections(answers: RailSectionAnswers): RailSections {
  return {
    // Shown while either kind has something to list; the panel shows only the
    // kinds that do.
    [CONTENT_RAIL_ID]:
      answers.hasCollectionsSection || answers.hasSinglesSection,
    plugins: answers.pluginsSectionVisible,
    media: answers.hasMediaSection,
    settings: answers.hasSettingsSection,
    builders: answers.hasBuildersSection,
    // A site with two or more locales, and a reader who may update something
    // with translated fields: the page's work is theirs to do.
    translations: answers.hasTranslationsSection,
  };
}

/**
 * Whether a rail entry navigates (a link) rather than only opening its panel
 * (a button). On mobile a category normally stays put and opens the panel
 * instead of navigating. With the panel SUPPRESSED there is no panel to open,
 * so staying put would do nothing at all and the drawer would stop navigating:
 * the tap would only move a selection nobody can see.
 */
function railEntryNavigates(entry: {
  href: string;
  isMobile: boolean;
  opensPanel: boolean;
  panelReleased: boolean;
}): boolean {
  const staysOnPage =
    entry.isMobile && entry.opensPanel && !entry.panelReleased;
  return entry.href !== "#" && !staysOnPage;
}

/**
 * Whether the rail offers the Collections and Singles sections, decided by the Content menu's own
 * read, the one its panel draws: whole, and without the types declared internal. The general
 * lists still answer a plugin's internal collection or Single, so a reader who may read only that
 * one would otherwise get an entry that opens an empty panel. Each `…Loading` is what the rail
 * waits on for its entry: the general list (which the rest of the rail reads) and this read.
 */
function useContentSections(inputs: {
  capabilities: AdminCapabilities;
  contentAnswerPending: boolean;
  collectionsLoading: boolean;
  singlesLoading: boolean;
  placementOf: (collection: ApiCollection) => string | undefined;
  /**
   * Whether the reader may open a plugin menu item placed inside Collections,
   * or inside Singles, by the item's own permission. The section's panel is
   * the only menu that lists it, so it keeps the entry, as the section's own
   * types do; the place grants nothing.
   */
  pluginItems: { collections: boolean; singles: boolean };
}): {
  collections: boolean;
  singles: boolean;
  collectionsLoading: boolean;
  singlesLoading: boolean;
} {
  const collections = useContentMenuCollections();
  const singles = useContentMenuSingles();
  const listedCollections = useMemo(
    () => filterCollectionItems(collections.data ?? [], inputs.capabilities),
    [collections.data, inputs.capabilities]
  );
  const listedSingles = useMemo(
    () => filterSingleItems(singles.data ?? [], inputs.capabilities),
    [singles.data, inputs.capabilities]
  );
  return {
    collections:
      inputs.pluginItems.collections ||
      hasCollectionsSectionHelper(inputs.capabilities, {
        isPending: inputs.contentAnswerPending || collections.isLoading,
        isError: collections.isError,
        permittedCollections: listedCollections,
        placementOf: inputs.placementOf,
      }),
    singles:
      inputs.pluginItems.singles ||
      (inputs.capabilities.canViewCollections &&
        (inputs.contentAnswerPending ||
          singles.isLoading ||
          singles.isError ||
          listedSingles.some(single => !single.admin?.hidden))),
    collectionsLoading: inputs.collectionsLoading || collections.isLoading,
    singlesLoading: inputs.singlesLoading || singles.isLoading,
  };
}

/**
 * One of the sidebar's two columns, drawn where `drawn` holds: both off a
 * phone, one at a time in the phone's drawer (`useDrawerColumn`).
 */
function DrawerColumn({
  drawn,
  children,
}: {
  drawn: boolean;
  children: React.ReactNode;
}): React.JSX.Element | null {
  return drawn ? <>{children}</> : null;
}

interface DualSidebarProps {
  isMobile?: boolean;
  /**
   * The panel the phone's drawer opens on: Content's, where a trail's
   * "< Content" opened it; else the page's own section's, or the list of
   * entries where that section has no panel.
   */
  opensOn?: "content";
}

export function DualSidebar({
  isMobile,
  opensOn,
}: DualSidebarProps = {}): React.JSX.Element {
  const { pathname, route, isHydrated } = useRouter();
  const { isFolderTreeVisible } = useMediaContext();
  const {
    capabilities,
    permissions,
    hasPermission,
    isSuperAdmin,
    isLoading: isPermissionsLoading,
    error: permissionsError,
    content,
  } = useCurrentUserPermissions();
  const branding = useBranding();
  const settingsNav = useSettingsNav();
  const { isPending: isWorkspacePending } = useBrandingStatus();
  const showBuilder = branding?.showBuilder ?? true;
  // The Builders entry for this reader: whether it shows, and where it leads.
  const builders = buildersEntry(branding, hasPermission);
  const baseMenuItems = useMemo(
    () => railMenuItems({ shown: builders.shown, href: builders.href }),
    [builders.shown, builders.href]
  );

  // The plugins with an entry of their own in the main menu: placed there, or
  // with an item or page placed there on its own.
  const standalonePlugins = useMemo(
    () => (branding?.plugins ?? []).filter(hasMainMenuPlace),
    [branding?.plugins]
  );

  // Standalone plugins take their place in the rail by the anchor they declare.
  // The placement rule lives in `lib/` with the other rail decisions; what stays
  // here is the icon resolution, which needs this module's icon registry. EVERY
  // standalone plugin is placed, and the reader's access decides below whether
  // its entry shows: the rail then knows where an entry would go before the
  // answer that decides it arrives, so it can hold the entries after it back.
  const filteredMenuItems = useMemo(() => {
    return placeStandalonePlugins(baseMenuItems, standalonePlugins, {
      slugOf: pluginSlug,
      iconFor: plugin => {
        // A menu item stores an ElementType rendered as `<Icon className=… />`,
        // so this surface cannot show an image. It says so rather than
        // resolving an asset and discarding it, which would also discard the
        // lucide name a plugin declared alongside the asset for this surface.
        const resolved = resolvePluginIcon(plugin, {
          fallback: "Database",
          allowAsset: false,
        });
        return iconByName(resolved.name) ?? Database;
      },
    });
  }, [baseMenuItems, standalonePlugins]);

  // Fetch data for automatic navigation. The shared params keep these on the
  // cache entries the browser tab's title reads its labels from, so naming a
  // collection or Single in the tab costs no request of its own.
  const { data: collectionsData, isLoading: isCollectionsLoading } =
    useCollections(NAV_COLLECTIONS_PARAMS);

  const { isLoading: isSinglesLoading } = useSingles(NAV_SINGLES_PARAMS);

  // What a standalone plugin's entry needs to know of the reader: the
  // collections its panel lists, the answer about them, and the slugs that
  // gate its items and pages. One reader for the entry's visibility, its
  // address and its panel, so the three agree.
  const standaloneReader = useMemo(
    () => ({
      collections: collectionsData?.items ?? [],
      capabilities,
      can: hasPermission,
    }),
    [collectionsData?.items, capabilities, hasPermission]
  );

  // A plugin's own entry shows where it opens something for the reader.
  const visibleStandalonePlugins = useMemo(
    () => standalonePluginsVisibleTo(standalonePlugins, standaloneReader),
    [standalonePlugins, standaloneReader]
  );

  const visibleStandaloneIds = useMemo(
    () =>
      new Set<string>(
        visibleStandalonePlugins.map(p => standaloneEntryId(pluginSlug(p.name)))
      ),
    [visibleStandalonePlugins]
  );

  const pluginMetadata = branding?.plugins;

  // Bound to this render's metadata rather than reimplemented: the rail's
  // visibility and the panel's contents must agree about where a collection
  // belongs, and two implementations of that would let the rail offer a
  // section whose destinations have all moved elsewhere.
  const getCollectionPlacement = useMemo(() => {
    return (collection: ApiCollection): string | undefined =>
      resolveCollectionPlacement(collection.name, pluginMetadata);
  }, [pluginMetadata]);

  const hasPermissionDataPending =
    !isHydrated ||
    isPermissionsLoading ||
    (!!permissionsError && permissions.length === 0);
  // The content sections are decided by the server's answer about collections
  // and Singles alone, so they wait on that answer and not on the permission
  // list: a list that failed would otherwise keep them pending for good.
  const contentAnswerPending = !isHydrated || content.isLoading;

  const contentSections = useContentSections({
    pluginItems: {
      collections:
        resolveVisibleMenuItems(branding?.plugins, hasPermission, "collections")
          .length > 0,
      singles:
        resolveVisibleMenuItems(branding?.plugins, hasPermission, "singles")
          .length > 0,
    },
    capabilities,
    contentAnswerPending,
    collectionsLoading: isCollectionsLoading,
    singlesLoading: isSinglesLoading,
    placementOf: getCollectionPlacement,
  });
  const hasCollectionsSection = contentSections.collections;
  const hasSinglesSection = contentSections.singles;

  // Shown while the grants are still resolving, like the rest of the rail. The
  // alternative flashes: an entry appearing a moment after the page settles
  // reads as the UI changing its mind, and the media route refuses on its own.
  const hasMediaSection = hasPermissionDataPending
    ? true
    : capabilities.canViewMedia;
  // The answers every Settings gate is asked, built once for the rail's
  // entry and the panel alike.
  const navAccess = settingsNavAccess(hasPermission, isSuperAdmin);
  // The plugin menu items placed inside Settings or Users that this reader
  // may open, which the Settings panel alone lists: without the entry, an
  // item a plugin placed there for them would have no way to it.
  const settingsPluginItems = [
    ...resolveVisibleMenuItems(branding?.plugins, hasPermission, "settings"),
    ...resolveVisibleMenuItems(branding?.plugins, hasPermission, "users"),
  ];
  const coreSettingsReachable = hasSettingsSectionHelper(capabilities, {
    isPending: hasPermissionDataPending,
    hasPermission,
  });
  // Where the Settings entry leads, and whether a plugin's item or a page a
  // plugin hosts in Settings is a way in through it for this reader.
  const settingsEntry = resolveSettingsEntry({
    access: navAccess,
    nav: settingsNav,
    coreReachable: coreSettingsReachable,
    pluginItems: settingsPluginItems,
  });
  const hasSettingsSection = hasSettingsSectionHelper(capabilities, {
    isPending: hasPermissionDataPending,
    hasPermission,
    hasPluginItem: settingsEntry.pluginReachable,
    openToEveryone: settingsOpenToEveryone(settingsNav),
  });
  const hasBuildersSection = builders.shown;

  const pluginsSectionVisible = hasPluginsSection(capabilities, {
    // A plugin settings page a role of the plugin's own may open, which only
    // this panel links to: the panel's own function, so the rail shows the
    // entry exactly when the panel draws the link.
    hasReachablePluginSettings:
      pluginSettingsLinks(branding?.plugins, {
        canManageSettings: capabilities.canManageSettings,
        hasPermission,
      }).length > 0,
  });

  // Whether an entry shows, with an answer still loading read as "shown" for
  // the entries that say so below. The panel and the routes read this; what the
  // rail DRAWS is held to the entries already decided (`rail.items`).
  const sections = railSections({
    hasCollectionsSection,
    hasSinglesSection,
    pluginsSectionVisible,
    hasMediaSection,
    hasSettingsSection,
    hasBuildersSection,
    hasTranslationsSection: translationsFor(branding),
  });

  const isMenuItemShown = useCallback(
    (item: MainMenuItem): boolean => {
      // A slug declared on the entry is a hard gate, ahead of the per-section
      // cases below: those decide whether a section has anything to SHOW,
      // which is a different question from whether the reader may see it.
      //
      // While the grants are still loading the entry is shown, matching Media
      // and Settings. The alternative flashes the rail — an item appearing a
      // moment after the page settles reads as the UI changing its mind, and
      // the destination refuses on its own anyway.
      if (item.requiredPermission && !hasPermissionDataPending) {
        // A LIST is any-of, matching the canonical declaration: that is how an
        // umbrella permission is written, and treating it as all-of would hide
        // a section from someone holding one of the grants that reaches it.
        const needed = Array.isArray(item.requiredPermission)
          ? item.requiredPermission
          : [item.requiredPermission];
        if (!needed.some(slug => hasPermission(slug))) return false;
      }
      // A plugin's own entry shows by the access its plugin asks for.
      if (item.id.startsWith("standalone-")) {
        return visibleStandaloneIds.has(item.id);
      }
      return sectionHasContent(item.id, sections);
    },
    [visibleStandaloneIds, hasPermission, hasPermissionDataPending, sections]
  );

  const visibleMenuItems = useMemo(
    () => filteredMenuItems.filter(isMenuItemShown),
    [filteredMenuItems, isMenuItemShown]
  );

  // What the rail draws: the entries shown, up to the first one whose answer
  // has not arrived. An entry arriving later then lands below every entry
  // already drawn instead of pushing them down. And whether every answer is
  // in, which the rail marks for a reader of the page.
  const rail = useMemo(() => {
    const pending = railAnswersPending({
      workspacePending: isWorkspacePending,
      hydrated: isHydrated,
      permissionsLoading: isPermissionsLoading,
      contentAnswerPending,
      collectionsLoading: contentSections.collectionsLoading,
      singlesLoading: contentSections.singlesLoading,
    });
    return {
      items: settledRailItems(filteredMenuItems, isMenuItemShown, pending),
      settled: railAnswersIn(pending),
    };
  }, [
    filteredMenuItems,
    isMenuItemShown,
    isWorkspacePending,
    isHydrated,
    isPermissionsLoading,
    contentAnswerPending,
    contentSections.collectionsLoading,
    contentSections.singlesLoading,
  ]);

  // What the page is placed by until every answer is in, so that its panel
  // never closes and opens again meanwhile.
  const placing = placingInputs({
    pending: {
      site: isWorkspacePending,
      collections: isCollectionsLoading,
      // A permissions request that failed is an answer, as it is for the rail:
      // a plugin it leaves hidden must not hold the page for good.
      access: !isHydrated || isPermissionsLoading || contentAnswerPending,
    },
    plugins: standalonePlugins,
    visiblePlugins: visibleStandalonePlugins,
    collections: collectionsData?.items,
  });
  const activeCategory = useMemo(
    () =>
      resolveActiveSection({
        pathname,
        from: route?.searchParams?.from,
        collections: placing.collections,
        getCollectionPlacement,
        standalonePlugins: placing.standalonePlugins,
        showBuilder,
      }) ?? "dashboard",
    [
      pathname,
      placing.collections,
      getCollectionPlacement,
      placing.standalonePlugins,
      route,
      showBuilder,
    ]
  );

  // Content's own part where the drawer was opened on Content; else the
  // route's section (`initialSidebarSection`).
  const mobile = Boolean(isMobile);
  const [selectedMain, setSelectedMain] = useState<MainMenuCategory>(() =>
    initialSidebarSection(
      activeCategory,
      { isMobile: mobile, opensOn },
      { collections: hasCollectionsSection, singles: hasSinglesSection }
    )
  );
  // Which content kinds the reader can see now, read by every content decision
  // below so none can answer from a different pair.
  const contentAvailable = {
    collections: hasCollectionsSection,
    singles: hasSinglesSection,
  };
  // What the sidebar shows for the selection, which may give way to the other
  // content kind once the lists settle.
  const shownMain = sectionShown(selectedMain, contentAvailable);

  const [pluginSearch, setPluginSearch] = useState("");

  /**
   * Open a rail item's panel. Content opens on the part already showing, or
   * on Collections, or on Singles when the reader has no collections to list.
   */
  const selectRailItem = (id: RailItemId) => {
    if (id !== CONTENT_RAIL_ID) {
      setSelectedMain(id);
      return;
    }
    setSelectedMain(contentSectionToOpen(selectedMain, contentAvailable));
  };

  // Follows the route: a navigation selects the section it lands in. Adjusted during render
  // rather than in an effect, since an effect runs after the paint, so the page arrived at was
  // first drawn beside the previous section's panel, and the whole content area moved as that
  // panel closed a frame later.
  const [routedCategory, setRoutedCategory] = useState(activeCategory);
  if (routedCategory !== activeCategory) {
    setRoutedCategory(activeCategory);
    setSelectedMain(activeCategory);
  }

  const { isActive } = useSidebarNavigation(SIDEBAR_NAVIGATION, pathname);

  const suppressedChrome = useSuppressedChrome();

  const hasSubSidebarCategory = (id: string) =>
    isSubSidebarCategory(id, isFolderTreeVisible);

  // The sections the panel draws, read by the panel and by the drawer alike.
  const panelIds = panelSectionIds(
    visibleMenuItems.map(item => item.id),
    contentAvailable
  );

  // Which of the rail and the panel are drawn: on a phone, the drawer's one
  // column (`useDrawerColumn`); elsewhere both.
  const drawer = useDrawerColumn({
    isMobile: mobile,
    shownMain,
    panelIds,
    isFolderTreeVisible,
    suppressed: suppressedChrome,
  });
  // Whether a page took the panel's width back, which never holds in the
  // phone's drawer.
  const panelReleased = isPanelReleased(suppressedChrome, mobile);

  // The Settings icon lands on the first subpage the user can actually OPEN,
  // read off the panel's own table (`resolveSettingsEntry`); the Settings
  // crumb of the pages inside the panel asks the same table
  // (`useSettingsLanding`), so the two cannot disagree.
  const settingsHref = settingsEntry.href;

  // The panel's title, on a Single's page, names that Single as the one being
  // left: Content may otherwise open that same Single, its reader's last list.
  const contentTitleHref = contentAddressFrom(pathname);

  const resolveItemHref = (item: MainMenuItem): string =>
    resolveItemHrefHelper(
      item,
      visibleStandalonePlugins,
      // The panel's own inputs, so a rail item opens what its panel lists.
      standaloneReader,
      settingsHref,
      capabilities.canManageSettings
    );

  // Resolve collections for the active standalone plugin section, by the same
  // function its rail item's landing reads, so the two agree on the first.
  const pluginCollectionsForSection = useMemo(() => {
    if (!selectedMain.startsWith("standalone-")) return [];
    const slug = selectedMain.replace("standalone-", "");
    const sp = visibleStandalonePlugins.find(p => pluginSlug(p.name) === slug);
    if (!sp) return [];
    return standalonePluginCollections(
      withPanelCollections(sp),
      collectionsData?.items ?? [],
      capabilities
    );
  }, [
    selectedMain,
    visibleStandalonePlugins,
    collectionsData?.items,
    capabilities,
  ]);

  // Resolve the label for the active standalone plugin
  const standaloneLabel = useMemo(
    () =>
      resolveStandaloneLabel(
        selectedMain,
        visibleStandalonePlugins,
        pluginSlug
      ),
    [selectedMain, visibleStandalonePlugins]
  );

  return (
    <div className="flex h-full overflow-hidden">
      {/* The navigation as this reader sees it, kept on the device once every
          answer the rail draws from is in, so the next fresh tab draws it
          before the server answers. */}
      <KeepSidebarMenu
        settled={rail.settled}
        items={rail.items}
        hrefOf={resolveItemHref}
        standalonePlugins={visibleStandalonePlugins}
        parts={contentAvailable}
      />
      {/* 1. Icon Sidebar (Main Menu); on a phone, the list of entries by name,
          in the drawer's one column while no panel is shown. */}
      <DrawerColumn drawn={drawer.railDrawn}>
        <RailColumn
          named={mobile}
          settled={rail.settled}
          // The rail's foot: the reader's Inbox and account menu, the same on
          // every page.
          foot={
            <RailAccount
              placement={mobile ? "drawer" : "rail"}
              className="mt-4 shrink-0"
            />
          }
          search={<RailSearchButton />}
        >
          {rail.items.map(item => {
            const href = resolveItemHref(item);
            return (
              <RailEntry
                key={item.id}
                named={mobile}
                label={item.label}
                icon={item.icon}
                href={href}
                selected={railItemOf(shownMain) === item.id}
                asLink={railEntryNavigates({
                  href,
                  isMobile: mobile,
                  opensPanel: hasSubSidebarCategory(item.id),
                  panelReleased,
                })}
                onSelect={() => {
                  selectRailItem(item.id);
                  // On a phone, the chosen entry's panel takes the list's place.
                  drawer.showPanel();
                }}
              />
            );
          })}
          {/* While the answers that decide the rest are out, neutral shapes
            hold their places, so the rail never reads as empty; the entries
            replace them where they stand. */}
          {rail.settled ? null : (
            <RailGhostItems
              from={rail.items.length}
              count={filteredMenuItems.length - rail.items.length}
            />
          )}
        </RailColumn>
      </DrawerColumn>

      {/* 2. Sub Sidebar (Detail Menu); on a phone, only while it is the
          drawer's one column, with its way back to the list. */}
      <DrawerColumn drawn={drawer.panelDrawn}>
        <SubSidebarPanel
          isMobile={mobile}
          {...drawer.backProps}
          selectedMain={shownMain}
          // Nor before the site's plugins and the collections are known, which
          // decide whether the page is in a plugin's own panel instead: until
          // then a reader of nothing but that plugin's would have no content.
          contentAnswered={content.hasAnswer && placing.known}
          contentTitleHref={contentTitleHref}
          visibleMenuItemIds={panelIds}
          isFolderTreeVisible={isFolderTreeVisible}
          standaloneLabel={standaloneLabel}
          content={{
            selectedMain: shownMain,
            standaloneLabel,
            hasCollectionsSection,
            hasSinglesSection,
            pluginSearch,
            onPluginSearchChange: setPluginSearch,
            isActive,
            hasPermission,
            navAccess,
            pluginCollectionsForSection,
            showBuilder,
          }}
        />
      </DrawerColumn>
    </div>
  );
}
