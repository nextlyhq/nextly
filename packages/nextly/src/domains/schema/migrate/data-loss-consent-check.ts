/**
 * Who may consent to deleting data, asked at each place a consent is honoured: the judgement of a
 * run's deletions (`judgeDataLoss`), a lossy type change's clearing, and a repair's clearing of a
 * column, wherever a consent given by flag or `NEXTLY_ACCEPT_DATA_LOSS` covers a deletion or a
 * question is about to be asked, before anything is asked or deleted. A run with no consent and
 * nobody to ask honours none, and is not asked.
 *
 * The host installs the check. The command line does, on a database on this machine, for a person
 * who is not a super-admin: it throws that refusal, which unwinds the run, releasing any lock it
 * holds, before the deletion. With none installed (a server's own run, a run as no one, a database
 * not on this machine) every consent is honoured as before. A consent honoured before any check is
 * installed is remembered (`dataLossConsentHonoured`), so a command that judges its deletions
 * before it connects is refused where its person is settled, before its first query.
 *
 * It imports nothing, so the command line's run state can clear it before a command loads.
 *
 * @module domains/schema/migrate/data-loss-consent-check
 * @experimental
 */

let installed: (() => void) | undefined;
let honoured = false;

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
  honoured = true;
  installed?.();
}

/**
 * Whether this run has honoured a consent to delete data (`assertMayConsentToDataLoss`), with or
 * without a check installed then.
 *
 * @experimental
 */
export function dataLossConsentHonoured(): boolean {
  return honoured;
}

/**
 * Forgets the check and any consent honoured, for a new run.
 *
 * @experimental
 */
export function forgetDataLossConsent(): void {
  installed = undefined;
  honoured = false;
}
