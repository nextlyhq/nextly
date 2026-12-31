"use client";

/**
 * Settings › AI › Access, "Who may connect AI apps": people with a built-in
 * role, people with a role that is ticked, or super admins alone. For whoever
 * manages AI access; the server tells nobody else.
 *
 * Built-in roles and Super admins only are saved as they are chosen. Chosen
 * roles opens the site's roles and is saved by its button, all ticks at once,
 * since each change is emailed to every owner. Until then the page says that it
 * isn't saved, and what is in force stays in force.
 *
 * The ticks start with who may connect now, so opening them and saving widens
 * nothing: the built-in roles where those may, and none where only super admins
 * do or the setting can't be read. A role made since is unticked and named as
 * left out, as Nextly can't tell a role for staff from one for customers.
 *
 * @module components/features/ai-access/WhoMayConnect
 */
import { Button, Checkbox, FieldRow } from "@nextlyhq/ui";
import {
  AI_APP_CONNECTORS_DEFAULT,
  AI_APP_CONNECTORS_LABELS,
} from "nextly/ai-contract";
import { useId, useRef, useState, type JSX } from "react";

import { toast } from "@admin/components/ui/toaster";
import {
  useChangeWhoMayConnect,
  useWhoMayConnect,
  useWhoMayConnectVersion,
} from "@admin/hooks/queries/useAIAccess";
import { apiErrorMessage, isApiError } from "@admin/lib/api/parseApiError";
import type {
  ConnectingRole,
  WhoMayConnect as Who,
  WhoMayConnectChoice,
  WhoMayConnectView,
} from "@admin/services/aiAccessApi";

import * as AI_ACCESS_WORDS from "./ai-access-words";
import { SettingChoices } from "./SettingChoices";
import * as WHO_MAY_CONNECT_WORDS from "./who-may-connect-words";

const QUIET = "text-xs leading-relaxed text-muted-foreground";

/** The choices, in the order they are shown: from the widest rule to the narrowest. */
const CHOICES = ["default", "chosen", "super-admins"] as const satisfies Who[];

export function WhoMayConnect(): JSX.Element {
  const setting = useWhoMayConnect();
  const labelId = useId();
  return (
    <FieldRow
      aside={
        <>
          <span id={labelId} className="text-sm font-semibold text-foreground">
            {WHO_MAY_CONNECT_WORDS.label}
          </span>
          <span className={`mt-0.5 ${QUIET}`}>
            {WHO_MAY_CONNECT_WORDS.scope} {AI_ACCESS_WORDS.told}
          </span>
        </>
      }
    >
      {setting.isError ? (
        // Above what was read before, not in its place: ticks that aren't
        // saved yet are kept there.
        <div role="alert" className="mb-3 flex flex-col items-start gap-3">
          <p className="text-sm text-destructive">
            {WHO_MAY_CONNECT_WORDS.loadFailed}
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => void setting.refetch()}
          >
            {AI_ACCESS_WORDS.retry}
          </Button>
        </div>
      ) : null}
      {setting.data !== undefined ? (
        <Control view={setting.data} labelledBy={labelId} />
      ) : setting.isError ? null : (
        <p role="status" className="text-sm text-muted-foreground">
          {WHO_MAY_CONNECT_WORDS.loading}
        </p>
      )}
    </FieldRow>
  );
}

/**
 * Whether what the page says of a failed change names what is in force: one
 * overtaken by somebody else's, or one whose answer was lost.
 */
const tellsWhatIsInForce = (error: Error): boolean =>
  !isApiError(error) || error.status === 409 || error.status >= 500;

/**
 * What became of the last change, once the setting has been read again. One
 * whose answer was lost may have been made, which only the version tells, so
 * the page then names what is in force and claims neither.
 */
function refusalOf(
  error: Error,
  seen: string | null,
  { choice, version }: WhoMayConnectView
): string {
  if (isApiError(error) && error.status === 409) {
    return choice === null
      ? WHO_MAY_CONNECT_WORDS.overtakenUnread
      : WHO_MAY_CONNECT_WORDS.overtaken(choice.who);
  }
  if (tellsWhatIsInForce(error) && version !== seen && choice !== null) {
    return WHO_MAY_CONNECT_WORDS.unconfirmed(choice.who);
  }
  return `${AI_ACCESS_WORDS.notSaved} ${apiErrorMessage(error, "Try again in a moment.")}`;
}

/** Ticks not saved yet, and the version of the setting they were made from. */
interface Ticked {
  readonly roleIds: ReadonlySet<string>;
  readonly from: string | null;
}

