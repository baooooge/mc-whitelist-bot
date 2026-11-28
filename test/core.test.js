'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  sanitizeId,
  validateMcId,
  shouldApplyBedrockPrefix,
  formatFinalCommandId,
  buildCommand,
  formatMemberNickname,
  resolveEmbedColor,
  truncate,
  formatUserTag
} = require('../src/utils/minecraft');
const {
  MAX_FOLLOWUP_QUESTIONS,
  normalizeConfig,
  validateConfigInput,
  parseEnvContent,
  serializeEnv
} = require('../src/config');
const { createSessionStore } = require('../src/store/sessionStore');
const { EventEmitter } = require('events');
const { Events } = require('discord.js');
const { createBotManager } = require('../src/bot/client');
const { buildReviewPanelMessage, buildAdminReviewMessage, buildAnswerFields } = require('../src/bot/embeds');
const { safeDecode, isReviewAlreadyProcessed, encodeBoundedModalId } = require('../src/bot/interactions');
const { sendMcsmCommand, dispatchWhitelist } = require('../src/services/mcsm');
const { submitApplicationToGas, updateStatusInGas, syncHeadersToGas } = require('../src/services/gas');
const { createWebServer } = require('../src/web/server');

test('Minecraft ID validation and command formatting', () => {
  assert.deepEqual(validateMcId('Steve_123', false), { valid: true, cleanId: 'Steve_123' });
  assert.equal(validateMcId('ab', false).valid, false);
  assert.equal(validateMcId('Steve 123', false).valid, false);
  assert.equal(validateMcId('Steve\nwhitelist add hacker', false).valid, false);
  assert.equal(validateMcId('Steve;op', false).valid, false);
  assert.equal(validateMcId('Steve"bad', true).valid, false);

  // Bedrock Gamertag with spaces and accidental leading prefix
  assert.deepEqual(validateMcId('.Player One', true, { bedrockPrefix: '.' }), {
    valid: true,
    cleanId: 'Player One'
  });
  assert.equal(validateMcId('1StartsWithDigit', true).valid, false);
  assert.equal(validateMcId('Double  Space', true).valid, false);

  // CROSSPLAY adds prefix; BEDROCK_ONLY does NOT add prefix
  const crossplayCfg = { serverMode: 'CROSSPLAY', bedrockPrefix: '.', requireBedrockPrefix: true };
  const bedrockOnlyCfg = { serverMode: 'BEDROCK_ONLY', bedrockPrefix: '.', requireBedrockPrefix: false };
  const emptyPrefixCfg = { serverMode: 'CROSSPLAY', bedrockPrefix: '', requireBedrockPrefix: true };

  assert.equal(shouldApplyBedrockPrefix(true, crossplayCfg), true);
  assert.equal(shouldApplyBedrockPrefix(true, bedrockOnlyCfg), false);
  assert.equal(shouldApplyBedrockPrefix(true, emptyPrefixCfg), false);

  assert.equal(formatFinalCommandId('Player One', true, crossplayCfg), '".Player One"');
  assert.equal(formatFinalCommandId('Player One', true, bedrockOnlyCfg), '"Player One"');
  assert.equal(formatFinalCommandId('Steve', true, bedrockOnlyCfg), 'Steve');
  assert.equal(formatFinalCommandId('Steve', false, crossplayCfg), 'Steve');

  // Avoid $& replacement pitfalls
  assert.equal(buildCommand('whitelist add {name}', 'Test$&Id'), 'whitelist add Test$&Id');
  assert.equal(buildCommand('', 'Steve'), 'whitelist add Steve');

  // Nickname truncation <= 32 chars
  const nick = formatMemberNickname('VeryLongDiscordDisplayName (OldId)', 'Player One', true, crossplayCfg);
  assert.ok(nick.length <= 32);
  assert.ok(nick.endsWith(' (.Player One)'));

  assert.equal(resolveEmbedColor('#1a2b3c'), 0x1a2b3c);
  assert.equal(resolveEmbedColor('invalid', 0x123456), 0x123456);
  assert.equal(truncate('abcdef', 5), 'ab...');
  assert.equal(formatUserTag({ username: 'baoge', discriminator: '0' }), 'baoge');
  assert.equal(formatUserTag({ username: 'baoge', discriminator: '1234' }), 'baoge#1234');
  assert.equal(sanitizeId('..Alex', true, { bedrockPrefix: '.' }), 'Alex');
});

