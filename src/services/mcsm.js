'use strict';

const { formatFinalCommandId, buildCommand } = require('../utils/minecraft');

async function sendMcsmCommand(instanceUuid, daemonId, command, options = {}) {
  const baseUrl = String(options.baseUrl ?? process.env.MCSM_URL ?? '').trim().replace(/\/+$/, '');
  const apiKey = String(options.apiKey ?? process.env.MCSM_API_KEY ?? '').trim();
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10000;

  if (!instanceUuid || !command) {
    return { ok: false, error: '缺少實例 UUID 或指令內容。' };
  }
  if (!baseUrl || !apiKey) {
    return { ok: false, error: '尚未設定 MCSM_URL 或 MCSM_API_KEY。' };
  }

  try {
    const endpoint = new URL(`${baseUrl}/api/protected_instance/command`);
    endpoint.searchParams.set('apikey', apiKey);
    endpoint.searchParams.set('uuid', String(instanceUuid).trim());
    if (daemonId && String(daemonId).trim() !== '') {
      endpoint.searchParams.set('daemonId', String(daemonId).trim());
    }
    endpoint.searchParams.set('command', command);

    console.log(`[MCSM Execute] Daemon: ${daemonId || 'Local'} | Instance: ${instanceUuid} | Command: "${command}"`);

    const res = await fetchImpl(endpoint.toString(), {
      method: 'GET',
      headers: {
        'X-Requested-With': 'XMLHttpRequest'
      },
      signal: AbortSignal.timeout(timeoutMs)
    });

    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }

    if (res.ok && typeof data === 'object' && data !== null && data.status === 200) {
      return { ok: true, status: 200, data };
    }

    const errorDetail = typeof data === 'object' && data !== null
      ? (typeof data.data === 'string' ? data.data : (data.message || `MCSM status ${data.status ?? res.status}`))
      : (res.statusText || `HTTP ${res.status}`);

    return {
      ok: false,
      status: (typeof data === 'object' && data !== null && data.status) || res.status,
      error: errorDetail,
      data
    };
  } catch (err) {
    console.error('[MCSM Error]', err);
    return {
      ok: false,
      error: err?.message || 'MCSManager 連線失敗'
    };
  }
}

async function dispatchWhitelist(config, isBedrock, cleanMcId, options = {}) {
  const targetCommandId = formatFinalCommandId(cleanMcId, isBedrock, config);
  const cmdTemplate = isBedrock
    ? (config.bedrockCommandTemplate || 'whitelist add {name}')
    : (config.javaCommandTemplate || 'whitelist add {name}');
  const finalCommand = buildCommand(cmdTemplate, targetCommandId);

  const succeeded = [];
  const failed = [];
  let matchedCount = 0;

  for (const inst of config.instances || []) {
    const instanceUuid = String(inst?.instanceUuid || '').trim();
    if (!instanceUuid) continue;

    const target = inst.target || 'ALL';
    if (target === 'JAVA_ONLY' && isBedrock) continue;
    if (target === 'BEDROCK_ONLY' && !isBedrock) continue;

    matchedCount += 1;
    const displayName = String(inst.name || '').trim() || instanceUuid;
    const daemonId = inst.daemonId ? String(inst.daemonId).trim() : null;

    const result = await sendMcsmCommand(instanceUuid, daemonId, finalCommand, options);
    if (result.ok) {
      succeeded.push({ name: displayName, instanceUuid });
    } else {
      failed.push({ name: displayName, instanceUuid, error: result.error || '未知錯誤' });
    }
  }

  return {
    command: finalCommand,
    matchedCount,
    succeeded,
    failed
  };
}

module.exports = {
  sendMcsmCommand,
  dispatchWhitelist
};
