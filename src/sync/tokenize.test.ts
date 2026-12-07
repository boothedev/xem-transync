import { describe, expect, it } from 'vitest';
import { reassemble, tokenize, type Segment } from './tokenize.js';

function echoTranslate(segments: readonly Segment[]): string[] {
  return segments.filter((s) => s.type !== 'token').map((s) => s.value);
}

describe('tokenize', () => {
  it('protects inline code, mentions, custom emoji, URLs and spoilers as single tokens', () => {
    const input =
      'sudo `rm -rf /` ok <@123> <a:cat:42> https://example.com/a ||spoiled||';

    expect(tokenize(input)).toEqual([
      { type: 'text', value: 'sudo ' },
      { type: 'token', value: '`rm -rf /`' },
      { type: 'text', value: ' ok ' },
      { type: 'token', value: '<@123>' },
      { type: 'text', value: ' ' },
      { type: 'token', value: '<a:cat:42>' },
      { type: 'text', value: ' ' },
      { type: 'token', value: 'https://example.com/a' },
      { type: 'text', value: ' ' },
      { type: 'spoiler', value: 'spoiled' },
    ]);
  });

  it('round-trips byte-for-byte with an echoing translator', () => {
    const input =
      'hello **world** ```js\nconst x = 1;\n``` and `code` <@&42> <#7> <t:1700000000:R>\n' +
      '<https://discord.com/channels/1/2/3> ||secret text|| https://example.com/path?q=1\n' +
      'line two <:wave~1:123456789012345678>';
    const segments = tokenize(input);

    expect(reassemble(segments, echoTranslate(segments))).toBe(input);
  });

  it('matches fences before inline code', () => {
    const input = '```ts\nlet a = `x`;\n```';
    expect(tokenize(input)).toEqual([{ type: 'token', value: input }]);
    expect(reassemble(tokenize(input), [])).toBe(input);
  });

  it('keeps angle-bracket suppressed URLs intact and out of translation', () => {
    const input = 'see <https://example.com/a_b> now';
    expect(tokenize(input)).toEqual([
      { type: 'text', value: 'see ' },
      { type: 'token', value: '<https://example.com/a_b>' },
      { type: 'text', value: ' now' },
    ]);
  });

  it('translates spoiler inner text and restores the bars', () => {
    const segments = tokenize('a ||b c|| d');
    expect(segments).toEqual([
      { type: 'text', value: 'a ' },
      { type: 'spoiler', value: 'b c' },
      { type: 'text', value: ' d' },
    ]);
    expect(reassemble(segments, ['A ', 'B C', ' D'])).toBe('A ||B C|| D');
  });

  it('leaves markdown emphasis and plain emoji inside text segments', () => {
    const input = '**bold** 😀 *italic*';
    expect(tokenize(input)).toEqual([{ type: 'text', value: input }]);
  });

  it('treats an unclosed fence or spoiler as text', () => {
    expect(tokenize('```js\nno close')).toEqual([{ type: 'text', value: '```js\nno close' }]);
    expect(tokenize('||no close')).toEqual([{ type: 'text', value: '||no close' }]);
  });

  it('throws when a translation is missing', () => {
    expect(() => reassemble(tokenize('a `b` c'), ['A'])).toThrow(/Missing translation/);
  });
});