test('Config normalization, validation, and env serialization', () => {
  const normalized = normalizeConfig({
    serverName: 'TestSrv',
    serverMode: 'BEDROCK_ONLY',
    bedrockPrefix: '',
    embedColor: '#AABBCC',
    questions: [
      { id: 'q1', text: 'First?' },
      { id: 'q1', text: 'Duplicate?' }
    ]
  });

  assert.equal(normalized.bedrockPrefix, '');
  assert.equal(normalized.requireBedrockPrefix, false);
  assert.equal(normalized.enableBedrockSupport, true);
  assert.equal(normalized.questions[0].id, 'mcId');
  assert.equal(normalized.questions[1].id, 'q1');
  assert.equal(normalized.questions[2].id, 'q1_dup');

  const tooMany = Array.from({ length: MAX_FOLLOWUP_QUESTIONS + 1 }, (_, i) => ({
    id: `q_${i}`,
    text: `Question ${i}`
  }));
  const badRes = validateConfigInput({ serverName: 'S', questions: tooMany });
  assert.equal(badRes.valid, false);
  assert.ok(badRes.errors.some(e => e.includes(String(MAX_FOLLOWUP_QUESTIONS))));

  const invalidColorRes = validateConfigInput({ serverName: 'S', embedColor: 'red', questions: [] });
  assert.equal(invalidColorRes.valid, false);

  const parsed = parseEnvContent('FOO="bar=baz"\r\n# comment\r\nEMPTY=\r\nSINGLE=\'hello\'\r\n');
  assert.deepEqual(parsed, { FOO: 'bar=baz', EMPTY: '', SINGLE: 'hello' });

  const serialized = serializeEnv({ TOKEN: 'abc\ndef\r', PORT: '3000' });
  assert.equal(serialized, 'TOKEN=abcdef\nPORT=3000\n');
});

