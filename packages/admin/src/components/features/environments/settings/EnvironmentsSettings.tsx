"use client";

/**
 * Settings › Environments: which copy of the site this is, and what it does
 * differently so it can't reach real people by mistake, as the approved
 * screens draw it.
 *
 * - **This site:** the environment and where it came from, the site's label
 *   for it, the stamp, the stamp it was adopted from, whether it is held (the
 *   held banner's own words) and who may adopt a copy here;
 * - **Safety defaults in effect,** each one the site's config changed marked;
 * - **Test inbox** (staging): the one address every email goes to;
 * - **Webhooks from this staging site:** each webhook's "Send from this
 *   staging site", through the webhooks' own route and permission;
 * - **Held newsletters and scheduled sends,** off production, to release or
 *   discard.
 *
 * A reader who may not change settings sees the same page read-only. Colours
 * are tokens only, in light and dark: the environment's tag uses the info
 * (local) and warning (staging) tokens, and red is only ever "Held".
 *
 * @module components/features/environments/settings/EnvironmentsSettings
 */

import { Badge, Button, Input, Skeleton, Switch } from "@nextlyhq/ui";
import type React from "react";
import { useId, useState } from "react";

import { useSearchCheck } from "@admin/components/features/dashboard/use-search-check";
import { Lock, OctagonAlert } from "@admin/components/icons";
import { SectionErrorFallback } from "@admin/components/shared/error-fallbacks";
import { toast } from "@admin/components/ui";
import {
  useUpdateWebhook,
  useWebhooks,
} from "@admin/hooks/queries/useWebhooks";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import { UPDATE_SETTINGS } from "@admin/lib/permissions/system-policy";
import { cn } from "@admin/lib/utils";

import type { HeldEnvironment } from "../held-words";

import {
  adoptedFromRow,
  defaultRows,
  defaultsNote,
  environmentName,
  heldSendRows,
  releaseNote,
  sourceWords,
  stampRow,
  testInboxNote,
  whoMayRow,
  type EnvironmentSettings,
  type Words,
} from "./environments-settings-model";
import {
  useChangeTestInbox,
  useDecideHeldSend,
  useEnvironmentsSettings,
} from "./useEnvironmentsSettings";

/** A sentence, with each setting or command it names shown as code. */
function Said({ words }: { words: Words }): React.JSX.Element {
  return (
    <>
      {words.map((part, index) =>
        typeof part === "string" ? (
          part
        ) : (
          // The parts never reorder, so their place is their key.
          <code key={index} className="font-mono text-[0.92em]">
            {part.code}
          </code>
        )
      )}
    </>
  );
}

/** A quiet line under a value: where it came from, what it means. */
function Hint({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <span className="text-[12.5px] leading-normal text-muted-foreground">
      {children}
    </span>
  );
}

/** One section: its heading, and its card. */
function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const headingId = useId();
  return (
    // Spaced from what comes before it, except at the top of the page.
    <section aria-labelledby={headingId} className="mt-7 first:mt-0">
      <h2
        id={headingId}
        className="mb-2.5 text-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase"
      >
        {title}
      </h2>
      <div className="min-w-0 rounded-lg border border-border bg-card px-4 py-4 sm:px-6 sm:py-5">
        {children}
      </div>
    </section>
  );
}

/** One fact of a section: its name, then its value and hints. */
function Fact({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="grid grid-cols-1 items-start gap-x-6 gap-y-1 border-t border-border py-3.5 first:border-t-0 first:pt-0 last:pb-0 xl:grid-cols-[200px_minmax(0,1fr)]">
      <dt className="text-sm font-semibold text-foreground">{label}</dt>
      <dd className="m-0 grid min-w-0 justify-items-start gap-1 text-sm text-foreground">
        {children}
      </dd>
    </div>
  );
}

/** The tag's colours by environment: local blue, staging amber, live plain. */
const TAG_TONE: Readonly<Record<HeldEnvironment, string>> = {
  local: "border-info-border bg-info-surface text-info-text",
  staging: "border-warning-border bg-warning-surface text-warning-text",
  production: "border-border bg-card text-foreground",
};

/** The tag's dot, for the tinted environments. */
const TAG_DOT: Readonly<Record<HeldEnvironment, string | null>> = {
  local: "bg-info-solid",
  staging: "bg-warning-solid",
  production: null,
};

/**
 * The environment's tag: its name in its colour, and "HELD" beside it while
 * the site is held. Red is held's alone. A bad `NEXTLY_ENV` has no
 * environment, so its tag is plain.
 */
