import {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ApplicationCommandDataResolvable,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
} from 'discord.js';
import {
  deleteChannel,
  deleteCopiesByChannel,
  deleteCopiesInvolvingChannels,
  deleteGroup,
  getChannel,
  getGroupByName,
  getGroupChannels,
  getGroupsByGuild,
  insertGroup,
  renameGroup,
  upsertChannel,
  upsertChannels,
  type Group,
} from '@/db/index.js';
import type { TranslationProvider } from '@/translate/provider.js';
import { resolveGuildChannel } from '@/discord/channels.js';
import { buildSyncListEmbed, MAX_EMBED_FIELDS, type SyncListEntry } from '@/discord/list-embed.js';
import { clearReplyCache } from '@/discord/replies.js';
import { deleteChannelWebhook } from '@/discord/webhooks.js';

const syncCommand = new SlashCommandBuilder()
  .setName('sync')
  .setDescription('Manage channel translation groups')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('create')
      .setDescription('Create a sync group')
      .addStringOption((option) =>
        option
          .setName('group')
          .setDescription('Group name (1-32 characters)')
          .setMinLength(1)
          .setMaxLength(32)
          .setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('bind')
      .setDescription('Bind the current channel, or a chosen channel, to an existing sync group')
      .addStringOption((option) =>
        option
          .setName('group')
          .setDescription('Existing group (autocompleted)')
          .setAutocomplete(true)
          .setMinLength(1)
          .setMaxLength(32)
          .setRequired(true),
      )
      .addStringOption((option) =>
        option
          .setName('language')
          .setDescription('Language code (autocompleted)')
          .setAutocomplete(true)
          .setRequired(true),
      )
      .addChannelOption((option) =>
        option
          .setName('channel')
          .setDescription('Channel to bind (defaults to this channel)')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(false),
      ),
  )
  .addSubcommand((subcommand) => {
    subcommand
      .setName('bind-bulk')
      .setDescription('Bind up to 12 channels to an existing sync group')
      .addStringOption((option) =>
        option
          .setName('group')
          .setDescription('Existing group (autocompleted)')
          .setAutocomplete(true)
          .setMinLength(1)
          .setMaxLength(32)
          .setRequired(true),
      );

    for (let index = 1; index <= 12; index += 1) {
      subcommand.addChannelOption((option) =>
        option
          .setName(`channel-${index}`)
          .setDescription(`Channel to bind (pair ${index})`)
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(index === 1),
      );
      subcommand.addStringOption((option) =>
        option
          .setName(`language-${index}`)
          .setDescription(`Language for channel-${index} (autocompleted)`)
          .setAutocomplete(true)
          .setRequired(index === 1),
      );
    }

    return subcommand;
  })
  .addSubcommand((subcommand) =>
    subcommand
      .setName('rename')
      .setDescription('Rename a sync group')
      .addStringOption((option) =>
        option
          .setName('group')
          .setDescription('Group to rename (autocompleted)')
          .setAutocomplete(true)
          .setMinLength(1)
          .setMaxLength(32)
          .setRequired(true),
      )
      .addStringOption((option) =>
        option
          .setName('new-name')
          .setDescription('New group name (1-32 characters)')
          .setMinLength(1)
          .setMaxLength(32)
          .setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('unbind')
      .setDescription('Remove a channel from its sync group')
      .addChannelOption((option) =>
        option
          .setName('channel')
          .setDescription('Channel to unbind')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('delete')
      .setDescription('Delete a sync group and its channel bindings')
      .addStringOption((option) =>
        option
          .setName('group')
          .setDescription('Group to delete')
          .setAutocomplete(true)
          .setMinLength(1)
          .setMaxLength(32)
          .setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand.setName('list').setDescription('List sync groups and their channels'),
  );

export const COMMANDS: ApplicationCommandDataResolvable[] = [syncCommand.toJSON()];

/**
 * Resolves typed input to a canonical language code, matching exactly first and
 * then case-insensitively. Returns undefined when the provider has no such code.
 */
export function resolveLanguageCode(
  input: string,
  languages: ReadonlyMap<string, string>,
): string | undefined {
  if (languages.has(input)) return input;

  const query = input.toLowerCase();
  for (const code of languages.keys()) {
    if (code.toLowerCase() === query) return code;
  }
  return undefined;
}

/** Case-insensitive prefix filter over codes and display names, capped at 25. */
export function languageChoices(
  languages: ReadonlyMap<string, string>,
  typed: string,
): Array<{ name: string; value: string }> {
  const query = typed.toLowerCase();
  const choices: Array<{ name: string; value: string }> = [];

  for (const [code, name] of languages) {
    if (code.toLowerCase().startsWith(query) || name.toLowerCase().startsWith(query)) {
      choices.push({ name: `${name}/${code}`, value: code });
      if (choices.length === 25) break;
    }
  }
  return choices;
}

function languageLabel(code: string, languages: ReadonlyMap<string, string>): string {
  const name = languages.get(code);
  return name === undefined ? code : `${name}/${code}`;
}

/** Case-insensitive prefix filter for group autocomplete, capped at 25. */
export function groupChoices(
  groups: readonly Group[],
  typed: string,
): Array<{ name: string; value: string }> {
  const query = typed.toLowerCase();
  return groups
    .filter((group) => group.name.toLowerCase().startsWith(query))
    .slice(0, 25)
    .map((group) => ({ name: group.name, value: group.name }));
}

async function handleAutocomplete(
  interaction: AutocompleteInteraction,
  provider: TranslationProvider,
): Promise<void> {
  if (interaction.commandName !== 'sync') return;

  const focused = interaction.options.getFocused(true);

  if (focused.name === 'language' || /^language-\d+$/.test(focused.name)) {
    await interaction.respond(languageChoices(provider.languages, String(focused.value)));
    return;
  }

  if (focused.name === 'group' && interaction.guildId !== null) {
    await interaction.respond(
      groupChoices(getGroupsByGuild(interaction.guildId), String(focused.value)),
    );
    return;
  }

  await interaction.respond([]);
}

async function handleCreate(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
  const guild = interaction.guild;
  if (guild === null) return;

  const groupName = interaction.options.getString('group', true).trim();
  if (groupName.length === 0 || groupName.length > 32) {
    await interaction.reply({
      content: 'Group name must be 1-32 characters.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (getGroupByName(guild.id, groupName) !== undefined) {
    await interaction.reply({
      content: `Group "${groupName}" already exists.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  insertGroup(guild.id, groupName);
  await interaction.reply({
    content: `Created group "${groupName}".`,
    flags: MessageFlags.Ephemeral,
  });
}

async function handleRename(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
  const guild = interaction.guild;
  if (guild === null) return;

  const oldName = interaction.options.getString('group', true).trim();
  const newName = interaction.options.getString('new-name', true).trim();

  if (newName.length === 0 || newName.length > 32) {
    await interaction.reply({
      content: 'New group name must be 1-32 characters.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const group = getGroupByName(guild.id, oldName);
  if (group === undefined) {
    await interaction.reply({ content: `No group named "${oldName}".`, flags: MessageFlags.Ephemeral });
    return;
  }

  if (group.name === newName) {
    await interaction.reply({
      content: `Renamed group "${group.name}" to "${newName}".`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const conflict = getGroupByName(guild.id, newName);
  if (conflict !== undefined && conflict.id !== group.id) {
    await interaction.reply({
      content: `A group named "${newName}" already exists.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  renameGroup(group.id, newName);
  await interaction.reply({
    content: `Renamed group "${group.name}" to "${newName}".`,
    flags: MessageFlags.Ephemeral,
  });
}

async function handleBind(
  interaction: ChatInputCommandInteraction<'cached'>,
  provider: TranslationProvider,
): Promise<void> {
  const guild = interaction.guild;
  if (guild === null) return;

  const explicitChannel = interaction.options.getChannel('channel', false, [
    ChannelType.GuildText,
    ChannelType.GuildAnnouncement,
  ]);
  const resolved = explicitChannel ?? interaction.channel;
  const channel =
    resolved !== null &&
    (resolved.type === ChannelType.GuildText || resolved.type === ChannelType.GuildAnnouncement)
      ? resolved
      : null;
  if (channel === null) {
    await interaction.reply({
      content:
        "This channel can't be bound. Run the command in a text or announcement channel, or pass the channel option.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const groupName = interaction.options.getString('group', true).trim();
  if (groupName.length === 0) {
    await interaction.reply({ content: 'Group name cannot be empty.', flags: MessageFlags.Ephemeral });
    return;
  }

  const group = getGroupByName(guild.id, groupName);
  if (group === undefined) {
    await interaction.reply({
      content: `No group named "${groupName}". Create it with /sync create first.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const language = resolveLanguageCode(
    interaction.options.getString('language', true),
    provider.languages,
  );
  if (language === undefined) {
    await interaction.reply({
      content: 'Unknown language code. Pick one from the autocomplete list.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const previous = getChannel(channel.id);
  if (previous !== undefined && previous.group_id !== group.id) {
    deleteCopiesByChannel(channel.id);
    clearReplyCache();
  }
  upsertChannel(guild.id, channel.id, group.id, language);

  await interaction.reply({
    content: `Bound #${channel.name} to group "${group.name}" (${languageLabel(language, provider.languages)}).`,
    flags: MessageFlags.Ephemeral,
  });
}

const MAX_MESSAGE_CONTENT = 2_000;

interface BulkPair {
  index: number;
  channel: { id: string; name: string };
  language: string;
}

/**
 * Builds the `/sync bind-bulk` reply within Discord's content limit, dropping
 * whole channel lines and noting how many were omitted when needed.
 */
function bulkBindSummary(
  groupName: string,
  pairs: readonly BulkPair[],
  languages: ReadonlyMap<string, string>,
): string {
  const header = `Bound ${pairs.length} channel${pairs.length === 1 ? '' : 's'} to group "${groupName}".`;
  const lines = pairs.map(
    (pair) => `#${pair.channel.name} — ${languageLabel(pair.language, languages)}`,
  );

  const build = (included: number): string => {
    const omitted = lines.length - included;
    const suffix =
      omitted === 0 ? '' : `\n…and ${omitted} more channel${omitted === 1 ? '' : 's'}.`;
    return `${header}\n${lines.slice(0, included).join('\n')}${suffix}`;
  };

  let included = lines.length;
  let summary = build(included);
  while (summary.length > MAX_MESSAGE_CONTENT && included > 0) {
    included -= 1;
    summary = build(included);
  }
  return summary;
}

async function handleBindBulk(
  interaction: ChatInputCommandInteraction<'cached'>,
  provider: TranslationProvider,
): Promise<void> {
  const guild = interaction.guild;
  if (guild === null) return;

  const groupName = interaction.options.getString('group', true).trim();
  if (groupName.length === 0) {
    await interaction.reply({ content: 'Group name cannot be empty.', flags: MessageFlags.Ephemeral });
    return;
  }

  const group = getGroupByName(guild.id, groupName);
  if (group === undefined) {
    await interaction.reply({
      content: `No group named "${groupName}". Create it with /sync create first.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const pairs: BulkPair[] = [];
  let incomplete: string | undefined;

  for (let index = 1; index <= 12; index += 1) {
    const channel = interaction.options.getChannel(`channel-${index}`, false, [
      ChannelType.GuildText,
      ChannelType.GuildAnnouncement,
    ]);
    const language = interaction.options.getString(`language-${index}`);

    if (channel === null && language === null) continue;

    if (channel === null) {
      incomplete ??= `Pair ${index} is incomplete: choose a channel for language "${language}".`;
      continue;
    }

    if (language === null) {
      incomplete ??= `Pair ${index} is incomplete: choose a language for #${channel.name}.`;
      continue;
    }

    pairs.push({ index, channel, language });
  }

  if (incomplete !== undefined) {
    const content =
      pairs.length === 0
        ? `${incomplete} Add at least one complete channel/language pair.`
        : incomplete;
    await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    return;
  }

  if (pairs.length === 0) {
    await interaction.reply({
      content: 'Add at least one channel/language pair, e.g. channel-1 and language-1.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const seen = new Set<string>();
  for (const pair of pairs) {
    if (seen.has(pair.channel.id)) {
      await interaction.reply({
        content: `#${pair.channel.name} appears in more than one pair.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    seen.add(pair.channel.id);
  }

  const resolved: BulkPair[] = [];
  for (const pair of pairs) {
    const language = resolveLanguageCode(pair.language, provider.languages);
    if (language === undefined) {
      await interaction.reply({
        content: `Pair ${pair.index}: unknown language code "${pair.language}". Pick one from the autocomplete list.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    resolved.push({ ...pair, language });
  }

  const moved = resolved
    .map((pair) => pair.channel.id)
    .filter((channelId) => {
      const previous = getChannel(channelId);
      return previous !== undefined && previous.group_id !== group.id;
    });
  if (moved.length > 0) {
    deleteCopiesInvolvingChannels(moved);
    clearReplyCache();
  }
  upsertChannels(
    guild.id,
    resolved.map((pair) => ({
      channelId: pair.channel.id,
      groupId: group.id,
      lang: pair.language,
    })),
  );

  await interaction.reply({
    content: bulkBindSummary(group.name, resolved, provider.languages),
    flags: MessageFlags.Ephemeral,
  });
}

async function handleUnbind(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
  const guild = interaction.guild;
  if (guild === null) return;

  const channel = interaction.options.getChannel('channel', true, [
    ChannelType.GuildText,
    ChannelType.GuildAnnouncement,
  ]);
  const binding = getChannel(channel.id);

  if (binding === undefined) {
    await interaction.reply({ content: `#${channel.name} is not bound.`, flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  deleteChannel(channel.id);
  await deleteChannelWebhook(guild, channel.id);
  deleteCopiesByChannel(channel.id);
  clearReplyCache();
  await interaction.editReply(`Unbound #${channel.name}.`);
}

async function handleDelete(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
  const guild = interaction.guild;
  if (guild === null) return;

  const groupName = interaction.options.getString('group', true).trim();
  const group = getGroupByName(guild.id, groupName);

  if (group === undefined) {
    await interaction.reply({ content: `No group named "${groupName}".`, flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const channels = getGroupChannels(group.id);
  for (const channel of channels) {
    await deleteChannelWebhook(guild, channel.channel_id);
  }
  deleteCopiesInvolvingChannels(channels.map((channel) => channel.channel_id));
  clearReplyCache();
  deleteGroup(group.id);
  await interaction.editReply(`Deleted group "${group.name}".`);
}

async function handleList(
  interaction: ChatInputCommandInteraction<'cached'>,
  provider: TranslationProvider,
): Promise<void> {
  const guild = interaction.guild;
  if (guild === null) return;

  const groups = getGroupsByGuild(guild.id);
  if (groups.length === 0) {
    await interaction.reply({ content: 'No groups yet.', flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const groupsToResolve =
    groups.length > MAX_EMBED_FIELDS ? groups.slice(0, MAX_EMBED_FIELDS - 1) : groups;
  const entries: SyncListEntry[] = [];

  for (const group of groupsToResolve) {
    const channels = getGroupChannels(group.id);
    const lines: string[] = [];

    for (const channel of channels) {
      const resolved = await resolveGuildChannel(guild, channel.channel_id);
      const name = resolved?.name ?? channel.channel_id;
      const languageName = provider.languages.get(channel.lang) ?? channel.lang;
      lines.push(`#${name} — ${languageName} (${channel.lang})`);
    }

    entries.push({ name: group.name, lines });
  }

  await interaction.editReply({ embeds: [buildSyncListEmbed(entries, groups.length)] });
}

export async function handleInteraction(
  interaction: Interaction,
  provider: TranslationProvider,
): Promise<void> {
  if (interaction.isAutocomplete()) {
    await handleAutocomplete(interaction, provider);
    return;
  }

  if (!interaction.isChatInputCommand() || interaction.commandName !== 'sync') return;

  if (!interaction.inCachedGuild()) {
    await interaction.reply({
      content: 'This command only works in a server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  try {
    switch (interaction.options.getSubcommand()) {
      case 'create':
        await handleCreate(interaction);
        break;
      case 'bind':
        await handleBind(interaction, provider);
        break;
      case 'bind-bulk':
        await handleBindBulk(interaction, provider);
        break;
      case 'rename':
        await handleRename(interaction);
        break;
      case 'unbind':
        await handleUnbind(interaction);
        break;
      case 'delete':
        await handleDelete(interaction);
        break;
      case 'list':
        await handleList(interaction, provider);
        break;
      default:
        break;
    }
  } catch (error) {
    console.error('sync command failed:', error);
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: 'Something went wrong. Please try again.' });
      } else {
        await interaction.reply({
          content: 'Something went wrong. Please try again.',
          flags: MessageFlags.Ephemeral,
        });
      }
    } catch (replyError) {
      console.error('Failed to report command failure:', replyError);
    }
  }
}
