import { MessageFlags, type ChatInputCommandInteraction, type Guild } from 'discord.js';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const wh = vi.hoisted(() => ({
  deleteChannelWebhook: vi.fn(async () => undefined),
}));

vi.mock('./webhooks.js', () => wh);

import {
  db,
  getChannel,
  getCopiesBySourceMessage,
  getGroupByName,
  getGroupsByGuild,
  insertCopy,
  insertGroup,
  upsertChannel,
} from '../db/index.js';
import type { TranslationProvider } from '../translate/provider.js';
import { handleInteraction } from './commands.js';

const LANGUAGES = new Map([
  ['en', 'English'],
  ['fr', 'French'],
]);

const provider: TranslationProvider = {
  name: 'fake',
  languages: LANGUAGES,
  async translate(segments) {
    return [...segments];
  },
};

interface FakeChannel {
  id: string;
  name: string;
}

function makeGuild(channels: Record<string, FakeChannel> = {}): Guild {
  return {
    id: 'guild-1',
    channels: {
      cache: new Map(Object.entries(channels)),
      fetch: vi.fn(async (id: string) => channels[id] ?? null),
    },
  } as unknown as Guild;
}

interface InteractionOptions {
  subcommand?: string;
  strings?: Record<string, string>;
  channel?: FakeChannel;
  focused?: { name: string; value: string };
  autocomplete?: boolean;
  cached?: boolean;
}

function interaction(options: InteractionOptions): {
  value: ChatInputCommandInteraction;
  reply: Mock;
  deferReply: Mock;
  editReply: Mock;
  respond: Mock;
} {
  const guild = makeGuild(options.channel ? { [options.channel.id]: options.channel } : {});
  const reply = vi.fn(async () => undefined);
  const deferReply = vi.fn(async () => undefined);
  const editReply = vi.fn(async () => undefined);
  const respond = vi.fn(async () => undefined);
  const value = {
    commandName: 'sync',
    guild,
    guildId: guild.id,
    isAutocomplete: () => options.autocomplete === true,
    isChatInputCommand: () => options.autocomplete !== true,
    inCachedGuild: () => options.cached !== false,
    options: {
      getSubcommand: () => options.subcommand,
      getString: (name: string) => options.strings?.[name] ?? null,
      getChannel: () => options.channel ?? null,
      getFocused: () => options.focused ?? { name: '', value: '' },
    },
    reply,
    deferReply,
    editReply,
    respond,
    deferred: false,
    replied: false,
  } as unknown as ChatInputCommandInteraction;
  return { value, reply, deferReply, editReply, respond };
}

beforeEach(() => {
  db.exec('DELETE FROM copies; DELETE FROM webhooks; DELETE FROM channels; DELETE FROM groups;');
  wh.deleteChannelWebhook.mockReset();
  wh.deleteChannelWebhook.mockResolvedValue(undefined);
});

describe('/sync create', () => {
  it('trims the name and rejects a duplicate', async () => {
    const first = interaction({ subcommand: 'create', strings: { group: '  team  ' } });
    await handleInteraction(first.value, provider);

    expect(getGroupByName('guild-1', 'team')?.name).toBe('team');
    expect(first.reply).toHaveBeenCalledWith({
      content: 'Created group "team".',
      flags: MessageFlags.Ephemeral,
    });

    const duplicate = interaction({ subcommand: 'create', strings: { group: 'team' } });
    await handleInteraction(duplicate.value, provider);
    expect(duplicate.reply).toHaveBeenCalledWith({
      content: 'Group "team" already exists.',
      flags: MessageFlags.Ephemeral,
    });
  });
});

describe('/sync bind', () => {
  it('rejects an unknown group and an unknown language', async () => {
    const group = insertGroup('guild-1', 'team');
    const channel = { id: 'chan-1', name: 'general' };

    const missingGroup = interaction({
      subcommand: 'bind',
      channel,
      strings: { group: 'missing', language: 'fr' },
    });
    await handleInteraction(missingGroup.value, provider);
    expect(missingGroup.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('No group named "missing"') }),
    );

    const missingLanguage = interaction({
      subcommand: 'bind',
      channel,
      strings: { group: group.name, language: 'xx' },
    });
    await handleInteraction(missingLanguage.value, provider);
    expect(missingLanguage.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('Unknown language code') }),
    );
  });

  it('moves an existing binding to the requested group and language', async () => {
    const first = insertGroup('guild-1', 'first');
    const second = insertGroup('guild-1', 'second');
    const channel = { id: 'chan-1', name: 'general' };
    upsertChannel('guild-1', channel.id, first.id, 'en');

    const bind = interaction({
      subcommand: 'bind',
      channel,
      strings: { group: 'second', language: 'fr' },
    });
    await handleInteraction(bind.value, provider);

    expect(getChannel(channel.id)).toMatchObject({ group_id: second.id, lang: 'fr' });
    expect(bind.reply).toHaveBeenCalledWith({
      content: 'Bound #general to group "second" (French/fr).',
      flags: MessageFlags.Ephemeral,
    });
  });
});

