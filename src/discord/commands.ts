import {
  ChannelType,
  EmbedBuilder,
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
  type Group,
} from '../db/index.js';
import { languages } from '../translate/languages.js';
import { deleteChannelWebhook } from './webhooks.js';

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
      .setDescription('Bind a channel to an existing sync group')
      .addChannelOption((option) =>
        option
          .setName('channel')
          .setDescription('Channel to bind')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
          .setRequired(true),
      )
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
      ),
  )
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
          .setMaxLength(32)
          .setRequired(true),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand.setName('list').setDescription('List sync groups and their channels'),
  );

export const COMMANDS: ApplicationCommandDataResolvable[] = [syncCommand.toJSON()];

const MAX_EMBED_FIELDS = 25;

const canonicalLanguages = new Map(
  [...languages.keys()].map((code) => [code.toLowerCase(), code]),
);

function resolveLanguage(input: string): string | undefined {
  if (languages.has(input)) return input;
  return canonicalLanguages.get(input.toLowerCase());
}

function languageLabel(code: string): string {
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

async function handleAutocomplete(interaction: AutocompleteInteraction): Promise<void> {
  if (interaction.commandName !== 'sync') return;

  const focused = interaction.options.getFocused(true);

  if (focused.name === 'language') {
    const query = String(focused.value).toLowerCase();
    const choices = [...languages.entries()]
      .filter(
        ([code, name]) =>
          code.toLowerCase().startsWith(query) || name.toLowerCase().startsWith(query),
      )
      .slice(0, 25)
      .map(([code, name]) => ({ name: `${name} (${code})`, value: code }));
    await interaction.respond(choices);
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
      ephemeral: true,
    });
    return;
  }

  if (getGroupByName(guild.id, groupName) !== undefined) {
    await interaction.reply({
      content: `Group "${groupName}" already exists.`,
      ephemeral: true,
    });
    return;
  }

  insertGroup(guild.id, groupName);
  await interaction.reply({
    content: `Created group "${groupName}".`,
    ephemeral: true,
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
      ephemeral: true,
    });
    return;
  }

  const group = getGroupByName(guild.id, oldName);
  if (group === undefined) {
    await interaction.reply({ content: `No group named "${oldName}".`, ephemeral: true });
    return;
  }

  if (group.name === newName) {
    await interaction.reply({
      content: `Renamed group "${group.name}" to "${newName}".`,
      ephemeral: true,
    });
    return;
  }

  const conflict = getGroupByName(guild.id, newName);
  if (conflict !== undefined && conflict.id !== group.id) {
    await interaction.reply({
      content: `A group named "${newName}" already exists.`,
      ephemeral: true,
    });
    return;
  }

  renameGroup(group.id, newName);
  await interaction.reply({
    content: `Renamed group "${group.name}" to "${newName}".`,
    ephemeral: true,
  });
}

async function handleBind(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
  const guild = interaction.guild;
  if (guild === null) return;

  const channel = interaction.options.getChannel('channel', true, [
    ChannelType.GuildText,
    ChannelType.GuildAnnouncement,
  ]);

  const groupName = interaction.options.getString('group', true).trim();
  if (groupName.length === 0) {
    await interaction.reply({ content: 'Group name cannot be empty.', ephemeral: true });
    return;
  }

  const group = getGroupByName(guild.id, groupName);
  if (group === undefined) {
    await interaction.reply({
      content: `No group named "${groupName}". Create it with /sync create first.`,
      ephemeral: true,
    });
    return;
  }

  const language = resolveLanguage(interaction.options.getString('language', true));
  if (language === undefined) {
    await interaction.reply({
      content: 'Unknown language code. Pick one from the autocomplete list.',
      ephemeral: true,
    });
    return;
  }

  upsertChannel(guild.id, channel.id, group.id, language);

  await interaction.reply({
    content: `Bound #${channel.name} to group "${group.name}" (${languageLabel(language)}).`,
    ephemeral: true,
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
    await interaction.reply({ content: `#${channel.name} is not bound.`, ephemeral: true });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  deleteChannel(channel.id);
  await deleteChannelWebhook(guild, channel.id);
  deleteCopiesByChannel(channel.id);
  await interaction.editReply(`Unbound #${channel.name}.`);
}

async function handleDelete(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
  const guild = interaction.guild;
  if (guild === null) return;

  const groupName = interaction.options.getString('group', true);
  const group = getGroupByName(guild.id, groupName);

  if (group === undefined) {
    await interaction.reply({ content: `No group named "${groupName}".`, ephemeral: true });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const channels = getGroupChannels(group.id);
  for (const channel of channels) {
    await deleteChannelWebhook(guild, channel.channel_id);
  }
  deleteCopiesInvolvingChannels(channels.map((channel) => channel.channel_id));
  deleteGroup(group.id);
  await interaction.editReply(`Deleted group "${group.name}".`);
}

async function handleList(interaction: ChatInputCommandInteraction<'cached'>): Promise<void> {
  const guild = interaction.guild;
  if (guild === null) return;

  const groups = getGroupsByGuild(guild.id);
  if (groups.length === 0) {
    await interaction.reply({ content: 'No groups yet.', ephemeral: true });
    return;
  }

  await interaction.deferReply({ ephemeral: true });

  const embed = new EmbedBuilder().setTitle('Sync groups').setColor(0x5865f2);
  const shownGroups =
    groups.length > MAX_EMBED_FIELDS ? groups.slice(0, MAX_EMBED_FIELDS - 1) : groups;

  for (const group of shownGroups) {
    const channels = getGroupChannels(group.id);
    const lines: string[] = [];

    for (const channel of channels) {
      const cached = guild.channels.cache.get(channel.channel_id);
      const resolved =
        cached ?? (await guild.channels.fetch(channel.channel_id).catch(() => null));
      const name = resolved?.name ?? channel.channel_id;
      const languageName = languages.get(channel.lang) ?? channel.lang;
      lines.push(`#${name} — ${languageName} (${channel.lang})`);
    }

    embed.addFields({
      name: group.name,
      value: lines.length === 0 ? 'No channels.' : lines.join('\n').slice(0, 1_024),
    });
  }

  if (groups.length > shownGroups.length) {
    embed.addFields({
      name: '…',
      value: `…and ${groups.length - shownGroups.length} more groups`,
    });
  }

  await interaction.editReply({ embeds: [embed] });
}

export async function handleInteraction(interaction: Interaction): Promise<void> {
  if (interaction.isAutocomplete()) {
    await handleAutocomplete(interaction);
    return;
  }

  if (!interaction.isChatInputCommand() || interaction.commandName !== 'sync') return;

  if (!interaction.inCachedGuild()) {
    await interaction.reply({
      content: 'This command only works in a server.',
      ephemeral: true,
    });
    return;
  }

  try {
    switch (interaction.options.getSubcommand()) {
      case 'create':
        await handleCreate(interaction);
        break;
      case 'bind':
        await handleBind(interaction);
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
        await handleList(interaction);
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
          ephemeral: true,
        });
      }
    } catch (replyError) {
      console.error('Failed to report command failure:', replyError);
    }
  }
}
