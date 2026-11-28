'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder
} = require('discord.js');
const { MAX_FOLLOWUP_QUESTIONS } = require('../config');
const { resolveEmbedColor, truncate, formatUserTag } = require('../utils/minecraft');

function buildApplyPanelMessage(config) {
  let modeNotice = '';
  if (config.serverMode === 'BEDROCK_ONLY') {
    modeNotice = '\n\n本伺服器為基岩版（Bedrock / BDS）專屬，支援 Xbox 玩家 ID。';
  } else if (config.serverMode === 'CROSSPLAY') {
    modeNotice = '\n\n本伺服器支援 Java 版與基岩版雙端互通，點擊開始申請後請依指示選擇您的遊玩版本。';
  }

  const embed = new EmbedBuilder()
    .setTitle(truncate(`${config.serverName} 白名單申請`, 256))
    .setDescription(truncate(`歡迎加入 ${config.serverName}！\n點擊下方按鈕即可開啟專屬申請流程。${modeNotice}`, 4096))
    .setColor(resolveEmbedColor(config.embedColor, 0xF8FAFC));

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('start_application')
      .setLabel('開始申請')
      .setStyle(ButtonStyle.Primary)
  );

  return { embeds: [embed], components: [row] };
}

function buildPlatformPromptMessage() {
  const embed = new EmbedBuilder()
    .setTitle('選擇您的遊戲平台版本')
    .setDescription('本伺服器支援 Java 版與基岩版雙端互通，請點擊下方按鈕選擇您的遊玩版本：')
    .setColor(0x3498DB);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('select_platform_java')
      .setLabel('Java 版玩家')
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('select_platform_bedrock')
      .setLabel('基岩版玩家 (Bedrock)')
      .setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row] };
}

function buildMcIdPromptEmbed(session) {
  const totalQuestions = 1 + (session.questions ? session.questions.length : 0);
  const promptText = session.platform === 'BEDROCK'
    ? '請輸入您的 Xbox 玩家代號（Gamertag，大小寫與空格須一致，無須手動加前綴符號）：'
    : '請輸入您的 Minecraft Java 版遊戲 ID：';

  return new EmbedBuilder()
    .setTitle(`問題 (1/${totalQuestions}) - 填寫遊戲 ID`)
    .setDescription(promptText)
    .setColor(0x3498DB);
}

function buildQuestionEmbed(session, stepIndex) {
  const questions = session.questions || [];
  const totalQuestions = 1 + questions.length;
  const q = questions[stepIndex];
  return new EmbedBuilder()
    .setTitle(`問題 (${stepIndex + 2}/${totalQuestions})`)
    .setDescription(truncate(q?.text || '請輸入您的回答：', 4096))
    .setColor(0x3498DB);
}

function buildAnswerFields(questions, answers, maxTotalChars = 3800) {
  const capped = (questions || []).slice(0, MAX_FOLLOWUP_QUESTIONS);
  const fields = [];
  let remainingBudget = maxTotalChars;

  for (let idx = 0; idx < capped.length; idx++) {
    const q = capped[idx];
    const titlePart = String(q.text || q.id).split('\n')[0];
    const name = truncate(`${idx + 2}. ${titlePart}`, 256);
    if (remainingBudget < name.length + 16) break;

    const rawAns = String((answers && answers[q.id]) || '').trim() || '(未填寫)';
    const maxValLen = Math.min(1024, remainingBudget - name.length);
    const value = truncate(rawAns, maxValLen);

    remainingBudget -= (name.length + value.length);
    fields.push({ name, value, inline: false });

    if (remainingBudget <= 32) break;
  }

  return fields;
}

