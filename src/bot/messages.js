'use strict';

const { Events } = require('discord.js');
const { getConfig } = require('../config');
const { validateMcId } = require('../utils/minecraft');
const { buildQuestionEmbed, buildReviewPanelMessage } = require('./embeds');

function registerMessageHandler(client, { sessionStore, handleSessionTimeout }) {
  client.on(Events.MessageCreate, async message => {
    try {
      if (message.author.bot) return;

      const session = sessionStore.get(message.channel.id);
      if (!session || session.userId !== message.author.id) return;

      if (session.phase === 'REVIEW' || session.phase === 'SUBMITTING') {
        return;
      }

      sessionStore.touch(message.channel.id, handleSessionTimeout);

      if (session.phase === 'SELECT_PLATFORM') {
        await message.reply('請先點擊上方的按鈕選擇您的遊戲版本（Java 版或基岩版）。');
        return;
      }

      const content = String(message.content || '').trim();
      if (!content) {
        await message.reply('請輸入文字內容作答（不支援空白或純圖片訊息）。');
        return;
      }

      const cfg = getConfig();
      const isBedrock = session.platform === 'BEDROCK';

      if (session.phase === 'EDIT_MC_ID') {
        const check = validateMcId(content, isBedrock, cfg);
        if (!check.valid) {
          await message.reply(check.error);
          return;
        }

        const updated = sessionStore.update(message.channel.id, current => ({
          ...current,
          rawMcId: check.cleanId,
          phase: 'REVIEW',
          editingIndex: null
        }), handleSessionTimeout);

        await message.reply('已更新遊戲 ID！');
        await message.channel.send(buildReviewPanelMessage(updated, cfg));
        return;
      }

      if (session.phase === 'EDIT_FOLLOWUP') {
        const questions = session.questions || [];
        const q = questions[session.editingIndex];
        if (!q) {
          const updated = sessionStore.update(message.channel.id, current => ({
            ...current,
            phase: 'REVIEW',
            editingIndex: null
          }), handleSessionTimeout);
          await message.channel.send(buildReviewPanelMessage(updated, cfg));
          return;
        }

        const updated = sessionStore.update(message.channel.id, current => ({
          ...current,
          phase: 'REVIEW',
          editingIndex: null,
          answers: {
            ...current.answers,
            [q.id]: content
          }
        }), handleSessionTimeout);

        await message.reply('已更新此題答案！');
        await message.channel.send(buildReviewPanelMessage(updated, cfg));
        return;
      }

      if (session.phase === 'ASK_MC_ID') {
        const check = validateMcId(content, isBedrock, cfg);
        if (!check.valid) {
          await message.reply(check.error);
          return;
        }

        const questions = session.questions || [];
        if (questions.length > 0) {
          const updated = sessionStore.update(message.channel.id, current => ({
            ...current,
            rawMcId: check.cleanId,
            phase: 'ASK_FOLLOWUP',
            currentStep: 0
          }), handleSessionTimeout);
          await message.channel.send({ embeds: [buildQuestionEmbed(updated, 0)] });
        } else {
          const updated = sessionStore.update(message.channel.id, current => ({
            ...current,
            rawMcId: check.cleanId,
            phase: 'REVIEW'
          }), handleSessionTimeout);
          await message.channel.send(buildReviewPanelMessage(updated, cfg));
        }
        return;
      }

      if (session.phase === 'ASK_FOLLOWUP') {
        const questions = session.questions || [];
        const currentQ = questions[session.currentStep];
        if (!currentQ) {
          const updated = sessionStore.update(message.channel.id, current => ({
            ...current,
            phase: 'REVIEW'
          }), handleSessionTimeout);
          await message.channel.send(buildReviewPanelMessage(updated, cfg));
          return;
        }

        const nextStep = session.currentStep + 1;
        const hasMore = nextStep < questions.length;

        const updated = sessionStore.update(message.channel.id, current => ({
          ...current,
          currentStep: nextStep,
          phase: hasMore ? 'ASK_FOLLOWUP' : 'REVIEW',
          answers: {
            ...current.answers,
            [currentQ.id]: content
          }
        }), handleSessionTimeout);

        if (hasMore) {
          await message.channel.send({ embeds: [buildQuestionEmbed(updated, nextStep)] });
        } else {
          await message.channel.send(buildReviewPanelMessage(updated, cfg));
        }
      }
    } catch (err) {
      console.error('[Message Handler Error]', err);
      await message.reply('處理您的回覆時發生錯誤，請稍後再試。').catch(() => {});
    }
  });
}

module.exports = {
  registerMessageHandler
};
