import {
  ChannelType,
  MessageFlags,
  type ChatInputCommandInteraction,
  type Guild,
} from 'discord.js';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const wh = vi.hoisted(() => ({
  deleteChannelWebhook: vi.fn(async () => undefined),
}));

vi.mock('@/discord/webhooks.js', () => wh);

import {
  db,
  getChannel,
  getCopiesBySourceMessage,
  getGroupByName,
  getGroupsByGuild,
  insertCopy,
  insertGroup,
  upsertChannel,
} from '@/db/index.js';
import type { TranslationProvider } from '@/translate/provider.js';
import { handleInteraction } from '@/discord/commands.js';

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
  type?: ChannelType;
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
  currentChannel?: FakeChannel;
  channels?: Record<string, FakeChannel>;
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
    channel:
      options.currentChannel === undefined
        ? null
        : {
            ...options.currentChannel,
            type: options.currentChannel.type ?? ChannelType.GuildText,
          },
    isAutocomplete: () => options.autocomplete === true,
    isChatInputCommand: () => options.autocomplete !== true,
    inCachedGuild: () => options.cached !== false,
    options: {
      getSubcommand: () => options.subcommand,
      getString: (name: string) => options.strings?.[name] ?? null,
      getChannel: (name: string) => {
        const channel = options.channels?.[name] ?? options.channel;
        return channel === undefined
          ? null
          : { ...channel, type: channel.type ?? ChannelType.GuildText };
      },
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
    insertCopy({
      source_message_id: 'message-1',
      source_channel_id: channel.id,
      source_author_id: 'author-1',
      target_channel_id: 'other',
      target_message_id: 'copy-1',
    });

    const bind = interaction({
      subcommand: 'bind',
      channel,
      strings: { group: 'second', language: 'fr' },
    });
    await handleInteraction(bind.value, provider);

    expect(getChannel(channel.id)).toMatchObject({ group_id: second.id, lang: 'fr' });
    expect(getCopiesBySourceMessage('message-1')).toEqual([]);
    expect(bind.reply).toHaveBeenCalledWith({
      content: 'Bound #general to group "second" (French/fr).',
      flags: MessageFlags.Ephemeral,
    });
  });

  it('binds the invocation channel when no channel option is given', async () => {
    const group = insertGroup('guild-1', 'team');
    const currentChannel = { id: 'chan-2', name: 'news', type: ChannelType.GuildText };

    const bind = interaction({
      subcommand: 'bind',
      currentChannel,
      strings: { group: group.name, language: 'fr' },
    });
    await handleInteraction(bind.value, provider);

    expect(getChannel(currentChannel.id)).toMatchObject({ group_id: group.id, lang: 'fr' });
    expect(bind.reply).toHaveBeenCalledWith({
      content: 'Bound #news to group "team" (French/fr).',
      flags: MessageFlags.Ephemeral,
    });
  });

  it('rejects an invocation channel that is not a text or announcement channel', async () => {
    const group = insertGroup('guild-1', 'team');
    const thread = { id: 'thread-1', name: 'thread', type: ChannelType.PublicThread };

    const bind = interaction({
      subcommand: 'bind',
      currentChannel: thread,
      strings: { group: group.name, language: 'en' },
    });
    await handleInteraction(bind.value, provider);

    expect(bind.reply).toHaveBeenCalledWith({
      content:
        "This channel can't be bound. Run the command in a text or announcement channel, or pass the channel option.",
      flags: MessageFlags.Ephemeral,
    });
    expect(getChannel(thread.id)).toBeUndefined();
  });

  it('rejects a missing invocation channel', async () => {
    const group = insertGroup('guild-1', 'team');

    const bind = interaction({
      subcommand: 'bind',
      strings: { group: group.name, language: 'en' },
    });
    await handleInteraction(bind.value, provider);

    expect(bind.reply).toHaveBeenCalledWith({
      content:
        "This channel can't be bound. Run the command in a text or announcement channel, or pass the channel option.",
      flags: MessageFlags.Ephemeral,
    });
  });

  it('prefers an explicit channel option over an unsupported invocation channel', async () => {
    const group = insertGroup('guild-1', 'team');
    const target = { id: 'chan-1', name: 'general', type: ChannelType.GuildText };
    const thread = { id: 'thread-1', name: 'thread', type: ChannelType.PublicThread };

    const bind = interaction({
      subcommand: 'bind',
      channel: target,
      currentChannel: thread,
      strings: { group: group.name, language: 'en' },
    });
    await handleInteraction(bind.value, provider);

    expect(getChannel(target.id)).toMatchObject({ group_id: group.id, lang: 'en' });
    expect(getChannel(thread.id)).toBeUndefined();
    expect(bind.reply).toHaveBeenCalledWith({
      content: 'Bound #general to group "team" (English/en).',
      flags: MessageFlags.Ephemeral,
    });
  });
});