test('SessionStore persistence, locking, and timeout', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-wl-test-'));
  const sessionFile = path.join(tmpDir, 'sessions.json');

  try {
    const store1 = createSessionStore({ filePath: sessionFile, ttlMs: 5000 });
    store1.set('ch1', {
      userId: 'u1',
      platform: 'JAVA',
      rawMcId: 'Steve',
      phase: 'ASK_FOLLOWUP',
      currentStep: 0,
      editingIndex: null,
      questions: [{ id: 'q1', text: 'Why?' }],
      answers: {}
    });
    store1.clearAllTimers();

    const store2 = createSessionStore({ filePath: sessionFile, ttlMs: 5000 });
    const restored = store2.get('ch1');
    assert.equal(restored.userId, 'u1');
    assert.equal(restored.rawMcId, 'Steve');
    assert.equal(restored.phase, 'ASK_FOLLOWUP');

    assert.equal(store2.acquireLock('start:u1'), true);
    assert.equal(store2.acquireLock('start:u1'), false);
    store2.releaseLock('start:u1');
    assert.equal(store2.acquireLock('start:u1'), true);

    let timedOutId = null;
    const fastStore = createSessionStore({ filePath: path.join(tmpDir, 'fast.json'), ttlMs: 25 });
    fastStore.set('ch_fast', { userId: 'u2', phase: 'ASK_MC_ID', questions: [], answers: {} }, id => {
      timedOutId = id;
    });
    await new Promise(r => setTimeout(r, 80));
    assert.equal(timedOutId, 'ch_fast');
    fastStore.clearAllTimers();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Embed builders obey Discord field and customId limits', () => {
  const longQuestions = Array.from({ length: 25 }, (_, i) => ({
    id: `q_${i}`,
    text: `Question ${i} ` + 'x'.repeat(300)
  }));
  const answers = {};
  longQuestions.forEach(q => {
    answers[q.id] = 'A'.repeat(1500);
  });

  const session = {
    platform: 'BEDROCK',
    rawMcId: 'Player One',
    questions: longQuestions,
    answers
  };

  const reviewMsg = buildReviewPanelMessage(session, { serverName: 'Test' });
  const embedJson = reviewMsg.embeds[0].toJSON();
  assert.ok(embedJson.fields.length <= 25);
  for (const f of embedJson.fields) {
    assert.ok(f.name.length <= 256);
    assert.ok(f.value.length <= 1024);
  }
  const selectMenu = reviewMsg.components[0].toJSON().components[0];
  assert.ok(selectMenu.options.length <= 25);
  for (const opt of selectMenu.options) {
    assert.ok(opt.label.length <= 100);
  }

  const adminMsg = buildAdminReviewMessage({
    user: { id: '123456789012345678', username: 'player', discriminator: '0' },
    session,
    cleanMcId: 'Player One',
    config: { serverName: 'Test' }
  });
  const buttons = adminMsg.components[0].toJSON().components;
  for (const btn of buttons) {
    assert.ok(btn.custom_id.length <= 100);
  }

  // Total answer fields char budget stays <= 3800 so approval/rejection fields fit within 6000
  const answerFields = buildAnswerFields(longQuestions, answers);
  const totalChars = answerFields.reduce((sum, f) => sum + f.name.length + f.value.length, 0);
  assert.ok(totalChars <= 3800, `Expected <= 3800 chars, got ${totalChars}`);

  // Interaction helpers: safeDecode, bounded modal id, and duplicate review guard
  assert.equal(safeDecode('%E4%B'), '%E4%B');
  assert.equal(safeDecode('Player%20One'), 'Player One');
  const modalId = encodeBoundedModalId('reject_modal', '1234567890123456789', '中文玩家名字超級超級長到一定會超過一百字元的測試名字');
  assert.ok(modalId.length <= 100);
  const decodedPart = modalId.split(':').slice(2).join(':');
  assert.doesNotThrow(() => decodeURIComponent(decodedPart));

  assert.equal(isReviewAlreadyProcessed({ components: [], embeds: [] }), true);
  assert.equal(isReviewAlreadyProcessed({ components: [{}], embeds: [{ fields: [{ name: '審核結果', value: 'x' }] }] }), true);
  assert.equal(isReviewAlreadyProcessed({ components: [{}], embeds: [{ fields: [{ name: '遊戲 ID', value: 'Steve' }] }] }), false);
});

test('BotManager avoids reusing destroyed discord.js Client across token changes', async () => {
  const created = [];
  const attached = [];

  function makeFakeClient(idx) {
    const emitter = new EventEmitter();
    let ready = false;
    let destroyed = false;
    const fake = {
      idx,
      user: null,
      once: emitter.once.bind(emitter),
      off: emitter.off.bind(emitter),
      isReady: () => ready && !destroyed,
      login: async () => {
        ready = true;
        fake.user = { username: `Bot${idx}`, discriminator: '0' };
        queueMicrotask(() => emitter.emit(Events.ClientReady, fake));
      },
      destroy: async () => {
        destroyed = true;
        ready = false;
      }
    };
    created.push(fake);
    return fake;
  }

  const manager = createBotManager({
    createClientFn: () => makeFakeClient(created.length + 1),
    onClientCreated: c => attached.push(c.idx)
  });

  const c1 = await manager.login('token-1');
  assert.equal(c1.idx, 1);
  assert.equal(manager.isOnline(), true);
  assert.equal(manager.getTag(), 'Bot1');
  assert.deepEqual(attached, [1]);

  // Same token while online is a no-op (does not destroy Client #1)
  const c1Again = await manager.login('  token-1  ');
  assert.equal(c1Again, c1);
  assert.equal(created.length, 1);
  assert.equal(manager.isOnline(), true);

  // New token destroys Client #1 and creates a brand-new Client #2
  const c2 = await manager.login('token-2');
  assert.equal(c2.idx, 2);
  assert.equal(created.length, 2);
  assert.equal(c1.isReady(), false);
  assert.equal(c2.isReady(), true);
  assert.equal(manager.getTag(), 'Bot2');
  assert.deepEqual(attached, [1, 2]);
});

