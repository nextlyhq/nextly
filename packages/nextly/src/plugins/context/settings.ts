/**
 * Reading and writing one plugin's settings.
 */

/**
 * @experimental A JSON merge patch (RFC 7396) of a plugin's settings: any key
 * may be left out at any depth, and `null` removes it. An array is replaced
 * whole.
 */
type SettingsPatch<T> = {
  [K in keyof T]?: SettingsPatchValue<T[K]> | null;
};

/**
 * What a patch may hold for one member. `V` is a naked type parameter, so the
 * conditional distributes over a union: an optional or nullable group is a
 * partial in its object branch while `undefined` and `null` stay as they are.
 * `object` rather than `Record<string, unknown>`, which a group declared as an
 * interface does not satisfy.
 */
type SettingsPatchValue<V> = V extends readonly unknown[]
  ? V
  : V extends object
    ? SettingsPatch<V>
    : V;

/** @experimental Reading and writing one plugin's settings. */
export interface PluginSettingsApi<
  T extends Record<string, unknown> = Record<string, unknown>,
> {
  /**
   * Parsed with the declared schema; missing keys take its defaults. Throws
   * an internal error, with the detail in the log, when the stored settings
   * no longer fit the schema or hold a secret nothing can decrypt.
   */
  get(): Promise<T>;
  /**
   * Apply a merge patch: keys left out keep their stored value at every
   * depth, and `null` removes a key. The result is validated against the
   * whole schema, its secrets encrypted, and stored.
   */
  set(patch: SettingsPatch<T>, opts?: { actorUserId?: string }): Promise<void>;
}
