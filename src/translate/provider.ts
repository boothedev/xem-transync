/**
 * A swappable translation backend.
 *
 * Implementations must preserve array order and return one translation per
 * input segment, covering all segments in a single network request. When
 * `from === to` or `segments` is empty they must return the segments unchanged
 * without making any network request. Retries are provider-internal details.
 */
export interface TranslationProvider {
  readonly name: string;
  /** Canonical language code -> display name. translate() accepts these codes. */
  readonly languages: ReadonlyMap<string, string>;
  translate(segments: readonly string[], from: string, to: string): Promise<string[]>;
}
