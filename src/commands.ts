import type { ApplicationCommandDataResolvable } from 'discord.js';

// Slash commands are registered globally on ready. Filled in by the follow-up
// implementation; kept as an exported array so the registration interface is stable.
export const COMMANDS: ApplicationCommandDataResolvable[] = [];