describe('/sync unbind and delete', () => {
  it('removes the binding, webhook and copies', async () => {
    const group = insertGroup('guild-1', 'team');
    const channel = { id: 'chan-1', name: 'general' };
    upsertChannel('guild-1', channel.id, group.id, 'en');
    insertCopy({
      source_message_id: 'message-1',
      source_channel_id: channel.id,
      source_author_id: 'author-1',
      target_channel_id: 'other',
      target_message_id: 'copy-1',
    });

    const unbind = interaction({ subcommand: 'unbind', channel });
    await handleInteraction(unbind.value, provider);

    expect(getChannel(channel.id)).toBeUndefined();
    expect(wh.deleteChannelWebhook).toHaveBeenCalledWith(unbind.value.guild, channel.id);
    expect(getCopiesBySourceMessage('message-1')).toEqual([]);
    expect(unbind.editReply).toHaveBeenCalledWith('Unbound #general.');
  });

  it('trims the group name, deletes webhooks, bindings and copies', async () => {
    const group = insertGroup('guild-1', 'team');
    for (const [id, name] of [['chan-1', 'one'], ['chan-2', 'two']] as const) {
      upsertChannel('guild-1', id, group.id, 'en');
      insertCopy({
        source_message_id: `message-${id}`,
        source_channel_id: id,
        source_author_id: 'author-1',
        target_channel_id: 'other',
        target_message_id: `copy-${id}`,
      });
    }

    const remove = interaction({ subcommand: 'delete', strings: { group: '  team  ' } });
    await handleInteraction(remove.value, provider);

    expect(wh.deleteChannelWebhook).toHaveBeenCalledTimes(2);
    expect(getChannel('chan-1')).toBeUndefined();
    expect(getChannel('chan-2')).toBeUndefined();
    expect(getGroupsByGuild('guild-1')).toEqual([]);
    expect(getCopiesBySourceMessage('message-chan-1')).toEqual([]);
    expect(remove.editReply).toHaveBeenCalledWith('Deleted group "team".');
  });
});

describe('/sync list', () => {
  it('replies with the empty state', async () => {
    const list = interaction({ subcommand: 'list' });
    await handleInteraction(list.value, provider);

    expect(list.reply).toHaveBeenCalledWith({ content: 'No groups yet.', flags: MessageFlags.Ephemeral });
  });

  it('builds a budgeted embed for a large group list', async () => {
    const channels: Record<string, FakeChannel> = {};
    for (let groupIndex = 0; groupIndex < 6; groupIndex += 1) {
      const group = insertGroup('guild-1', `group-${groupIndex}`);
      for (let channelIndex = 0; channelIndex < 40; channelIndex += 1) {
        const id = `c-${groupIndex}-${channelIndex}`;
        const name = `${id}-${'n'.repeat(100)}`;
        channels[id] = { id, name };
        upsertChannel('guild-1', id, group.id, 'en');
      }
    }

    const guild = makeGuild(channels);
    const reply = vi.fn(async () => undefined);
    const editReply = vi.fn(async (_payload: { embeds: unknown[] }) => undefined);
    const interactionValue = {
      commandName: 'sync',
      guild,
      guildId: guild.id,
      isAutocomplete: () => false,
      isChatInputCommand: () => true,
      inCachedGuild: () => true,
      options: { getSubcommand: () => 'list' },
      reply,
      deferReply: vi.fn(async () => undefined),
      editReply,
      deferred: false,
      replied: false,
    } as unknown as ChatInputCommandInteraction;

    await handleInteraction(interactionValue, provider);

    const embed = editReply.mock.calls[0]![0].embeds[0] as {
      length: number;
      data: { fields?: Array<{ name: string; value: string }> };
    };
    expect(embed.length).toBeLessThanOrEqual(5_800);
    expect(embed.data.fields!.length).toBeLessThanOrEqual(25);
    expect(embed.data.fields!.at(-1)).toMatchObject({ name: '…' });
  });
});

describe('autocomplete and guild checks', () => {
  it('responds with language and group choices', async () => {
    insertGroup('guild-1', 'team');
    const language = interaction({
      autocomplete: true,
      focused: { name: 'language', value: 'fr' },
    });
    await handleInteraction(language.value, provider);
    expect(language.respond).toHaveBeenCalledWith([{ name: 'French/fr', value: 'fr' }]);

    const group = interaction({
      autocomplete: true,
      focused: { name: 'group', value: 'te' },
    });
    await handleInteraction(group.value, provider);
    expect(group.respond).toHaveBeenCalledWith([{ name: 'team', value: 'team' }]);
  });

  it('rejects use outside a cached guild', async () => {
    const dm = interaction({ subcommand: 'list', cached: false });
    await handleInteraction(dm.value, provider);
    expect(dm.reply).toHaveBeenCalledWith({
      content: 'This command only works in a server.',
      flags: MessageFlags.Ephemeral,
    });
  });
});
