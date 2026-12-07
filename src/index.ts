import { Client, Events, GatewayIntentBits } from 'discord.js';
import { COMMANDS } from './commands.js';
import { config } from './config.js';
import { registerEventHandlers } from './events.js';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

registerEventHandlers(client);

client.once(Events.ClientReady, async (readyClient) => {
  try {
    await readyClient.application.commands.set(COMMANDS);
  } catch (error) {
    console.error('Failed to register slash commands:', error);
    process.exit(1);
  }
  console.log('ready');
});

client.login(config.discordToken).catch((error: unknown) => {
  console.error('Failed to log in:', error);
  process.exit(1);
});
