/**
 * Scheduling one document, as the editor offers it without React: the
 * action's id and words, and when "Schedule…" is usable. The dialog's own
 * rules are in `schedule-dialog`, loaded only with the dialog.
 *
 * Scheduling in Nextly is a release. A document scheduled from its editor
 * goes into a release holding only it, at the chosen time, so the same
 * scheduler runs it and the same banner and list show it as any release.
 *
 * @module components/features/releases/schedule-publish
 */

/** The action's id in the editor's action model. */
export const SCHEDULE_PUBLISH_ACTION_ID = "schedule-publish";

/** What the action says: it opens a dialog, so it ends in an ellipsis. */
export const SCHEDULE_PUBLISH_LABEL = "Schedule…";

/**
 * Why scheduling is refused for THIS person and document, or undefined when
 * it is not.
 *
 * Order matters: the reason someone could act on last. Permission over the
 * document comes first, since switching language would not help a person who
 * may neither publish nor unpublish it. A person who may not create releases
 * is offered nothing at all (`useScheduleDocumentAction`).
 */
export function schedulePublishRefusal(facts: {
  /**
   * A request to schedule this document is still out. Asked first: a second
   * would make a second release for the document, and the person who sent
   * the first has every permission the rest ask about.
   */
  scheduling: boolean;
  /**
   * May publish or unpublish this document: what the release does for them
   * later, going live or coming down.
   */
  canChangeDocument: boolean;
  onDefaultLocale: boolean;
}): string | undefined {
  if (facts.scheduling) {
    return "This document is being scheduled. Wait for it to finish.";
  }
  if (!facts.canChangeDocument) {
    return "You do not have permission to publish or unpublish this document.";
  }
  /*
   * A release publishes the whole document, so scheduling from a translation
   * would put every language live while the screen is about one of them.
   */
  if (!facts.onDefaultLocale) {
    return "Schedule from the document's default language.";
  }
  return undefined;
}
