/**
 * What every AI SDK call the package makes is given as its `telemetry`:
 * off. Left on, the SDK reports each call, its prompt and its answer
 * included, to any telemetry integration registered anywhere in the process
 * and on the `ai:telemetry` diagnostics channel, so the site's content would
 * reach whatever listens there. The package's own spans, which hold no
 * content, are the only tracing a run gets.
 */
export const SDK_TELEMETRY_OFF: { readonly isEnabled: false } = {
  isEnabled: false,
};
