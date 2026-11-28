'use strict';

require('dotenv').config();
const { Events } = require('discord.js');
const { loadConfig } = require('./src/config');
const { createSessionStore } = require('./src/store/sessionStore');
const { createDiscordClient, loginBot, deployApplyPanel } = require('./src/bot/client');
const { registerInteractionHandler } = require('./src/bot/interactions');
const { registerMessageHandler } = require('./src/bot/messages');
const { createWebServer, startWebServer } = require('./src/web/server');

loadConfig();

const sessionStore = createSessionStore();
const client = createDiscordClient();

async function handleSessionTimeout(channelId) {
  const existed = sessionStore.delete(channelId);
  if (!existed) return;

  try {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (channel && channel.isTextBased()) {
      await channel.send('申請已超時（15 分鐘未操作），頻道即將關閉。').catch(() => {});
      setTimeout(() => {
        channel.delete().catch(() => {});
      }, 5000);
    }
  } catch (err) {
    console.error('[Session Timeout Cleanup Error]', err);
  }
}

registerInteractionHandler(client, { sessionStore, handleSessionTimeout });
registerMessageHandler(client, { sessionStore, handleSessionTimeout });

client.once(Events.ClientReady, () => {
  sessionStore.restoreAll(handleSessionTimeout);
});

const app = createWebServer({
  client,
  loginBot,
  deployApplyPanel,
  runningPort: Number(process.env.PORT) || 3000,
  runningHost: String(process.env.HOST || '127.0.0.1').trim() || '127.0.0.1'
});
const server = startWebServer(app);

if (process.env.DISCORD_TOKEN) {
  loginBot(client, process.env.DISCORD_TOKEN).catch(err => {
    console.error('[Discord Error]', err.message);
  });
}

function shutdown(signal) {
  console.log(`[Shutdown] Received ${signal}, cleaning up...`);
  sessionStore.clearAllTimers();
  server.close(() => {
    client.destroy();
    process.exit(0);
  });
  setTimeout(() => {
    client.destroy();
    process.exit(0);
  }, 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