test('MCSManager command verification and instance routing', async () => {
  const calls = [];
  const mockFetchOk = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 200, data: { instanceUuid: 'u1' } })
    };
  };

  const okRes = await sendMcsmCommand('uuid-1', 'daemon-1', 'whitelist add Steve', {
    baseUrl: 'http://127.0.0.1:23333',
    apiKey: 'secret',
    fetchImpl: mockFetchOk
  });
  assert.equal(okRes.ok, true);
  assert.equal(calls[0].init.headers['X-Requested-With'], 'XMLHttpRequest');

  const mockFetchMcsmError = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ status: 500, data: 'Instance is not running' })
  });
  const errRes = await sendMcsmCommand('uuid-1', '', 'whitelist add Steve', {
    baseUrl: 'http://127.0.0.1:23333',
    apiKey: 'secret',
    fetchImpl: mockFetchMcsmError
  });
  assert.equal(errRes.ok, false);
  assert.match(errRes.error, /not running/);

  const dispatchedUrls = [];
  const cfg = {
    serverMode: 'CROSSPLAY',
    bedrockPrefix: '.',
    requireBedrockPrefix: true,
    bedrockCommandTemplate: 'whitelist add {name}',
    javaCommandTemplate: 'whitelist add {name}',
    instances: [
      { name: 'Survival', instanceUuid: 'uuid-all', daemonId: 'd1', target: 'ALL' },
      { name: 'Modded', instanceUuid: 'uuid-java', daemonId: 'd2', target: 'JAVA_ONLY' },
      { name: 'Bedrock', instanceUuid: 'uuid-be', daemonId: 'd3', target: 'BEDROCK_ONLY' }
    ]
  };

  const dispatchRes = await dispatchWhitelist(cfg, true, 'Player One', {
    baseUrl: 'http://127.0.0.1:23333',
    apiKey: 'secret',
    fetchImpl: async url => {
      dispatchedUrls.push(url);
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: 200, data: {} }) };
    }
  });

  assert.equal(dispatchRes.matchedCount, 2);
  assert.equal(dispatchRes.succeeded.length, 2);
  assert.equal(dispatchRes.failed.length, 0);
  assert.ok(dispatchedUrls.every(u => !u.includes('uuid-java')));
});

test('GAS payload includes platform, headers, and mcId', async () => {
  const sent = [];
  const mockFetch = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: 'success' })
    };
  };

  const cfg = { questions: [{ id: 'mcId', text: 'ID' }, { id: 'q1', text: 'Why join?' }] };
  const submitRes = await submitApplicationToGas({
    userTag: 'tester',
    userId: '111',
    mcId: 'Steve',
    platform: 'BEDROCK',
    answers: ['For fun'],
    config: cfg
  }, { webhookUrl: 'https://example.com/gas', fetchImpl: mockFetch });

  assert.equal(submitRes.ok, true);
  assert.equal(sent[0].action, 'SUBMIT');
  assert.equal(sent[0].platform, 'BEDROCK');
  assert.equal(sent[0].headers[8], 'Why join?');

  await updateStatusInGas({
    userId: '111',
    mcId: 'Steve',
    status: '已批准',
    reviewer: 'admin'
  }, { webhookUrl: 'https://example.com/gas', fetchImpl: mockFetch });
  assert.equal(sent[1].mcId, 'Steve');

  await syncHeadersToGas(cfg, { webhookUrl: 'https://example.com/gas', fetchImpl: mockFetch });
  assert.equal(sent[2].action, 'SYNC_HEADERS');
});

