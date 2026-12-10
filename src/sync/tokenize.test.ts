import { describe, expect, it } from 'vitest';
import { customEmojiLink } from '@/sync/render.js';
import { extractTokens, fillTokens } from '@/sync/tokenize.js';

const identity = (token: string): string => token;

describe('extractTokens', () => {
  it('builds the user example template with protected spans as tokens', () => {
    const input =
      "hey <@12321321>, how are you doing <:pikahi:12312343>? let's check-in at <#1237698>, okay?";

    expect(extractTokens(input)).toEqual({
      template:
        "hey {token:0}, how are you doing {token:1}? let's check-in at {token:2}, okay?",
      tokens: ['<@12321321>', '<:pikahi:12312343>', '<#1237698>'],
    });
  });

  it('protects every span type as one token in scanning order', () => {
    const input =
      'sudo `rm -rf /` ok <@123> <@!9> <@&8> <#7> <a:cat:42> <t:1700000000:R> ' +
      '<https://example.com/a_b> https://example.com/c?q=1';

    expect(extractTokens(input)).toEqual({
      template:
        'sudo {token:0} ok {token:1} {token:2} {token:3} {token:4} {token:5} ' +
        '{token:6} {token:7} {token:8}',
      tokens: [
        '`rm -rf /`',
        '<@123>',
        '<@!9>',
        '<@&8>',
        '<#7>',
        '<a:cat:42>',
        '<t:1700000000:R>',
        '<https://example.com/a_b>',
        'https://example.com/c?q=1',
      ],
    });
  });

  it('flattens spoilers into inline text with no bars and no token', () => {
    expect(extractTokens('I love you||r sister|| so much')).toEqual({
      template: 'I love your sister so much',
      tokens: [],
    });
    expect(extractTokens('a ||b c|| d')).toEqual({
      template: 'a b c d',
      tokens: [],
    });
  });

  it('keeps protected spans inside spoilers as tokens, numbering left to right', () => {
    expect(extractTokens('x ||hi <@123> <:wave:9>|| <@456>')).toEqual({
      template: 'x hi {token:0} {token:1} {token:2}',
      tokens: ['<@123>', '<:wave:9>', '<@456>'],
    });
  });

  it('does not tokenize spoiler or emoji markup inside code spans', () => {
    const inline = 'a `x || <:e:1>` b';
    expect(extractTokens(inline)).toEqual({
      template: 'a {token:0} b',
      tokens: ['`x || <:e:1>`'],
    });

    const fence = '```js\nconst s = "<:e:1> ||x||";\n```';
    expect(extractTokens(fence)).toEqual({ template: '{token:0}', tokens: [fence] });
    expect(fillTokens('{token:0}', [fence], identity)).toBe(fence);
  });

  it('treats fenced code before inline code and keeps backticks inside a fence untouched', () => {
    const fence = '```ts\nlet a = `x`;\n```';
    expect(extractTokens(fence)).toEqual({ template: '{token:0}', tokens: [fence] });
  });

  it('protects tilde fenced code verbatim, including spoilers and emoji', () => {
    const fence = '~~~js\nconst s = "|| <:e:1> || https://example.com";\n~~~';
    expect(extractTokens(fence)).toEqual({ template: '{token:0}', tokens: [fence] });
    expect(fillTokens('{token:0}', [fence], identity)).toBe(fence);

    expect(extractTokens('a ~~~py\nx || y\n~~~ b')).toEqual({
      template: 'a {token:0} b',
      tokens: ['~~~py\nx || y\n~~~'],
    });
  });

  it('protects multi-backtick inline code verbatim', () => {
    const inline = '``x ` y || <:e:1>``';
    expect(extractTokens(`a ${inline} b`)).toEqual({
      template: 'a {token:0} b',
      tokens: [inline],
    });
    expect(fillTokens('{token:0}', [inline], identity)).toBe(inline);
  });

  it('protects triple-backtick inline code that is not a fence', () => {
    const inline = '```not a fence```';
    expect(extractTokens(`a ${inline} b`)).toEqual({
      template: 'a {token:0} b',
      tokens: [inline],
    });

    const withCode = '```a `b` c```';
    expect(extractTokens(withCode)).toEqual({ template: '{token:0}', tokens: [withCode] });
  });

  it('keeps single-backtick inline code behavior unchanged', () => {
    expect(extractTokens('a `x || <:e:1>` b')).toEqual({
      template: 'a {token:0} b',
      tokens: ['`x || <:e:1>`'],
    });
  });

  it('places adjacent tokens next to each other with sequential indices', () => {
    expect(extractTokens('<@1><#2><:e:3>')).toEqual({
      template: '{token:0}{token:1}{token:2}',
      tokens: ['<@1>', '<#2>', '<:e:3>'],
    });
  });

  it('treats literal placeholder-shaped text as a protected token', () => {
    expect(extractTokens('literal {token:0} stays')).toEqual({
      template: 'literal {token:0} stays',
      tokens: ['{token:0}'],
    });
    expect(extractTokens('hi <@1> {token:0}')).toEqual({
      template: 'hi {token:0} {token:1}',
      tokens: ['<@1>', '{token:0}'],
    });
    expect(extractTokens('a { Token : 7 } b')).toEqual({
      template: 'a {token:0} b',
      tokens: ['{ Token : 7 }'],
    });
  });

  it('leaves unclosed fences, spoilers and angle URLs as text', () => {
    expect(extractTokens('```js\nno close')).toEqual({
      template: '```js\nno close',
      tokens: [],
    });
    expect(extractTokens('||no close')).toEqual({ template: '||no close', tokens: [] });
    expect(extractTokens('see <https://example.com now')).toEqual({
      template: 'see <{token:0} now',
      tokens: ['https://example.com'],
    });
  });

  it('leaves markdown emphasis and plain emoji as translatable text', () => {
    const input = '**bold** 😀 *italic*';
    expect(extractTokens(input)).toEqual({ template: input, tokens: [] });
  });
});