function EnvironmentTag({
  settings,
}: {
  settings: EnvironmentSettings;
}): React.JSX.Element {
  const none = settings.unknownValue !== null;
  const name = none ? "No environment" : environmentName(settings.environment);
  const held = settings.held !== null;
  const tone = none ? TAG_TONE.production : TAG_TONE[settings.environment];
  const dot = none ? null : TAG_DOT[settings.environment];
  return (
    <span
      role="img"
      aria-label={`Environment: ${name}${held ? ", held" : ""}`}
      className={cn(
        "inline-flex h-[22px] max-w-full min-w-0 items-center gap-1.5 rounded-md border px-[7px] text-xs font-semibold whitespace-nowrap",
        tone
      )}
    >
      {dot !== null && (
        <i
          aria-hidden="true"
          className={cn("size-[7px] flex-none rounded-full", dot)}
        />
      )}
      <span>{name}</span>
      {held && (
        <span className="inline-flex h-4 flex-none items-center rounded-[3px] bg-destructive-solid px-[5px] text-[10px] font-bold tracking-[0.08em] text-destructive-foreground">
          HELD
        </span>
      )}
    </span>
  );
}

/** This site: the environment, label, stamp, adoption, held, and who may adopt. */
function ThisSite({
  settings,
}: {
  settings: EnvironmentSettings;
}): React.JSX.Element {
  const stamp = stampRow(settings);
  const adopted = adoptedFromRow(settings);
  const who = whoMayRow(settings.environment);
  return (
    <Section title="This site">
      <dl className="m-0">
        <Fact label="Environment">
          <EnvironmentTag settings={settings} />
          <Hint>
            <Said words={sourceWords(settings)} />
          </Hint>
        </Fact>
        <Fact label="Label">
          {settings.label === null ? (
            <span className="text-muted-foreground">None</span>
          ) : (
            <span className="max-w-full break-words">{settings.label}</span>
          )}
          <Hint>
            This site&apos;s own name for its environment, from{" "}
            <code className="font-mono text-[0.92em]">
              admin.environment.label
            </code>{" "}
            in the config. The colour always comes from the environment.
          </Hint>
        </Fact>
        <Fact label="Stamp">
          <span>{stamp.value}</span>
          <Hint>{stamp.hint}</Hint>
        </Fact>
        {adopted !== null && (
          <Fact label="Adopted from">
            <span>{adopted.value}</span>
            <Hint>{adopted.hint}</Hint>
          </Fact>
        )}
        <Fact label="Held">
          {settings.held === null ? (
            <>
              <span>No</span>
              <Hint>The deploy and the stamp agree.</Hint>
            </>
          ) : (
            <>
              <Badge
                variant="destructive"
                className="h-[22px] rounded-md px-2 font-normal"
              >
                Held: nothing is sent
              </Badge>
              <Hint>
                <Said words={settings.held.sentence} />
              </Hint>
              <Hint>{settings.held.waiting}</Hint>
              {settings.held.notes.map(note => (
                <Hint key={note}>{note}</Hint>
              ))}
            </>
          )}
        </Fact>
        <Fact label="Who may copy and adopt">
          <span>{who.value}</span>
          <Hint>{who.hint}</Hint>
        </Fact>
      </dl>
    </Section>
  );
}

/** The safety defaults in effect. */
function SafetyDefaults({
  settings,
}: {
  settings: EnvironmentSettings;
}): React.JSX.Element {
  // Whether the site's pages ask search engines to stay away, asked of the
  // site itself as System health asks it, only where they should.
  const check = useSearchCheck(settings.defaults.search !== "normal");
  return (
    <Section title="Safety defaults in effect">
      <dl className="m-0">
        {defaultRows(settings, check).map(row => (
          <Fact key={row.label} label={row.label}>
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>{row.value}</span>
              {row.warning && (
                <Badge
                  variant="warning"
                  className="h-[22px] rounded-md px-2 font-normal"
                >
                  Warning
                </Badge>
              )}
              {row.changedFrom !== undefined && (
                <Badge
                  variant="info"
                  className="h-[22px] rounded-md px-2 font-normal"
                >
                  Changed in config
                </Badge>
              )}
            </span>
            {row.changedFrom !== undefined && <Hint>{row.changedFrom}</Hint>}
          </Fact>
        ))}
      </dl>
      <p className="mt-3.5 mb-0 text-[12.5px] leading-normal text-muted-foreground">
        {defaultsNote(settings.environment)}
      </p>
    </Section>
  );
}