/** The roles whose people may connect now: what the ticks start with. */
function rolesInForce({ choice, roles }: WhoMayConnectView): string[] {
  if (choice?.who === "chosen") return choice.roleIds;
  if (choice?.who !== "default") return [];
  return roles
    .filter(role =>
      AI_APP_CONNECTORS_DEFAULT.letsIn({ isSystem: role.builtIn })
    )
    .map(role => role.id);
}

/** The choices, saved as they are made, and the ticks, saved together. */
function Control({
  view,
  labelledBy,
}: {
  view: WhoMayConnectView;
  labelledBy: string;
}): JSX.Element {
  const { choice, version, roles } = view;
  const change = useChangeWhoMayConnect();
  // The ticks as the person has set them, until they are saved or given up:
  // kept through a refused change and a new read. They keep the version they
  // were made from too, so a change somebody else made since is refused by the
  // server, whatever has been read meanwhile, until the page has told of it.
  const [ticked, setTicked] = useState<Ticked | null>(null);
  const versionNow = useWhoMayConnectVersion();
  const [asksForOne, setAsksForOne] = useState(false);
  // Held from the choice itself: the mutation says it is pending only on the
  // next render, by when a second click could have sent a second change.
  const saving = useRef(false);
  const chosenRadio = useRef<HTMLButtonElement>(null);
  const errorId = useId();
  const footId = useId();

  const saved = choice?.who === "chosen" ? choice.roleIds : null;
  const ticks = ticked?.roleIds ?? (saved === null ? null : new Set(saved));
  // Only roles the site still has: one deleted since is nobody's.
  const chosen = roles.filter(role => ticks?.has(role.id)).map(role => role.id);
  const isUnsaved =
    ticked !== null &&
    (saved === null ||
      chosen.length !== saved.length ||
      !chosen.every(id => saved.includes(id)));

  function save(to: WhoMayConnectChoice): void {
    if (saving.current) return;
    saving.current = true;
    change.mutate(
      { version: ticked === null ? version : ticked.from, to },
      {
        onError: error => {
          const from = versionNow();
          if (from === undefined || !tellsWhatIsInForce(error)) return;
          setTicked(held => held && { ...held, from });
        },
        onSuccess: () => {
          setTicked(null);
          // The button goes once its ticks are saved, so what it belongs to
          // takes the focus it had.
          if (to.who === "chosen") chosenRadio.current?.focus();
          toast.success(WHO_MAY_CONNECT_WORDS.saved(to.who), {
            description: WHO_MAY_CONNECT_WORDS.savedMore,
          });
        },
        onSettled: () => {
          saving.current = false;
        },
      }
    );
  }

  function choose(who: Who): void {
    if (saving.current) return;
    setAsksForOne(false);
    change.reset();
    if (who === "chosen") {
      setTicked({ roleIds: new Set(rolesInForce(view)), from: version });
    } else if (who === choice?.who) {
      // Back to what is in force: the ticks are given up, and nothing is sent.
      setTicked(null);
    } else {
      save({ who });
    }
  }

  function tick(id: string): void {
    // Not part of what is being saved, it would be lost once that is.
    if (saving.current) return;
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    setAsksForOne(false);
    setTicked({ roleIds: next, from: ticked === null ? version : ticked.from });
  }

  function saveRoles(): void {
    if (chosen.length === 0) setAsksForOne(true);
    else save({ who: "chosen", roleIds: chosen });
  }

  // Shown as asked while the change is on its way.
  const asked = change.isPending ? change.variables.to.who : null;
  const shown = asked ?? (ticked === null ? (choice?.who ?? null) : "chosen");
  const builtIn = roles.filter(role => role.builtIn).map(role => role.name);
  return (
    <div className="flex flex-col gap-2">
      <SettingChoices
        choices={CHOICES.map(who => ({
          value: who,
          name: AI_APP_CONNECTORS_LABELS[who],
          line: WHO_MAY_CONNECT_WORDS.line(who, builtIn),
          ...(who === "chosen"
            ? {
                radioRef: chosenRadio,
                after:
                  shown === "chosen" ? (
                    <Roles
                      roles={roles}
                      chosen={chosen}
                      onTick={tick}
                      saving={change.isPending}
                      wasAskedForOne={asksForOne}
                      onSave={isUnsaved ? saveRoles : null}
                    />
                  ) : null,
              }
            : {}),
        }))}
        value={shown}
        saving={change.isPending}
        onChoose={choose}
        labelledBy={labelledBy}
        describedBy={[change.isError ? errorId : undefined, footId]}
        keys={WHO_MAY_CONNECT_WORDS.keys}
      />
      {change.isError ? (
        <p id={errorId} role="alert" className="text-xs text-danger-text">
          {refusalOf(change.error, change.variables.version, view)}
        </p>
      ) : null}
      <div id={footId}>
        {isUnsaved || change.isPending ? null : <InForce view={view} />}
      </div>
    </div>
  );
}

