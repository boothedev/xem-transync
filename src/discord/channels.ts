import type { Guild, GuildBasedChannel } from 'discord.js';

/**
 * Resolves a guild channel by id, reading discord.js's cache first and treating
 * an unavailable channel as absent rather than an error.
 */
export async function resolveGuildChannel(
  guild: Guild,
  channelId: string,
): Promise<GuildBasedChannel | null> {
  const cached = guild.channels.cache.get(channelId);
  if (cached !== undefined) return cached;
  return guild.channels.fetch(channelId).catch(() => null);
}
