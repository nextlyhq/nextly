/**
 * Opens Media in a given view, for a test about something else that leaves
 * the person's preferences unanswered (unit tests refuse every request no test
 * stubbed). The view comes as it does when the read fails: the one the server
 * last answered on this device for the person signed in.
 */
import {
  DEFAULT_PREFERENCES,
  keepAnswer,
} from "@admin/hooks/queries/useMyPreferences";
import {
  confirmLabels,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";

export function openMediaIn(view: string): void {
  resetDeviceMemoryForTests();
  confirmLabels({
    user: "media-test-person",
    schemaVersion: "1",
    permissionVersion: "p1",
  });
  keepAnswer({
    ...DEFAULT_PREFERENCES,
    mediaView: view === "list" ? "list" : "grid",
  });
}
