'use strict';

const { getFollowupQuestions } = require('../config');

function buildSheetHeaders(config) {
  const followups = getFollowupQuestions(config);
  return [
    '提交時間',
    '審核狀態',
    'Discord 使用者',
    'Discord ID',
    '遊戲 ID',
    '遊戲版本',
    '審核者',
    '備註 / 拒絕原因',
    ...followups.map(q => String(q.text || q.id).split('\n')[0].trim())
  ];
}

async function postToGas(payload, options = {}) {
  const webhookUrl = String(options.webhookUrl ?? process.env.GAS_WEBHOOK_URL ?? '').trim();
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10000;

  if (!webhookUrl) {
    return { ok: true, skipped: true };
  }

  try {
    const res = await fetchImpl(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs)
    });

    const text = await res.text();
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {
      // GAS might return HTML or plain text on deployment/auth issues
    }

    if (!res.ok) {
      return { ok: false, status: res.status, error: `GAS HTTP ${res.status}`, data };
    }
    if (typeof data === 'object' && data !== null && data.status === 'error') {
      return { ok: false, error: data.message || 'GAS script error', data };
    }
    return { ok: true, data };
  } catch (err) {
    console.error('[GAS Error]', err);
    return { ok: false, error: err?.message || 'GAS 連線失敗' };
  }
}

async function submitApplicationToGas({ userTag, userId, mcId, platform, answers, config }, options = {}) {
  return postToGas({
    action: 'SUBMIT',
    discordUser: userTag,
    discordId: userId,
    mcId,
    platform,
    answers,
    headers: buildSheetHeaders(config)
  }, options);
}

async function updateStatusInGas({ userId, mcId, status, reviewer, reason }, options = {}) {
  return postToGas({
    action: 'UPDATE_STATUS',
    discordId: userId,
    mcId,
    status,
    reviewer,
    reason
  }, options);
}

async function syncHeadersToGas(config, options = {}) {
  const webhookUrl = String(options.webhookUrl ?? process.env.GAS_WEBHOOK_URL ?? '').trim();
  if (!webhookUrl) {
    return { ok: false, error: '尚未設定 GAS_WEBHOOK_URL。' };
  }
  return postToGas({
    action: 'SYNC_HEADERS',
    headers: buildSheetHeaders(config)
  }, options);
}

module.exports = {
  buildSheetHeaders,
  postToGas,
  submitApplicationToGas,
  updateStatusInGas,
  syncHeadersToGas
};
