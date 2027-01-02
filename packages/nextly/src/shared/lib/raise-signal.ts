/**
 * Hands an interrupt on, the same way on every system.
 *
 * Code that took an interrupt for a moment (a prompt that read Ctrl+C as a
 * key, a lock that let go first) hands it on when it is done. Sent with
 * `process.kill`, it reaches whatever still listens on Linux and macOS. Windows
 * has no signals to send: there it ends the process at once and no listener
 * runs, so an `add` would leave its files changed.
 *
 * @module shared/lib/raise-signal
 */

/** The interrupts handed on: Ctrl+C, and a request to end. */
export type RaisedSignal = "SIGINT" | "SIGTERM";

/**
 * Gives `signal` to this process: to those listening for it, or, where nobody
 * is, by ending the process with it.
 */
export function raiseSignal(signal: RaisedSignal): void {
  if (process.listenerCount(signal) > 0) {
    process.emit(signal, signal);
    return;
  }
  process.kill(process.pid, signal);
}