describe('fillTokens', () => {
  it('round-trips token-free text byte for byte with an echoing renderer', () => {
    const input = '**bold** 😀 *italic*\nsecond line, 42!';
    const { template, tokens } = extractTokens(input);

    expect(template).toBe(input);
    expect(fillTokens(template, tokens, identity)).toBe(input);
  });

  it('restores non-emoji tokens verbatim', () => {
    const input = 'a <@1> `b` <https://x.y/z>';
    const { template, tokens } = extractTokens(input);

    expect(fillTokens(template, tokens, identity)).toBe(input);
  });

  it('renders emoji tokens as bracketed image links', () => {
    const content = 'hi <:ded:1344108473654313020> <a:wave:42>';
    const { template, tokens } = extractTokens(content);

    expect(fillTokens(template, tokens, customEmojiLink)).toBe(
      'hi [[emoji:ded]](https://cdn.discordapp.com/emojis/1344108473654313020.webp?size=48) ' +
        '[[emoji:wave]](https://cdn.discordapp.com/emojis/42.gif?size=48)',
    );
  });

  it('accepts spaced and differently-cased placeholders added by the translator', () => {
    expect(fillTokens('{ Token : 0 }', ['x'], identity)).toBe('x');
    expect(fillTokens('{token:0} et {TOKEN : 1}', ['a', 'b'], identity)).toBe('a et b');
  });

  it('restores literal placeholder text after translation', () => {
    const { template, tokens } = extractTokens('literal {token:0} stays');
    const translated = template.replace('literal', 'littéral').replace('stays', 'reste');

    expect(fillTokens(translated, tokens, identity)).toBe('littéral {token:0} reste');
    expect(fillTokens('{token:0}', tokens, identity)).toBe('{token:0}');
    expect(fillTokens('{ token : 0 }', tokens, identity)).toBe('{token:0}');
  });

  it('keeps indices aligned when real and literal placeholders are mixed', () => {
    const { tokens } = extractTokens('hi <@1> {token:0}');

    expect(fillTokens('salut {token:0} {token:1}', tokens, identity)).toBe(
      'salut <@1> {token:0}',
    );
  });

  it('throws when a placeholder index is out of range', () => {
    expect(() => fillTokens('{token:1}', ['only'], identity)).toThrow(
      /missing token placeholder \{token:1\}/,
    );
    expect(() => fillTokens('{token:0}', [], identity)).toThrow(/missing token placeholder/);
  });

  it('throws when the translation drops a generated placeholder', () => {
    expect(() => fillTokens('translated away', ['a', 'b'], identity)).toThrow(
      /dropped token placeholder \{token:0\}/,
    );
    expect(() => fillTokens('{token:0}', ['a', 'b'], identity)).toThrow(
      /dropped token placeholder \{token:1\}/,
    );
  });
});
