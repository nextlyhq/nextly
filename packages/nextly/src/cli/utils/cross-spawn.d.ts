/** `cross-spawn` starts a process as `node:child_process` does, with the same arguments and result. */
declare module "cross-spawn" {
  const spawn: typeof import("node:child_process").spawn;
  export default spawn;
}