/** The test inbox: the one address a staging site sends every email to. */
function TestInbox({
  settings,
  address,
  mayChange,
}: {
  settings: EnvironmentSettings;
  address: string | null;
  mayChange: boolean;
}): React.JSX.Element {
  const inputId = useId();
  const noteId = useId();
  const [value, setValue] = useState(address ?? "");
  const change = useChangeTestInbox();
  const save = (event: React.FormEvent) => {
    event.preventDefault();
    change.mutate(value, {
      onSuccess: answer => toast.success(answer.message),
      onError: error =>
        toast.error("The test inbox could not be saved", {
          description: apiErrorMessage(error, "Try again in a moment."),
        }),
    });
  };
  return (
    <Section title="Test inbox">
      <form className="grid max-w-[480px] gap-2" onSubmit={save}>
        <label htmlFor={inputId} className="text-sm font-semibold">
          Send every email to
        </label>
        <div className="flex gap-2">
          <Input
            id={inputId}
            type="email"
            autoComplete="off"
            value={value}
            onChange={event => setValue(event.target.value)}
            readOnly={!mayChange}
            aria-describedby={noteId}
            className="min-w-0 flex-1"
          />
          {mayChange && (
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={change.isPending}
            >
              Save
            </Button>
          )}
        </div>
        <p
          id={noteId}
          className="m-0 text-[12.5px] leading-normal text-muted-foreground"
        >
          {testInboxNote(settings)}
        </p>
      </form>
    </Section>
  );
}

/** Each webhook's "Send from this staging site", through the webhooks' own route. */
function StagingWebhooks({
  held,
}: {
  held: boolean;
}): React.JSX.Element | null {
  const { hasPermission } = useCurrentUserPermissions();
  const mayRead =
    hasPermission("read-webhooks") || hasPermission("update-webhooks");
  // The switch is a webhook's and a safety setting's both, so it asks both
  // permissions, as its route does.
  const mayChange =
    hasPermission("update-webhooks") && hasPermission(UPDATE_SETTINGS);
  const webhooksRead = useWebhooks({ enabled: mayRead });
  const webhooks = webhooksRead.data;
  const update = useUpdateWebhook();
  if (!mayRead) return null;
  const withSwitch = (webhooks ?? []).filter(
    webhook =>
      webhook.sendFromStaging !== null && webhook.sendFromStaging !== undefined
  );
  const flip = (id: string, on: boolean) => {
    update.mutate(
      { id, input: { sendFromStaging: on } },
      {
        onError: error =>
          toast.error("The switch could not be changed", {
            description: apiErrorMessage(error, "Try again in a moment."),
          }),
      }
    );
  };
  return (
    <Section title="Webhooks from this staging site">
      {held && (
        <div
          role="status"
          className="mb-3.5 flex items-start gap-3 rounded-md border border-danger-border bg-danger-surface px-4 py-3.5 text-sm"
        >
          <OctagonAlert
            aria-hidden="true"
            className="mt-0.5 size-4 flex-none text-danger-text"
          />
          <span className="leading-normal">
            While the site is held, no webhook is sent, whatever its switch
            says.
          </span>
        </div>
      )}
      {webhooksRead.isError ? (
        // A read that failed says so, with a way to ask again: the switches
        // are a safety setting, never left behind a load that will not end.
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-muted-foreground">
            The webhooks could not be loaded.{" "}
            {apiErrorMessage(webhooksRead.error, "Try again in a moment.")}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 rounded-md px-2.5 text-[12.5px]"
            onClick={() => void webhooksRead.refetch()}
          >
            Try again
          </Button>
        </div>
      ) : withSwitch.length === 0 ? (
        <p className="m-0 text-sm text-muted-foreground">
          {webhooks === undefined ? "Loading webhooks…" : "No webhooks yet."}
        </p>
      ) : (
        <ul className="m-0 list-none p-0">
          {withSwitch.map(webhook => (
            <StagingWebhookRow
              key={webhook.id}
              name={webhook.name}
              address={webhook.urlPrefix}
              on={webhook.sendFromStaging === true}
              disabled={!mayChange || held || update.isPending}
              onChange={on => flip(webhook.id, on)}
            />
          ))}
        </ul>
      )}
      <p className="mt-3.5 mb-0 text-[12.5px] leading-normal text-muted-foreground">
        Every webhook starts off on a staging site, even one copied from live
        with its webhooks on.
      </p>
    </Section>
  );
}

/** One webhook: its name and address, and its switch. */
function StagingWebhookRow({
  name,
  address,
  on,
  disabled,
  onChange,
}: {
  name: string;
  address: string;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}): React.JSX.Element {
  const nameId = useId();
  const labelId = useId();
  return (
    <li className="flex flex-wrap items-center gap-3 border-t border-border py-3 first:border-t-0 first:pt-0 last:pb-0 sm:flex-nowrap">
      <div className="min-w-0 flex-[1_1_100%] sm:flex-1">
        <b id={nameId} className="block font-medium">
          {name}
        </b>
        <span className="text-[12.5px] break-all text-muted-foreground">
          {address}
        </span>
      </div>
      <span
        id={labelId}
        className="text-[12.5px] whitespace-nowrap text-muted-foreground"
      >
        Send from this staging site
      </span>
      <Switch
        checked={on}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-labelledby={`${labelId} ${nameId}`}
      />
    </li>
  );
}