test('Web server smoke test: first-run setup, session login, settings validation, and password change', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-wl-auth-'));
  const authFilePath = path.join(tmpDir, 'auth.json');

  const mockClient = { isReady: () => false, user: null };
  const app = createWebServer({
    client: mockClient,
    loginBot: async () => {},
    deployApplyPanel: async () => ({ success: true }),
    runningPort: 3000,
    authFilePath
  });

  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Minecraft Whitelist Control Center'));

    // 1. Before setup: needsSetup=true, /api/settings blocked
    const statusBefore = await (await fetch(`${baseUrl}/api/auth/status`)).json();
    assert.deepEqual(statusBefore, { needsSetup: true, authenticated: false, username: null });

    const beforeSetupSettings = await fetch(`${baseUrl}/api/settings`);
    assert.equal(beforeSetupSettings.status, 401);
    assert.equal((await beforeSetupSettings.json()).code, 'SETUP_REQUIRED');

    // 2. Reject invalid setup (short password / mismatch)
    const badSetup1 = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: '123', confirmPassword: '123' })
    });
    assert.equal(badSetup1.status, 400);

    const badSetup2 = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'secret123', confirmPassword: 'different' })
    });
    assert.equal(badSetup2.status, 400);

    // 3. First-run setup succeeds and issues HttpOnly cookie; password is NOT stored in plaintext
    const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'baoge', password: 'secret123', confirmPassword: 'secret123' })
    });
    assert.equal(setupRes.status, 200);
    const setupCookie = setupRes.headers.get('set-cookie').split(';')[0];
    assert.ok(setupCookie.startsWith('mc_wl_session='));

    const storedAuthRaw = fs.readFileSync(authFilePath, 'utf-8');
    assert.ok(!storedAuthRaw.includes('secret123'));
    assert.ok(JSON.parse(storedAuthRaw).passwordHash);

    // 4. Second setup attempt is rejected with 403
    const repeatSetup = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'hacker', password: 'password123', confirmPassword: 'password123' })
    });
    assert.equal(repeatSetup.status, 403);

    // 5. Authenticated requests succeed; invalid config returns 400
    const settingsRes = await fetch(`${baseUrl}/api/settings`, {
      headers: { Cookie: setupCookie }
    });
    assert.equal(settingsRes.status, 200);
    const settingsJson = await settingsRes.json();
    assert.equal(settingsJson.username, 'baoge');
    assert.equal(settingsJson.botOnline, false);
    assert.ok(settingsJson.config.serverName);

    const badPost = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: setupCookie },
      body: JSON.stringify({ config: { serverName: '', embedColor: 'not-a-hex' } })
    });
    assert.equal(badPost.status, 400);

    // 6. Logout invalidates session
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: setupCookie }
    });
    assert.equal(logoutRes.status, 200);

    const afterLogoutSettings = await fetch(`${baseUrl}/api/settings`, {
      headers: { Cookie: setupCookie }
    });
    assert.equal(afterLogoutSettings.status, 401);

    // 7. Login rejects wrong password and accepts valid credentials
    const wrongLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'baoge', password: 'wrong-password' })
    });
    assert.equal(wrongLogin.status, 401);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'baoge', password: 'secret123' })
    });
    assert.equal(loginRes.status, 200);
    const loginCookie = loginRes.headers.get('set-cookie').split(';')[0];

    // 8. Change username & password
    const badChange = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: loginCookie },
      body: JSON.stringify({
        currentPassword: 'wrong',
        newUsername: 'baoge2',
        newPassword: 'newpassword123',
        confirmPassword: 'newpassword123'
      })
    });
    assert.equal(badChange.status, 401);

    const changeRes = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: loginCookie },
      body: JSON.stringify({
        currentPassword: 'secret123',
        newUsername: 'baoge2',
        newPassword: 'newpassword123',
        confirmPassword: 'newpassword123'
      })
    });
    assert.equal(changeRes.status, 200);
    const rotatedCookie = changeRes.headers.get('set-cookie').split(';')[0];

    // Old password rejected, new password accepted
    const oldLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'baoge2', password: 'secret123' })
    });
    assert.equal(oldLogin.status, 401);

    const newSettings = await fetch(`${baseUrl}/api/settings`, {
      headers: { Cookie: rotatedCookie }
    });
    assert.equal(newSettings.status, 200);
    assert.equal((await newSettings.json()).username, 'baoge2');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await new Promise(resolve => server.close(resolve));
  }
});
