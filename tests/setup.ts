// Deterministic, credential-free environment for the test suite.
process.env.DISCORD_TOKEN = 'test-discord-token';
process.env.AZURE_TRANSLATOR_KEY = 'test-azure-key';
process.env.AZURE_TRANSLATOR_REGION = 'test-azure-region';
process.env.DB_PATH = ':memory:';
