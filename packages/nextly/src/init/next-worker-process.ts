/**
 * Whether this process is a worker `next dev` forks for one job, such as
 * running a route's `generateStaticParams`.
 *
 * In development Next.js computes a dynamic route's static params in a child
 * process of its own, a new one each time it asks for them, and the route's
 * code loads Nextly there as it does in the server. That process serves no
 * request and lives for one call. The dev server's own process applies the
 * schema at its start; a worker applying it again took the schema lock while
 * the server's Builder saves needed it, and they were refused meanwhile.
 *
 * Next.js forks the worker from its bundled `jest-worker`, whose child module
 * is the process's entry, so the process itself says so and an app configures
 * nothing. Its `experimental.workerThreads` mode runs the worker on a thread
 * of the server's own process instead, which this does not tell apart.
 *
 * @module init/next-worker-process
 */

/** The entry of a process Next.js's bundled `jest-worker` forks. */
const NEXT_WORKER_ENTRY =
  /[\\/]next[\\/]dist[\\/]compiled[\\/]jest-worker[\\/]processChild\.js$/;

/** Whether `entry`, a process's entry module (`process.argv[1]`), is a `next` worker's. */
export function isNextWorkerProcess(
  entry: string | undefined = process.argv[1]
): boolean {
  return NEXT_WORKER_ENTRY.test(entry ?? "");
}