/** Whom the choice in force leaves out, and what that means for them. */
function InForce({
  view: { choice, leftOut },
}: {
  view: WhoMayConnectView;
}): JSX.Element {
  if (choice === null) {
    return (
      <p className="text-xs leading-relaxed text-danger-text">
        {WHO_MAY_CONNECT_WORDS.unreadable}
      </p>
    );
  }
  if (choice.who === "super-admins") {
    return <p className={QUIET}>{WHO_MAY_CONNECT_WORDS.appsStop}</p>;
  }
  return (
    <p className={`${QUIET} [overflow-wrap:anywhere]`}>
      {leftOut.length === 0 ? null : (
        <>
          <strong className="font-semibold text-foreground">
            {WHO_MAY_CONNECT_WORDS.leftOut(leftOut.map(role => role.name))}
          </strong>{" "}
          {WHO_MAY_CONNECT_WORDS.leftOutMeans(choice.who, leftOut.length)}{" "}
          {WHO_MAY_CONNECT_WORDS.appsStop}{" "}
        </>
      )}
      {WHO_MAY_CONNECT_WORDS.superAdminsAlways}
    </p>
  );
}

/** The site's roles with a tick each, and the button that saves them. */
function Roles({
  roles,
  chosen,
  onTick,
  saving,
  wasAskedForOne,
  onSave,
}: {
  roles: WhoMayConnectView["roles"];
  chosen: readonly string[];
  onTick: (id: string) => void;
  /** Whether the ticks are on their way: they stay as they were sent. */
  saving: boolean;
  /** Whether it was to be saved with nothing ticked. */
  wasAskedForOne: boolean;
  /** Null while there is nothing to save. */
  onSave: (() => void) | null;
}): JSX.Element {
  const tickOneId = useId();
  const customersId = useId();
  const isEmpty = chosen.length === 0;
  const builtIn = roles.filter(role => role.builtIn);
  const own = roles.filter(role => !role.builtIn);
  return (
    <div className="grid gap-3 rounded-lg border border-border p-3">
      {builtIn.length === 0 ? null : (
        <RoleTicks
          title={WHO_MAY_CONNECT_WORDS.builtInRoles}
          roles={builtIn}
          chosen={chosen}
          onTick={onTick}
          saving={saving}
        />
      )}
      {own.length === 0 ? null : (
        <RoleTicks
          title={WHO_MAY_CONNECT_WORDS.ownRoles}
          roles={own}
          chosen={chosen}
          onTick={onTick}
          saving={saving}
          describedBy={customersId}
        >
          <p id={customersId} className={QUIET}>
            {WHO_MAY_CONNECT_WORDS.customers}
          </p>
        </RoleTicks>
      )}
      {isEmpty ? (
        <p
          // Drawn anew once it was to be saved so, and then said aloud; before
          // that it stands there as the rest of the page does.
          key={wasAskedForOne ? "asked" : "said"}
          id={tickOneId}
          role={wasAskedForOne ? "alert" : undefined}
          className={`text-xs ${wasAskedForOne ? "text-danger-text" : "text-foreground"}`}
        >
          {WHO_MAY_CONNECT_WORDS.tickOne}
        </p>
      ) : null}
      {onSave === null ? null : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-describedby={isEmpty ? tickOneId : undefined}
            onClick={onSave}
          >
            {WHO_MAY_CONNECT_WORDS.save}
          </Button>
          <span className={QUIET}>{WHO_MAY_CONNECT_WORDS.notSavedYet}</span>
        </div>
      )}
    </div>
  );
}

function RoleTicks({
  title,
  roles,
  chosen,
  onTick,
  saving,
  describedBy,
  children,
}: {
  title: string;
  roles: readonly ConnectingRole[];
  chosen: readonly string[];
  onTick: (id: string) => void;
  saving: boolean;
  describedBy?: string;
  children?: JSX.Element;
}): JSX.Element {
  return (
    <fieldset
      aria-describedby={describedBy}
      className="m-0 grid min-w-0 gap-1 border-0 p-0"
    >
      <legend className="mb-1 p-0 text-xs font-semibold text-foreground">
        {title}
      </legend>
      {roles.map(role => (
        <label
          key={role.id}
          className="flex min-h-7 cursor-pointer items-center gap-2.5 text-sm text-foreground"
        >
          <Checkbox
            checked={chosen.includes(role.id)}
            disabled={saving}
            onCheckedChange={() => onTick(role.id)}
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">{role.name}</span>
        </label>
      ))}
      {children}
    </fieldset>
  );
}
