/**
 * Who may consent to deleting data, asked at each place a consent is honoured: the judgement of a
 * run's deletions (`judgeDataLoss`), a lossy type change's clearing, and a repair's clearing of a
 * column, before anything is asked or deleted, whether the consent came by flag, by
 * `NEXTLY_ACCEPT_DATA_LOSS` or would come by a yes at a terminal.
 *
 * The host installs the check. The command line does, on a database on this machine, for a person
 * who is not a super-admin: it throws that refusal, which unwinds the run, releasing any lock it
 * holds, before the deletion. With none installed (a server's own run, a run as no one, a database
 * not on this machine) every consent is honoured as before.
 *
 * It imports nothing, so the command line's run state can clear it before a command loads.
 *
 * @module domains/schema/migrate/data-loss-consent-check
 * @experimental
 */

let installed: (() => void) | undefined;

/**
 * Installs `check`, run before any consent to delete data is honoured; `undefined` removes it.
 *
 * @experimental
 */
export function holdDataLossConsentTo(check: (() => void) | undefined): void {
  installed = check;
}

/**
 * Runs the installed check, which throws where this run may not consent to deleting data.
 *
 * @experimental
 */
export function assertMayConsentToDataLoss(): void {
  installed?.();
}