describe('/sync bind-bulk', () => {
  const general = { id: 'chan-1', name: 'general' };
  const news = { id: 'chan-2', name: 'news' };

  it('binds several pairs, moving an existing binding', async () => {
    const group = insertGroup('guild-1', 'team');
    const other = insertGroup('guild-1', 'other');
    upsertChannel('guild-1', news.id, other.id, 'en');

    const bulk = interaction({
      subcommand: 'bind-bulk',
      channels: { 'channel-1': general, 'channel-2': news },
      strings: { group: 'team', 'language-1': 'en', 'language-2': 'FR' },
    });
    await handleInteraction(bulk.value, provider);

    expect(getChannel(general.id)).toMatchObject({ group_id: group.id, lang: 'en' });
    expect(getChannel(news.id)).toMatchObject({ group_id: group.id, lang: 'fr' });
    expect(bulk.reply).toHaveBeenCalledWith({
      content: 'Bound 2 channels to group "team".\n#general — English/en\n#news — French/fr',
      flags: MessageFlags.Ephemeral,
    });
  });

  it('binds a single pair', async () => {
    const group = insertGroup('guild-1', 'team');
    const bulk = interaction({
      subcommand: 'bind-bulk',
      channels: { 'channel-1': general },
      strings: { group: 'team', 'language-1': 'en' },
    });
    await handleInteraction(bulk.value, provider);

    expect(getChannel(general.id)).toMatchObject({ group_id: group.id, lang: 'en' });
    expect(bulk.reply).toHaveBeenCalledWith({
      content: 'Bound 1 channel to group "team".\n#general — English/en',
      flags: MessageFlags.Ephemeral,
    });
  });

  it('rejects incomplete pairs without writing any binding', async () => {
    insertGroup('guild-1', 'team');

    const missingLanguage = interaction({
      subcommand: 'bind-bulk',
      channels: { 'channel-1': general, 'channel-2': news },
      strings: { group: 'team', 'language-1': 'en' },
    });
    await handleInteraction(missingLanguage.value, provider);

    expect(missingLanguage.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('Pair 2 is incomplete: choose a language for #news.'),
      }),
    );
    expect(getChannel(general.id)).toBeUndefined();
    expect(getChannel(news.id)).toBeUndefined();

    const missingChannel = interaction({
      subcommand: 'bind-bulk',
      strings: { group: 'team', 'language-2': 'fr' },
    });
    await handleInteraction(missingChannel.value, provider);

    expect(missingChannel.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('Pair 2 is incomplete: choose a channel for language "fr".'),
      }),
    );
    expect(getChannel(general.id)).toBeUndefined();
  });

  it('rejects a request with no complete pair', async () => {
    insertGroup('guild-1', 'team');
    const none = interaction({
      subcommand: 'bind-bulk',
      strings: { group: 'team' },
    });
    await handleInteraction(none.value, provider);

    expect(none.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('at least one channel/language pair'),
      }),
    );
    expect(getChannel(general.id)).toBeUndefined();
  });

  it('rejects an invalid language without writing any binding', async () => {
    insertGroup('guild-1', 'team');
    const bulk = interaction({
      subcommand: 'bind-bulk',
      channels: { 'channel-1': general, 'channel-2': news },
      strings: { group: 'team', 'language-1': 'en', 'language-2': 'xx' },
    });
    await handleInteraction(bulk.value, provider);

    expect(bulk.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('Pair 2: unknown language code "xx".'),
      }),
    );
    expect(getChannel(general.id)).toBeUndefined();
    expect(getChannel(news.id)).toBeUndefined();
  });

  it('rejects the same channel in two pairs', async () => {
    insertGroup('guild-1', 'team');
    const bulk = interaction({
      subcommand: 'bind-bulk',
      channels: { 'channel-1': general, 'channel-2': general },
      strings: { group: 'team', 'language-1': 'en', 'language-2': 'fr' },
    });
    await handleInteraction(bulk.value, provider);

    expect(bulk.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('#general appears in more than one pair.'),
      }),
    );
    expect(getChannel(general.id)).toBeUndefined();
  });

  it('rejects an unknown or blank group', async () => {
    const unknown = interaction({
      subcommand: 'bind-bulk',
      channels: { 'channel-1': general },
      strings: { group: 'missing', 'language-1': 'en' },
    });
    await handleInteraction(unknown.value, provider);
    expect(unknown.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('No group named "missing"') }),
    );

    const blank = interaction({
      subcommand: 'bind-bulk',
      channels: { 'channel-1': general },
      strings: { group: '   ', 'language-1': 'en' },
    });
    await handleInteraction(blank.value, provider);
    expect(blank.reply).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'Group name cannot be empty.' }),
    );
    expect(getChannel(general.id)).toBeUndefined();
  });

  it('keeps a large summary under the 2000-character limit', async () => {
    const group = insertGroup('guild-1', 'team');
    const channels: Record<string, FakeChannel> = {};
    const strings: Record<string, string> = { group: 'team' };

    for (let index = 1; index <= 12; index += 1) {
      const channel = { id: `chan-${index}`, name: `${'n'.repeat(280)}-${index}` };
      channels[`channel-${index}`] = channel;
      strings[`language-${index}`] = index % 2 === 0 ? 'fr' : 'en';
    }

    const bulk = interaction({ subcommand: 'bind-bulk', channels, strings });
    await handleInteraction(bulk.value, provider);

    const content = bulk.reply.mock.calls[0]![0].content as string;
    expect(content.length).toBeLessThanOrEqual(2_000);
    expect(content).toContain('…and');
    expect(content).toContain('more channels.');
    for (let index = 1; index <= 12; index += 1) {
      expect(getChannel(`chan-${index}`)).toMatchObject({ group_id: group.id });
    }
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

    const numberedLanguage = interaction({
      autocomplete: true,
      focused: { name: 'language-3', value: 'fr' },
    });
    await handleInteraction(numberedLanguage.value, provider);
    expect(numberedLanguage.respond).toHaveBeenCalledWith([{ name: 'French/fr', value: 'fr' }]);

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
