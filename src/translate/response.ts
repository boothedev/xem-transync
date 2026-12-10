/**
 * Validates a provider's ordered translations against the request. `texts` is
 * undefined when the payload is not an array; the provider `label` prefixes
 * every error so provider-specific messages stay intact.
 */
export function parseTranslations(
  texts: readonly (string | undefined)[] | undefined,
  inputs: readonly string[],
  label: string,
  status: number,
): string[] {
  if (texts === undefined || texts.length !== inputs.length) {
    throw new Error(`${label} returned an unexpected response (HTTP ${status})`);
  }

  return texts.map((text, index) => {
    if (typeof text !== 'string') {
      throw new Error(`${label} response is missing translation at index ${index}`);
    }
    if (text.trim() === '' && (inputs[index] ?? '').trim() !== '') {
      throw new Error(`${label} returned an empty translation at index ${index}`);
    }
    return text;
  });
}
