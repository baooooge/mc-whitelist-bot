'use strict';

const express = require('express');
const os = require('os');
const path = require('path');
const {
  ROOT_DIR,
  getConfig,
  saveConfig,
  validateConfigInput,
  parseEnvFile,
  writeEnvFile
} = require('../config');
const { syncHeadersToGas } = require('../services/gas');
const { formatUserTag } = require('../utils/minecraft');
const { createAuthManager } = require('./auth');

function createWebServer({ botManager, client, loginBot, deployApplyPanel, runningPort, runningHost, authFilePath, authManager } = {}) {
  const app = express();
  const activePort = Number(runningPort || process.env.PORT) || 3000;
  const activeHost = String(runningHost || process.env.HOST || '127.0.0.1').trim() || '127.0.0.1';
  const auth = authManager || createAuthManager({ filePath: authFilePath });

  const getBotOnline = () => (botManager ? botManager.isOnline() : Boolean(client && client.isReady()));
  const getBotTag = () => (botManager ? botManager.getTag() : (client && client.user ? formatUserTag(client.user) : null));
  const triggerLogin = token => {
    if (botManager) return botManager.login(token);
    if (client && loginBot) return loginBot(client, token);
    return Promise.resolve();
  };
  const triggerDeployPanel = () => {
    if (botManager) return botManager.deployApplyPanel();
    return deployApplyPanel(client);
  };

  app.locals.auth = auth;

  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(path.join(ROOT_DIR, 'public')));

  function requireAuth(req, res, next) {
    if (!auth.isInitialized()) {
      return res.status(401).json({
        status: 'error',
        code: 'SETUP_REQUIRED',
        message: '尚未建立管理員帳號，請先完成初次設定。'
      });
    }

    const found = auth.getSessionFromRequest(req);
    if (!found) {
      return res.status(401).json({
        status: 'error',
        code: 'UNAUTHORIZED',
        message: '請先登入控制台。'
      });
    }

    req.authSession = found;
    return next();
  }

  app.get('/api/auth/status', (req, res) => {
    const initialized = auth.isInitialized();
    const found = initialized ? auth.getSessionFromRequest(req) : null;
    res.json({
      needsSetup: !initialized,
      authenticated: Boolean(found),
      username: found ? found.session.username : null
    });
  });

  app.post('/api/auth/setup', (req, res) => {
    const { username, password, confirmPassword } = req.body || {};
    if (confirmPassword !== undefined && password !== confirmPassword) {
      return res.status(400).json({ status: 'error', message: '兩次輸入的密碼不一致。' });
    }

    const result = auth.setupAccount(username, password);
    if (!result.ok) {
      return res.status(result.status || 400).json({ status: 'error', message: result.error });
    }

    const token = auth.createSession(result.username);
    res.setHeader('Set-Cookie', auth.buildSessionCookie(token));
    return res.json({ status: 'success', username: result.username });
  });

  app.post('/api/auth/login', (req, res) => {
    if (!auth.isInitialized()) {
      return res.status(400).json({
        status: 'error',
        code: 'SETUP_REQUIRED',
        message: '尚未建立管理員帳號，請先完成初次設定。'
      });
    }

    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const limit = auth.checkRateLimit(ip);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      return res.status(429).json({
        status: 'error',
        message: `登入失敗次數過多，請於 ${limit.retryAfterSec} 秒後再試。`
      });
    }

    const { username, password } = req.body || {};
    if (!auth.verifyCredentials(username, password)) {
      auth.recordLoginFailure(ip);
      return res.status(401).json({ status: 'error', message: '帳號或密碼錯誤。' });
    }

    auth.resetLoginFailure(ip);
    const cleanUsername = String(username).trim();
    const token = auth.createSession(cleanUsername);
    res.setHeader('Set-Cookie', auth.buildSessionCookie(token));
    return res.json({ status: 'success', username: cleanUsername });
  });

  app.post('/api/auth/logout', (req, res) => {
    const found = auth.getSessionFromRequest(req);
    if (found) {
      auth.destroySession(found.token);
    }
    res.setHeader('Set-Cookie', auth.buildClearCookie());
    res.json({ status: 'success' });
  });

  app.post('/api/auth/change-password', requireAuth, (req, res) => {
    const { currentPassword, newUsername, newPassword, confirmPassword } = req.body || {};
    if (confirmPassword !== undefined && newPassword !== confirmPassword) {
      return res.status(400).json({ status: 'error', message: '兩次輸入的新密碼不一致。' });
    }

    const result = auth.changeAccount(currentPassword, newUsername, newPassword);
    if (!result.ok) {
      return res.status(result.status || 400).json({ status: 'error', message: result.error });
    }

    const token = auth.createSession(result.username);
    res.setHeader('Set-Cookie', auth.buildSessionCookie(token));
    return res.json({ status: 'success', username: result.username });
  });

  app.get('/api/bot/status', requireAuth, (req, res) => {
    res.json({
      botOnline: getBotOnline(),
      botTag: getBotTag()
    });
  });

  app.get('/api/settings', requireAuth, (req, res) => {
    const envData = parseEnvFile();
    res.json({
      config: getConfig(),
      env: envData,
      botOnline: getBotOnline(),
      botTag: getBotTag(),
      host: String(process.env.HOST || '127.0.0.1').trim() || '127.0.0.1',
      port: activePort,
      authEnabled: auth.isInitialized(),
      username: req.authSession.session.username
    });
  });

  app.post('/api/settings', requireAuth, async (req, res) => {
    try {
      const { config: newConfig, env: newEnv, autoDeployPanel } = req.body || {};

      if (newConfig !== undefined) {
        const validation = validateConfigInput(newConfig);
        if (!validation.valid) {
          return res.status(400).json({
            status: 'error',
            message: validation.errors.join(' '),
            errors: validation.errors
          });
        }
        saveConfig(validation.normalized);
      }

      const prevToken = String(process.env.DISCORD_TOKEN || '').trim();
      const prevPort = String(activePort);
      const prevHost = activeHost;

      if (newEnv && typeof newEnv === 'object' && !Array.isArray(newEnv)) {
        const mergedEnv = { ...parseEnvFile(), ...newEnv };
        writeEnvFile(mergedEnv);
      }

      const portChanged = Boolean(
        newEnv &&
        newEnv.PORT !== undefined &&
        String(newEnv.PORT).trim() !== '' &&
        String(newEnv.PORT).trim() !== prevPort
      );

      const hostChanged = Boolean(
        newEnv &&
        newEnv.HOST !== undefined &&
        String(newEnv.HOST).trim() !== '' &&
        String(newEnv.HOST).trim() !== prevHost
      );

      const restartRequired = portChanged || hostChanged;

      let loginError = null;
      const incomingToken = String(newEnv?.DISCORD_TOKEN ?? process.env.DISCORD_TOKEN ?? '').trim();
      if ((botManager || (client && loginBot)) && incomingToken) {
        const tokenChanged = newEnv?.DISCORD_TOKEN !== undefined && incomingToken !== prevToken;
        if (!getBotOnline() || tokenChanged) {
          try {
            await triggerLogin(incomingToken);
          } catch (err) {
            loginError = err?.message || 'Discord 登入失敗';
            console.error('[Discord Error]', loginError);
          }
        }
      }

      let panelResult = null;
      if (autoDeployPanel === true && getBotOnline() && process.env.APPLY_PANEL_CHANNEL_ID) {
        try {
          panelResult = await triggerDeployPanel();
        } catch (pErr) {
          panelResult = { error: pErr.message };
        }
      }

      res.json({
        status: 'success',
        botOnline: getBotOnline(),
        botTag: getBotTag(),
        loginError,
        panelResult,
        portChanged,
        hostChanged,
        restartRequired
      });
    } catch (err) {
      res.status(500).json({ status: 'error', message: err.message });
    }
  });

  app.post('/api/send-panel', requireAuth, async (req, res) => {
    try {
      const result = await triggerDeployPanel();
      res.json({ status: 'success', result });
    } catch (err) {
      res.status(400).json({ status: 'error', message: err.message });
    }
  });

  app.post('/api/sync-headers', requireAuth, async (req, res) => {
    try {
      const result = await syncHeadersToGas(getConfig());
      if (!result.ok) {
        return res.status(400).json({ status: 'error', message: result.error || '同步失敗' });
      }
      res.json({ status: 'success', result });
    } catch (err) {
      res.status(500).json({ status: 'error', message: err.message });
    }
  });

  return app;
}

function startWebServer(app, options = {}) {
  const port = Number(options.port ?? process.env.PORT) || 3000;
  const host = String(options.host ?? process.env.HOST ?? '127.0.0.1').trim() || '127.0.0.1';

  const server = app.listen(port, host, () => {
    const displayHost = host === '0.0.0.0' ? 'localhost' : host;
    console.log(`[Dashboard] Listening: http://${displayHost}:${port}`);

    if (host === '0.0.0.0') {
      const interfaces = os.networkInterfaces();
      for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
          if (iface.family === 'IPv4' && !iface.internal) {
            console.log(`[Dashboard] Network: http://${iface.address}:${port}`);
          }
        }
      }
    }

    if (app.locals?.auth && !app.locals.auth.isInitialized()) {
      console.log('[Auth] 尚未建立管理員帳號，首次開啟網頁將引導設定帳號密碼。');
    }
  });

  return server;
}

module.exports = {
  createWebServer,
  startWebServer
};
