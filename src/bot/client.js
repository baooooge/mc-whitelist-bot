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

const loginQueues = new WeakMap();

async function performLogin(client, token, timeoutMs) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) {
    throw new Error('DISCORD_TOKEN 為空。');
  }

  if (client.isReady() || client.token) {
    await client.destroy();
  }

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

    client.login(cleanToken).catch(err => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
  });
}

function loginBot(client, token, timeoutMs = 15000) {
  const prev = loginQueues.get(client) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => performLogin(client, token, timeoutMs));
  loginQueues.set(client, next);
  return next;
}

async function deployApplyPanel(client) {
  if (!client.isReady()) {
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

module.exports = {
  createDiscordClient,
  loginBot,
  deployApplyPanel
};
