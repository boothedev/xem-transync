import { Client, Events, GatewayIntentBits, Partials } from 'discord.js';
import { COMMANDS, handleInteraction } from './discord/commands.js';
import { config } from './config.js';
import { registerEventHandlers } from './discord/events.js';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Message, Partials.Channel],
});

registerEventHandlers(client);

client.on(Events.InteractionCreate, (interaction) => {
  void handleInteraction(interaction).catch((error: unknown) =>
    console.error('interactionCreate handler failed:', error),
  );
});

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
