import { describe, expect, it } from 'vitest';
import { COMMANDS, groupChoices } from './commands.js';
import type { Group } from '../db/index.js';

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
  it('registers one guild-admin /sync root with create, bind, rename, unbind, delete and list', () => {
    expect(sync.name).toBe('sync');
    expect(sync.default_member_permissions).toBe('32'); // ManageGuild
    expect(sync.options?.map((sub) => sub.name)).toEqual([
      'create',
      'bind',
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

  it('defines bind with channel, autocompleted existing group and autocompleted language', () => {
    const bind = subcommand('bind');
    const channel = option(bind, 'channel');
    const group = option(bind, 'group');
    const language = option(bind, 'language');

    expect(channel).toMatchObject({ type: 7, required: true, channel_types: [0, 5] });
    expect(group).toMatchObject({
      type: 3,
      required: true,
      autocomplete: true,
      min_length: 1,
      max_length: 32,
    });
    expect(language).toMatchObject({ type: 3, required: true, autocomplete: true });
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
    expect(option(deleteCommand, 'group')).toMatchObject({ type: 3, autocomplete: true });
    expect(list?.options ?? []).toEqual([]);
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
