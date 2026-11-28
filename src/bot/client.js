'use strict';

const { Client, GatewayIntentBits, Partials, Events } = require('discord.js');
const { getConfig } = require('../config');
const { buildApplyPanelMessage } = require('./embeds');
const { formatUserTag } = require('../utils/minecraft');

function createDiscordClient() {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.DirectMessages
    ],
    partials: [Partials.Channel, Partials.Message]
  });

  client.on('error', err => {
    console.error('[Discord Client Error]', err);
  });

  client.on(Events.ClientReady, readyClient => {
    console.log(`[Bot Online] Tag: ${formatUserTag(readyClient.user)}`);
  });

  return client;
}

function awaitClientReady(client, cleanToken, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      client.off(Events.ClientReady, onReady);
    };

    const onReady = readyClient => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(readyClient);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Discord Bot 連線逾時，請檢查網路或 Token。'));
    }, timeoutMs);

    client.once(Events.ClientReady, onReady);

    Promise.resolve(client.login(cleanToken)).catch(err => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
  });
}

async function deployApplyPanel(client) {
  if (!client || !client.isReady()) {
    throw new Error('Bot is offline. Please check DISCORD_TOKEN.');
  }

  const channelId = String(process.env.APPLY_PANEL_CHANNEL_ID || '').trim();
  if (!channelId) {
    throw new Error('APPLY_PANEL_CHANNEL_ID is empty.');
  }

  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    throw new Error('Target channel not found or not text-based.');
  }

  const config = getConfig();
  await channel.send(buildApplyPanelMessage(config));
  return { success: true, channelName: channel.name };
}

function createBotManager({ createClientFn = createDiscordClient, onClientCreated } = {}) {
  let currentClient = null;
  let currentToken = '';
  let queue = Promise.resolve();

  function login(token, timeoutMs = 15000) {
    const task = queue.catch(() => {}).then(async () => {
      const cleanToken = String(token || '').trim();
      if (!cleanToken) {
        throw new Error('DISCORD_TOKEN 為空。');
      }

      if (currentClient && currentClient.isReady() && currentToken === cleanToken) {
        return currentClient;
      }

      if (currentClient) {
        await Promise.resolve(currentClient.destroy()).catch(() => {});
        currentClient = null;
        currentToken = '';
      }

      const nextClient = createClientFn();
      if (typeof onClientCreated === 'function') {
        onClientCreated(nextClient);
      }

      try {
        await awaitClientReady(nextClient, cleanToken, timeoutMs);
        currentClient = nextClient;
        currentToken = cleanToken;
        return nextClient;
      } catch (err) {
        await Promise.resolve(nextClient.destroy()).catch(() => {});
        currentClient = null;
        currentToken = '';
        throw err;
      }
    });

    queue = task;
    return task;
  }

  async function destroy() {
    if (currentClient) {
      await Promise.resolve(currentClient.destroy()).catch(() => {});
      currentClient = null;
      currentToken = '';
    }
  }

  return {
    getClient: () => currentClient,
    isOnline: () => Boolean(currentClient && currentClient.isReady()),
    getTag: () => (currentClient && currentClient.user ? formatUserTag(currentClient.user) : null),
    login,
    deployApplyPanel: () => deployApplyPanel(currentClient),
    destroy
  };
}

module.exports = {
  createDiscordClient,
  createBotManager,
  deployApplyPanel
};