/** The held bulk and scheduled sends, to release or discard. */
function HeldSends({
  settings,
  mayChange,
}: {
  settings: EnvironmentSettings;
  mayChange: boolean;
}): React.JSX.Element {
  const decide = useDecideHeldSend();
  const rows = heldSendRows(settings, new Date());
  const held = settings.held !== null;
  const act = (id: string, action: "release" | "discard") => {
    decide.mutate(
      { id, action },
      {
        onSuccess: answer => toast.success(answer.message),
        onError: error =>
          toast.error(
            action === "release"
              ? "It could not be released"
              : "It could not be discarded",
            { description: apiErrorMessage(error, "Try again in a moment.") }
          ),
      }
    );
  };
  return (
    <Section title="Held newsletters and scheduled sends">
      {rows.length === 0 ? (
        <p className="m-0 text-[13px] text-muted-foreground">
          Nothing is held.
        </p>
      ) : (
        <>
          <ul className="m-0 list-none p-0">
            {rows.map(row => (
              <li
                key={row.id}
                className="flex flex-wrap items-center gap-3 border-t border-border py-3 first:border-t-0 first:pt-0 last:pb-0 sm:flex-nowrap"
              >
                <div className="min-w-0 flex-[1_1_100%] sm:flex-1">
                  <b className="block font-medium break-words">{row.title}</b>
                  <span className="text-[12.5px] text-muted-foreground">
                    {row.detail}
                  </span>
                </div>
                {mayChange && (
                  <div className="flex flex-none gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 rounded-md px-2.5 text-[12.5px]"
                      disabled={held || decide.isPending}
                      aria-label={`Release ${row.title}`}
                      onClick={() => act(row.id, "release")}
                    >
                      Release
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 rounded-md px-2.5 text-[12.5px]"
                      disabled={decide.isPending}
                      aria-label={`Discard ${row.title}`}
                      onClick={() => act(row.id, "discard")}
                    >
                      Discard
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-3.5 mb-0 text-[12.5px] leading-normal text-muted-foreground">
            {releaseNote(settings)}
          </p>
        </>
      )}
    </Section>
  );
}

/**
 * The page as drawn from what the server answered: the part a test renders
 * directly.
 */
export function EnvironmentsSettingsView({
  settings,
  mayChange,
}: {
  settings: EnvironmentSettings;
  mayChange: boolean;
}): React.JSX.Element {
  return (
    <div className="max-w-[896px]">
      {!mayChange && (
        <p className="mb-5 flex items-start gap-2.5 text-[13px] text-muted-foreground">
          <Lock aria-hidden="true" className="mt-0.5 size-4 flex-none" />
          You can see these settings. Only admins and super admins can change
          them.
        </p>
      )}
      <ThisSite settings={settings} />
      <SafetyDefaults settings={settings} />
      {settings.testInbox !== null && (
        <TestInbox
          // A new read from the server starts the field from what is stored.
          key={settings.testInbox.address ?? ""}
          settings={settings}
          address={settings.testInbox.address}
          mayChange={mayChange}
        />
      )}
      {/* Switched on one by one only where that is the webhook default. */}
      {settings.defaults.webhooks === "one-by-one" && (
        <StagingWebhooks held={settings.held !== null} />
      )}
      {settings.heldSends !== null && (
        <HeldSends settings={settings} mayChange={mayChange} />
      )}
    </div>
  );
}

/** Settings › Environments for the signed-in person. */
export function EnvironmentsSettings(): React.JSX.Element {
  const { data, error, isPending, refetch } = useEnvironmentsSettings();
  const { hasPermission } = useCurrentUserPermissions();
  if (error) {
    return (
      <SectionErrorFallback
        error={error}
        title="This site's environment could not be read"
        description={apiErrorMessage(error, "Try again in a moment.")}
        reset={() => {
          void refetch();
        }}
      />
    );
  }
  if (isPending) {
    return (
      <div
        className="max-w-[896px] space-y-3"
        aria-busy="true"
        aria-label="Loading"
      >
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (data === null || data === undefined) {
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        This version of the admin can&apos;t read this site&apos;s environment.
        Update the admin to the server&apos;s version.
      </p>
    );
  }
  return (
    <EnvironmentsSettingsView
      settings={data}
      mayChange={hasPermission(UPDATE_SETTINGS)}
    />
  );
}
