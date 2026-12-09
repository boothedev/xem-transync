// Deterministic, credential-free environment for the test suite. Real env
// values win over the repo's .env, so tests never depend on local credentials.
process.env.DISCORD_TOKEN = 'test-discord-token';
process.env.TRANSLATOR_PROVIDER = 'azure';
process.env.AZURE_TRANSLATOR_KEY = 'test-azure-key';
process.env.AZURE_TRANSLATOR_REGION = 'test-azure-region';
process.env.GOOGLE_TRANSLATE_API_KEY = 'test-google-key';
process.env.DEEPL_AUTH_KEY = 'test-deepl-key';
process.env.DB_PATH = ':memory:';