function buildReviewPanelMessage(session, config) {
  const isBedrock = session.platform === 'BEDROCK';
  const questions = (session.questions || []).slice(0, MAX_FOLLOWUP_QUESTIONS);

  const embed = new EmbedBuilder()
    .setTitle('白名單申請作答總覽')
    .setDescription('請確認以下填寫內容是否正確。可使用下拉選單修改單題；確認無誤請點擊送出。')
    .setColor(0x2ECC71)
    .addFields(
      { name: '遊戲版本', value: isBedrock ? '基岩版 (Bedrock)' : 'Java 版', inline: true },
      { name: '遊戲 ID', value: `\`${session.rawMcId}\``, inline: true }
    );

  const answerFields = buildAnswerFields(questions, session.answers);
  if (answerFields.length > 0) {
    embed.addFields(answerFields);
  }

  const selectOptions = [
    { label: '第 1 題：遊戲 ID', value: 'mcId' }
  ];

  questions.forEach((q, idx) => {
    const firstLine = String(q.text || q.id).split('\n')[0];
    selectOptions.push({
      label: truncate(`第 ${idx + 2} 題：${firstLine}`, 100),
      value: idx.toString()
    });
  });

  const selectMenu = new StringSelectMenuBuilder()
    .setCustomId('edit_question_select')
    .setPlaceholder('選擇要修改的項目')
    .addOptions(selectOptions.slice(0, 25));

  const selectRow = new ActionRowBuilder().addComponents(selectMenu);

  const buttonRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('submit_application')
      .setLabel('確認無誤，正式送出')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('cancel_application')
      .setLabel('放棄申請')
      .setStyle(ButtonStyle.Danger)
  );

  return {
    embeds: [embed],
    components: [selectRow, buttonRow]
  };
}

function buildUserReceiptEmbed(session, cleanMcId, config) {
  const isBedrock = session.platform === 'BEDROCK';
  const embed = new EmbedBuilder()
    .setTitle(truncate(`${config.serverName} - 白名單申請已送出`, 256))
    .setDescription('您的白名單申請已成功送出！以下為您的作答複本存檔：')
    .setColor(0x3498DB)
    .addFields(
      { name: '遊戲版本', value: isBedrock ? '基岩版 (Bedrock)' : 'Java 版', inline: true },
      { name: '遊戲 ID', value: `\`${cleanMcId}\``, inline: true }
    )
    .setTimestamp();

  const answerFields = buildAnswerFields(session.questions, session.answers);
  if (answerFields.length > 0) {
    embed.addFields(answerFields);
  }
  return embed;
}

function buildAdminReviewMessage({ user, session, cleanMcId, config }) {
  const isBedrock = session.platform === 'BEDROCK';
  const tag = formatUserTag(user);

  const reviewEmbed = new EmbedBuilder()
    .setTitle('白名單審核申請')
    .setColor(0xF1C40F)
    .setThumbnail(typeof user.displayAvatarURL === 'function' ? user.displayAvatarURL() : null)
    .addFields(
      { name: '申請玩家', value: `<@${user.id}> (${tag})`, inline: true },
      { name: 'Discord ID', value: `\`${user.id}\``, inline: true },
      { name: '遊戲 ID', value: `\`${cleanMcId}\` (${isBedrock ? '基岩版' : 'Java版'})`, inline: true }
    )
    .setTimestamp();

  const answerFields = buildAnswerFields(session.questions, session.answers);
  if (answerFields.length > 0) {
    reviewEmbed.addFields(answerFields);
  }

  const encodedMcId = encodeURIComponent(cleanMcId);
  const reviewRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`approve:${user.id}:${session.platform}:${encodedMcId}`)
      .setLabel('批准並寫入白名單')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`reject:${user.id}:${encodedMcId}`)
      .setLabel('拒絕申請')
      .setStyle(ButtonStyle.Danger)
  );

  return { embeds: [reviewEmbed], components: [reviewRow] };
}

module.exports = {
  buildApplyPanelMessage,
  buildPlatformPromptMessage,
  buildMcIdPromptEmbed,
  buildQuestionEmbed,
  buildAnswerFields,
  buildReviewPanelMessage,
  buildUserReceiptEmbed,
  buildAdminReviewMessage
};
