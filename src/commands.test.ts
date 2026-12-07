import { describe, expect, it } from 'vitest';
import { COMMANDS } from './commands.js';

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

describe('sync command definition', () => {
  it('registers one guild-admin /sync root with the four documented subcommands', () => {
    expect(sync.name).toBe('sync');
    expect(sync.default_member_permissions).toBe('32'); // ManageGuild
    expect(sync.options?.map((subcommand) => subcommand.name)).toEqual([
      'bind',
      'unbind',
      'delete',
      'list',
    ]);
  });

  it('defines bind with channel, 1-32 char group and autocompleted language', () => {
    const bind = sync.options?.find((subcommand) => subcommand.name === 'bind');
    const channel = option(bind, 'channel');
    const group = option(bind, 'group');
    const language = option(bind, 'language');

    expect(channel).toMatchObject({ type: 7, required: true, channel_types: [0, 5] });
    expect(group).toMatchObject({ type: 3, required: true, min_length: 1, max_length: 32 });
    expect(language).toMatchObject({ type: 3, required: true, autocomplete: true });
  });

  it('defines unbind, autocompleted delete and list', () => {
    const unbind = sync.options?.find((subcommand) => subcommand.name === 'unbind');
    const deleteCommand = sync.options?.find((subcommand) => subcommand.name === 'delete');
    const list = sync.options?.find((subcommand) => subcommand.name === 'list');

    expect(option(unbind, 'channel')).toMatchObject({ type: 7, required: true });
    expect(option(deleteCommand, 'group')).toMatchObject({ type: 3, autocomplete: true });
    expect(list?.options ?? []).toEqual([]);
  });
});
