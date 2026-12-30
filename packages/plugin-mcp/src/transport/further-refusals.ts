/**
 * The refused calls that aren't recorded one by one, counted for each credential
 * until one record says how many they were.
 *
 * A minute after the first of them, so the record holds the whole of a burst,
 * and no sooner than a minute after the last such record from any server that
 * shares the site's limit store: a server that has to wait keeps its count. A
 * server that stops before then takes its count with it.
 *
 * @module transport/further-refusals
 */
import {
  countedAs,
  mayCountRefusals,
  type CountedCaller,
} from "../limits/call-limits";

const MINUTE = 60_000;

/** What is counted of one credential, and how it is told. */
interface Further {
  calls: number;
  tell: (calls: number) => Promise<void>;
}

/** By credential: only those that are good here are ever counted. */
const further = new Map<string, Further>();

/** Tell what is counted of `caller` in a minute. */
function tellInAMinute(caller: CountedCaller): void {
  const timer = setTimeout(() => {
    // Nobody waits for it, so a record that can't be made ends here.
    tellOf(caller).catch(() => undefined);
  }, MINUTE);
  // It keeps no process alive that is done otherwise.
  timer.unref();
}

async function tellOf(caller: CountedCaller): Promise<void> {
  if (!(await mayCountRefusals(caller))) {
    tellInAMinute(caller);
    return;
  }
  const who = countedAs(caller);
  const held = further.get(who);
  further.delete(who);
  await held?.tell(held.calls);
}

/**
 * Count `calls` more refused calls of `caller`, to be told together with
 * whatever else is counted of it by the time they are. `tell` never throws.
 */
export function countFurther(
  caller: CountedCaller,
  calls: number,
  tell: Further["tell"]
): void {
  if (calls === 0) return;
  const who = countedAs(caller);
  const held = further.get(who);
  if (held === undefined) {
    further.set(who, { calls, tell });
    tellInAMinute(caller);
    return;
  }
  held.calls += calls;
  // The latest names the request the record is found by.
  held.tell = tell;
}
