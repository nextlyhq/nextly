/**
 * Leaving the page for the app, by the address the site gave, and loading the
 * page again.
 *
 * @module admin/consent/leave
 */
export function leaveFor(address: string): void {
  window.location.assign(address);
}

export function loadAgain(): void {
  window.location.reload();
}
