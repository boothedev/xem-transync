import { describe, expect, it } from 'vitest';
import {
  COMMANDS,
  groupChoices,
  languageChoices,
  resolveLanguageCode,
} from '@/discord/commands.js';
import type { Group } from '@/db/index.js';

interface CommandOption {
  name: string;
  type: number;
  required?: boolean;
  autocomplete?: boolean;
  channel_types?: number[];
  min_length?: number;
  max_length?: number;
  options?: CommandOption[];
}

interface CommandData {
  name: string;
  description: string;
  default_member_permissions?: string;
  options?: CommandOption[];
}

const sync = COMMANDS[0] as unknown as CommandData;

function option(subcommand: CommandOption | undefined, name: string): CommandOption | undefined {
  return subcommand?.options?.find((candidate) => candidate.name === name);
}

function subcommand(name: string): CommandOption | undefined {
  return sync.options?.find((candidate) => candidate.name === name);
}

describe('sync command definition', () => {
  it('registers one guild-admin /sync root with create, bind, bind-bulk, rename, unbind, delete and list', () => {
    expect(sync.name).toBe('sync');
    expect(sync.default_member_permissions).toBe('32'); // ManageGuild
    expect(sync.options?.map((sub) => sub.name)).toEqual([
      'create',
      'bind',
      'bind-bulk',
      'rename',
      'unbind',
      'delete',
      'list',
    ]);
  });

  it('defines create with a plain 1-32 char group option', () => {
    const create = subcommand('create');
    const group = option(create, 'group');

    expect(group).toMatchObject({ type: 3, required: true, min_length: 1, max_length: 32 });
    expect(group?.autocomplete).toBeUndefined();
    expect(create?.options).toHaveLength(1);
  });

  it('defines bind with autocompleted group and language plus an optional channel', () => {
    const bind = subcommand('bind');
    const channel = option(bind, 'channel');
    const group = option(bind, 'group');
    const language = option(bind, 'language');

    expect(bind?.options?.map((candidate) => candidate.name)).toEqual([
      'group',
      'language',
      'channel',
    ]);
    expect(channel).toMatchObject({ type: 7, required: false, channel_types: [0, 5] });
    expect(group).toMatchObject({
      type: 3,
      required: true,
      autocomplete: true,
      min_length: 1,
      max_length: 32,
    });
    expect(language).toMatchObject({ type: 3, required: true, autocomplete: true });
  });

  it('defines bind-bulk with 25 options pairing 12 channels with 12 languages', () => {
    const bindBulk = subcommand('bind-bulk');
    const expectedNames = [
      'group',
      ...Array.from({ length: 12 }, (_, index) => [
        `channel-${index + 1}`,
        `language-${index + 1}`,
      ]).flat(),
    ];

    expect(bindBulk?.options?.map((candidate) => candidate.name)).toEqual(expectedNames);
    expect(bindBulk?.options).toHaveLength(25);
    expect(option(bindBulk, 'group')).toMatchObject({
      type: 3,
      required: true,
      autocomplete: true,
      min_length: 1,
      max_length: 32,
    });

    for (let index = 1; index <= 12; index += 1) {
      const channel = option(bindBulk, `channel-${index}`);
      const language = option(bindBulk, `language-${index}`);

      expect(channel).toMatchObject({ type: 7, channel_types: [0, 5], required: index === 1 });
      expect(language).toMatchObject({ type: 3, autocomplete: true, required: index === 1 });
    }
  });

  it('defines rename with an autocompleted group and a plain new-name', () => {
    const rename = subcommand('rename');
    const group = option(rename, 'group');
    const newName = option(rename, 'new-name');

    expect(group).toMatchObject({ type: 3, required: true, autocomplete: true });
    expect(newName).toMatchObject({ type: 3, required: true, min_length: 1, max_length: 32 });
    expect(newName?.autocomplete).toBeUndefined();
  });

  it('defines unbind, autocompleted delete and list', () => {
    const unbind = subcommand('unbind');
    const deleteCommand = subcommand('delete');
    const list = subcommand('list');

    expect(option(unbind, 'channel')).toMatchObject({ type: 7, required: true });
    expect(option(deleteCommand, 'group')).toMatchObject({
      type: 3,
      autocomplete: true,
      min_length: 1,
    });
    expect(list?.options ?? []).toEqual([]);
  });
});

describe('resolveLanguageCode', () => {
  const languages = new Map([
    ['en', 'English'],
    ['zh-Hans', 'Chinese Simplified'],
    ['fr', 'French'],
  ]);

  it('returns an exact canonical key as-is', () => {
    expect(resolveLanguageCode('zh-Hans', languages)).toBe('zh-Hans');
  });

  it('matches case-insensitively and returns the canonical key', () => {
    expect(resolveLanguageCode('ZH-HANS', languages)).toBe('zh-Hans');
    expect(resolveLanguageCode('En', languages)).toBe('en');
  });

  it('returns undefined for unknown languages', () => {
    expect(resolveLanguageCode('xx', languages)).toBeUndefined();
  });
});

describe('languageChoices', () => {
  const languages = new Map([
    ['en', 'English'],
    ['fr', 'French'],
    ['de', 'German'],
    ['zh-Hans', 'Chinese Simplified'],
  ]);

  it('filters case-insensitively by code or display name and labels Name/code', () => {
    expect(languageChoices(languages, 'GER')).toEqual([{ name: 'German/de', value: 'de' }]);
    expect(languageChoices(languages, 'chi')).toEqual([
      { name: 'Chinese Simplified/zh-Hans', value: 'zh-Hans' },
    ]);
  });

  it('keeps the canonical stored key as the choice value', () => {
    expect(languageChoices(languages, 'zh-hans')).toEqual([
      { name: 'Chinese Simplified/zh-Hans', value: 'zh-Hans' },
    ]);
  });

  it('caps choices at 25', () => {
    const many = new Map(
      Array.from({ length: 30 }, (_, index) => [`l${index}`, `Language ${index}`]),
    );
    const choices = languageChoices(many, 'l');

    expect(choices).toHaveLength(25);
    expect(choices[0]).toEqual({ name: 'Language 0/l0', value: 'l0' });
  });
});

describe('groupChoices', () => {
  const group = (id: number, name: string): Group => ({
    id,
    guild_id: 'guild-1',
    name,
  });

  it('filters case-insensitively by prefix and returns name/value pairs', () => {
    expect(
      groupChoices([group(1, 'Gaming'), group(2, 'general'), group(3, 'news')], 'G'),
    ).toEqual([
      { name: 'Gaming', value: 'Gaming' },
      { name: 'general', value: 'general' },
    ]);
  });

  it('caps choices at 25', () => {
    const groups = Array.from({ length: 30 }, (_, index) => group(index, `group-${index}`));
    const choices = groupChoices(groups, 'group');

    expect(choices).toHaveLength(25);
    expect(choices[0]).toEqual({ name: 'group-0', value: 'group-0' });
    expect(choices[24]).toEqual({ name: 'group-24', value: 'group-24' });
  });
});
