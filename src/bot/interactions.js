'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  Events,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle
} = require('discord.js');
const { getConfig, getFollowupQuestions } = require('../config');
const { dispatchWhitelist } = require('../services/mcsm');
const { submitApplicationToGas, updateStatusInGas } = require('../services/gas');
const {
  validateMcId,
  sanitizeId,
  formatMemberNickname,
  truncate,
  formatUserTag
} = require('../utils/minecraft');
const {
  buildPlatformPromptMessage,
  buildMcIdPromptEmbed,
  buildUserReceiptEmbed,
  buildAdminReviewMessage
} = require('./embeds');

function safeDecode(str) {
  try {
    return decodeURIComponent(String(str ?? ''));
  } catch {
    return String(str ?? '');
  }
}

function isReviewAlreadyProcessed(message) {
  if (!message) return false;
  if (Array.isArray(message.components) && message.components.length === 0) return true;
  const fields = message.embeds?.[0]?.fields || [];
  return fields.some(f => f && f.name === '審核結果');
}

function encodeBoundedModalId(prefix, targetUserId, rawMcId) {
  const base = `${prefix}:${targetUserId}`;
  if (!rawMcId) return base.slice(0, 100);
  const maxEncodedLen = Math.max(0, 100 - base.length - 1);
  if (maxEncodedLen === 0) return base.slice(0, 100);
  let str = String(rawMcId);
  let encoded = encodeURIComponent(str);
  while (encoded.length > maxEncodedLen && str.length > 0) {
    str = str.slice(0, -1);
    encoded = encodeURIComponent(str);
  }
  return encoded ? `${base}:${encoded}` : base;
}

function hasReviewPermission(member) {
  return Boolean(
    member &&
    (member.permissions.has(PermissionFlagsBits.ManageGuild) ||
      member.permissions.has(PermissionFlagsBits.Administrator))
  );
}

async function safeReplyError(interaction, message) {
  try {
    if (interaction.deferred) {
      await interaction.editReply({ content: message });
    } else if (!interaction.replied) {
      await interaction.reply({ content: message, flags: MessageFlags.Ephemeral });
    } else {
      await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral });
    }
  } catch (err) {
    console.error('[Interaction Error Reply Failed]', err);
  }
}

function registerInteractionHandler(client, { sessionStore, handleSessionTimeout }) {
  client.on(Events.InteractionCreate, async interaction => {
    try {
      const allowedGuildId = String(process.env.GUILD_ID || '').trim();
      if (allowedGuildId && interaction.guildId && interaction.guildId !== allowedGuildId) {
        return;
      }

      if (interaction.isButton()) {
        await handleButtonInteraction(interaction, { client, sessionStore, handleSessionTimeout });
      } else if (interaction.isModalSubmit()) {
        await handleModalSubmit(interaction, { sessionStore });
      } else if (interaction.isStringSelectMenu()) {
        await handleSelectMenu(interaction, { sessionStore, handleSessionTimeout });
      }
    } catch (err) {
      console.error('[Interaction Error]', err);
      await safeReplyError(interaction, '處理操作時發生未預期錯誤，請稍後再試或通知管理員。');
    }
  });
}

async function handleButtonInteraction(interaction, { client, sessionStore, handleSessionTimeout }) {
  const { customId, guild, member, user } = interaction;

  if (customId === 'start_application') {
    if (!guild) {
      return interaction.reply({ content: '此功能僅限在伺服器內使用。', flags: MessageFlags.Ephemeral });
    }

    const lockKey = `start:${user.id}`;
    if (!sessionStore.acquireLock(lockKey)) {
      return interaction.reply({ content: '正在建立您的申請頻道，請稍候...', flags: MessageFlags.Ephemeral });
    }

    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const channels = await guild.channels.fetch().catch(() => guild.channels.cache);
      const existingChannel = channels.find(c => c && c.name === `apply-${user.id}`);

      let applyChannel = null;
      if (existingChannel) {
        if (sessionStore.has(existingChannel.id)) {
          return interaction.editReply({
            content: `您已有開啟中的申請頻道：<#${existingChannel.id}>`
          });
        }
        // Clean up orphaned channel left behind after a previous crash or restart
        let deleted = false;
        try {
          await existingChannel.delete('清理過期未完成的白名單申請頻道');
          deleted = true;
        } catch (err) {
          console.warn('[Orphan Channel Cleanup Failed]', err?.message);
        }
        if (!deleted) {
          if (existingChannel.isTextBased()) {
            applyChannel = existingChannel;
            await applyChannel.send('偵測到先前未完成的申請頻道，已為您重新啟動申請流程：').catch(() => {});
          } else {
            return interaction.editReply({
              content: `偵測到舊的申請頻道 <#${existingChannel.id}> 無法自動清理，請聯絡管理員手動刪除後再試。`
            });
          }
        }
      }

      if (!applyChannel) {
        const categoryId = String(process.env.CATEGORY_ID || '').trim();
        let parentId = null;
        if (categoryId) {
          const cat = channels.get(categoryId) || await guild.channels.fetch(categoryId).catch(() => null);
          if (cat && cat.type === ChannelType.GuildCategory) {
            parentId = cat.id;
          } else {
            console.warn(`[Apply Channel] CATEGORY_ID "${categoryId}" 不存在或非分類目錄，將建立於伺服器頂層。`);
          }
        }

        applyChannel = await guild.channels.create({
          name: `apply-${user.id}`,
          type: ChannelType.GuildText,
          parent: parentId,
          permissionOverwrites: [
            {
              id: guild.roles.everyone.id,
              deny: [PermissionFlagsBits.ViewChannel]
            },
            {
              id: user.id,
              allow: [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.ReadMessageHistory
              ]
            },
            {
              id: client.user.id,
              allow: [
                PermissionFlagsBits.ViewChannel,
                PermissionFlagsBits.SendMessages,
                PermissionFlagsBits.ManageChannels,
                PermissionFlagsBits.ReadMessageHistory
              ]
            }
          ]
        });
      }

      const cfg = getConfig();
      const followups = getFollowupQuestions(cfg);
      const initialPlatform = cfg.serverMode === 'BEDROCK_ONLY'
        ? 'BEDROCK'
        : (cfg.serverMode === 'JAVA_ONLY' ? 'JAVA' : null);
      const initialPhase = cfg.serverMode === 'CROSSPLAY' ? 'SELECT_PLATFORM' : 'ASK_MC_ID';

      const session = sessionStore.set(applyChannel.id, {
        userId: user.id,
        platform: initialPlatform,
        rawMcId: null,
        phase: initialPhase,
        currentStep: 0,
        editingIndex: null,
        questions: followups,
        answers: {}
      }, handleSessionTimeout);

      await interaction.editReply({
        content: `申請頻道已建立：<#${applyChannel.id}>`
      });

      if (cfg.serverMode === 'CROSSPLAY') {
        await applyChannel.send(buildPlatformPromptMessage());
      } else {
        await applyChannel.send({ embeds: [buildMcIdPromptEmbed(session)] });
      }
    } finally {
      sessionStore.releaseLock(lockKey);
    }
    return;
  }

  if (customId === 'select_platform_java' || customId === 'select_platform_bedrock') {
    const session = sessionStore.get(interaction.channel.id);
    if (!session || session.userId !== user.id) {
      return interaction.reply({ content: '無效的操作或權限不足。', flags: MessageFlags.Ephemeral });
    }
    if (session.phase !== 'SELECT_PLATFORM') {
      return interaction.reply({ content: '您已經選擇過遊戲版本了。', flags: MessageFlags.Ephemeral });
    }

    const updated = sessionStore.update(interaction.channel.id, current => ({
      ...current,
      platform: customId === 'select_platform_bedrock' ? 'BEDROCK' : 'JAVA',
      phase: 'ASK_MC_ID'
    }), handleSessionTimeout);

    await interaction.deferUpdate();
    await interaction.message.delete().catch(() => {});
    await interaction.channel.send({ embeds: [buildMcIdPromptEmbed(updated)] });
    return;
  }

  if (customId === 'submit_application') {
    const session = sessionStore.get(interaction.channel.id);
    if (!session || session.userId !== user.id) {
      return interaction.reply({ content: '無效的操作或權限不足。', flags: MessageFlags.Ephemeral });
    }
    if (session.phase !== 'REVIEW') {
      return interaction.reply({
        content: session.phase === 'SUBMITTING' ? '申請正在送出中，請勿重複點擊。' : '請先完成所有題目後再送出。',
        flags: MessageFlags.Ephemeral
      });
    }

    const lockKey = `submit:${interaction.channel.id}`;
    if (!sessionStore.acquireLock(lockKey)) {
      return interaction.reply({ content: '申請正在處理中，請稍候...', flags: MessageFlags.Ephemeral });
    }

    try {
      const cfg = getConfig();
      const isBedrock = session.platform === 'BEDROCK';
      const idCheck = validateMcId(session.rawMcId, isBedrock, cfg);
      if (!idCheck.valid) {
        return interaction.reply({
          content: `遊戲 ID 驗證失敗：${idCheck.error} 請使用下方選單重新修改第 1 題。`,
          flags: MessageFlags.Ephemeral
        });
      }

      sessionStore.update(interaction.channel.id, current => ({
        ...current,
        phase: 'SUBMITTING'
      }));

      await interaction.deferReply();

      const reviewChannelId = String(process.env.ADMIN_REVIEW_CHANNEL_ID || '').trim();
      const reviewChannel = reviewChannelId
        ? await guild.channels.fetch(reviewChannelId).catch(() => null)
        : null;

      if (!reviewChannel || !reviewChannel.isTextBased()) {
        sessionStore.update(interaction.channel.id, current => ({
          ...current,
          phase: 'REVIEW'
        }), handleSessionTimeout);
        await interaction.editReply('❌ 找不到管理員審核頻道（請聯絡管理員檢查 `ADMIN_REVIEW_CHANNEL_ID` 設定），您的作答已保留，請稍後再試。');
        return;
      }

      const cleanMcId = idCheck.cleanId;

      try {
        await reviewChannel.send(buildAdminReviewMessage({
          user,
          session,
          cleanMcId,
          config: cfg
        }));
      } catch (sendErr) {
        console.error('[Review Channel Send Error]', sendErr);
        sessionStore.update(interaction.channel.id, current => ({
          ...current,
          phase: 'REVIEW'
        }), handleSessionTimeout);
        await interaction.editReply('❌ 無法傳送申請至管理員審核頻道，請聯絡管理員檢查機器人權限。您的作答已保留。');
        return;
      }

      try {
        await user.send({ embeds: [buildUserReceiptEmbed(session, cleanMcId, cfg)] });
      } catch {
        console.warn(`[DM Delivery] Failed for user ${user.id}`);
      }

      const gasRes = await submitApplicationToGas({
        userTag: formatUserTag(user),
        userId: user.id,
        mcId: cleanMcId,
        platform: session.platform,
        answers: getFollowupQuestions(cfg).map(q => session.answers[q.id] || ''),
        config: cfg
      });
      if (!gasRes.ok) {
        console.error('[GAS Submit Failed]', gasRes.error);
      }

      sessionStore.delete(interaction.channel.id);

      await interaction.editReply('✅ 申請已送出！頻道將在 5 秒後自動關閉。');
      setTimeout(() => {
        interaction.channel.delete().catch(e => {
          console.error('[Channel Delete]', e);
        });
      }, 5000);
    } finally {
      sessionStore.releaseLock(lockKey);
    }
    return;
  }

  if (customId === 'cancel_application') {
    const session = sessionStore.get(interaction.channel.id);
    const isApplyChannel = interaction.channel?.name?.startsWith('apply-');
    if (!isApplyChannel) {
      return interaction.reply({ content: '此頻道不是申請頻道。', flags: MessageFlags.Ephemeral });
    }
    if (session && session.userId !== user.id && !hasReviewPermission(member)) {
      return interaction.reply({ content: '您沒有取消此申請的權限。', flags: MessageFlags.Ephemeral });
    }
    if (!session && !hasReviewPermission(member) && interaction.channel.name !== `apply-${user.id}`) {
      return interaction.reply({ content: '您沒有取消此申請的權限。', flags: MessageFlags.Ephemeral });
    }

    sessionStore.delete(interaction.channel.id);
    await interaction.reply('已取消申請，頻道即將關閉...');
    setTimeout(() => {
      interaction.channel.delete().catch(e => {
        console.error('[Channel Delete]', e);
      });
    }, 2000);
    return;
  }

  if (customId.startsWith('approve:')) {
    if (!hasReviewPermission(member)) {
      return interaction.reply({ content: '您沒有審核權限。', flags: MessageFlags.Ephemeral });
    }

    const lockKey = `review:${interaction.message.id}`;
    if (!sessionStore.acquireLock(lockKey)) {
      return interaction.reply({ content: '此申請正在審核處理中，請勿重複點擊。', flags: MessageFlags.Ephemeral });
    }

    try {
      if (isReviewAlreadyProcessed(interaction.message)) {
        return interaction.reply({ content: '此申請卡片已被審核完成，無需重複操作。', flags: MessageFlags.Ephemeral });
      }

      await interaction.deferUpdate();

      const parts = customId.split(':');
      const targetUserId = parts[1];
      const targetPlatform = parts[2];
      const rawMcId = safeDecode(parts.slice(3).join(':')).trim();
      const isBedrock = targetPlatform === 'BEDROCK';
      const cfg = getConfig();
      const idCheck = validateMcId(rawMcId, isBedrock, cfg);
      const cleanMcId = idCheck.valid ? idCheck.cleanId : sanitizeId(rawMcId, isBedrock, cfg);

      if (!idCheck.valid) {
        const errEmbed = rebuildBaseEmbed(interaction.message.embeds[0], 0xE74C3C)
          .addFields({ name: '白名單寫入阻擋', value: truncate(`玩家 ID 不合法：${idCheck.error}`, 1024), inline: false });
        await interaction.editReply({ embeds: [errEmbed], components: interaction.message.components });
        return;
      }

      const dispatch = await dispatchWhitelist(cfg, isBedrock, cleanMcId);

      if (dispatch.matchedCount > 0 && dispatch.succeeded.length === 0) {
        const failDetails = dispatch.failed
          .map(f => `• ${f.name}：${f.error}`)
          .join('\n');
        const failEmbed = rebuildBaseEmbed(interaction.message.embeds[0], 0xE67E22)
          .addFields({
            name: '⚠️ MCSM 寫入失敗（尚未核准）',
            value: truncate(`${failDetails}\n請確認伺服器或 MCSM 連線正常後再按一次重試。`, 1024),
            inline: false
          });

        const retryRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(customId)
            .setLabel('重試寫入白名單')
            .setStyle(ButtonStyle.Success),
          new ButtonBuilder()
            .setCustomId(`reject:${targetUserId}:${encodeURIComponent(cleanMcId)}`)
            .setLabel('拒絕申請')
            .setStyle(ButtonStyle.Danger)
        );

        await interaction.editReply({ embeds: [failEmbed], components: [retryRow] });
        return;
      }

      const warnings = [];
      if (dispatch.matchedCount === 0) {
        warnings.push('設定檔中未綁定符合此版本的伺服器實例，僅執行 Discord 同步。');
      }
      if (dispatch.failed.length > 0) {
        warnings.push(`部分節點寫入失敗：${dispatch.failed.map(f => `${f.name} (${f.error})`).join('、')}`);
      }

      let targetMember = null;
      try {
        targetMember = await guild.members.fetch(targetUserId);
      } catch (err) {
        warnings.push('無法取得該玩家成員資料（可能已離開伺服器）');
        console.warn('[Member Fetch Error]', err?.message);
      }

      if (targetMember) {
        const rawBaseName = targetMember.displayName || targetMember.user.globalName || targetMember.user.username;
        const newNick = formatMemberNickname(rawBaseName, cleanMcId, isBedrock, cfg);
        if (targetMember.manageable) {
          try {
            await targetMember.setNickname(newNick);
          } catch (err) {
            warnings.push(`更改暱稱失敗：${err?.message || '權限不足'}`);
          }
        } else {
          warnings.push('機器人身分組層級不足，無法修改該玩家暱稱');
        }

        const verifiedRoleId = String(process.env.VERIFIED_ROLE_ID || '').trim();
        if (verifiedRoleId) {
          try {
            await targetMember.roles.add(verifiedRoleId);
          } catch (err) {
            warnings.push(`發放身分組失敗：${err?.message || '權限或層級不足'}`);
          }
        }

        const approvedDmEmbed = new EmbedBuilder()
          .setTitle(truncate(`${cfg.serverName} - 白名單審核通過`, 256))
          .setDescription(
            `您的白名單申請已審核通過！\n\n` +
            `**遊戲版本**：${isBedrock ? '基岩版' : 'Java版'}\n` +
            `**遊戲 ID**：\`${cleanMcId}\`\n` +
            `**已開通伺服器**：${dispatch.succeeded.map(s => s.name).join('、') || '無（未綁定實例）'}\n\n` +
            `歡迎進入伺服器遊玩！`
          )
          .setColor(0x2ECC71)
          .setTimestamp();

        await targetMember.send({ embeds: [approvedDmEmbed] }).catch(() => {
          warnings.push('無法私訊通知玩家（對方可能關閉伺服器私訊）');
        });
      }

      const reviewerTag = formatUserTag(user);
      const gasRes = await updateStatusInGas({
        userId: targetUserId,
        mcId: cleanMcId,
        status: '已批准',
        reviewer: reviewerTag
      });
      if (!gasRes.ok) {
        warnings.push(`試算表同步失敗：${gasRes.error}`);
      }

      const successNames = dispatch.succeeded.map(s => s.name).join('、') || '無';
      let resultText = `已批准 by <@${user.id}>（已寫入：${successNames}）`;
      if (warnings.length > 0) {
        resultText += `\n⚠️ 注意事項：\n• ${warnings.join('\n• ')}`;
      }

      const updatedEmbed = rebuildBaseEmbed(interaction.message.embeds[0], 0x2ECC71)
        .addFields({
          name: '審核結果',
          value: truncate(resultText, 1024),
          inline: false
        });

      await interaction.editReply({ embeds: [updatedEmbed], components: [] });
    } finally {
      sessionStore.releaseLock(lockKey);
    }
    return;
  }

  if (customId.startsWith('reject:')) {
    if (!hasReviewPermission(member)) {
      return interaction.reply({ content: '您沒有審核權限。', flags: MessageFlags.Ephemeral });
    }
    if (isReviewAlreadyProcessed(interaction.message)) {
      return interaction.reply({ content: '此申請卡片已被審核完成，無法再次拒絕。', flags: MessageFlags.Ephemeral });
    }

    const parts = customId.split(':');
    const targetUserId = parts[1];
    const encodedMcId = parts.slice(2).join(':');
    const modalId = encodeBoundedModalId('reject_modal', targetUserId, safeDecode(encodedMcId));

    const modal = new ModalBuilder()
      .setCustomId(modalId)
      .setTitle('填寫拒絕原因');

    const reasonInput = new TextInputBuilder()
      .setCustomId('reject_reason')
      .setLabel('請輸入拒絕原因（將私訊通知玩家）')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setMaxLength(500);

    modal.addComponents(new ActionRowBuilder().addComponents(reasonInput));
    await interaction.showModal(modal);
  }
}

async function handleModalSubmit(interaction, { sessionStore }) {
  if (!interaction.customId.startsWith('reject_modal:')) return;

  if (!hasReviewPermission(interaction.member)) {
    return interaction.reply({ content: '您沒有審核權限。', flags: MessageFlags.Ephemeral });
  }

  const lockKey = `review:${interaction.message?.id || interaction.id}`;
  if (!sessionStore.acquireLock(lockKey)) {
    return interaction.reply({ content: '此申請正在處理中，請稍候。', flags: MessageFlags.Ephemeral });
  }

  try {
    if (isReviewAlreadyProcessed(interaction.message)) {
      return interaction.reply({ content: '此申請卡片已被其他管理員審核完成，無法覆蓋結果。', flags: MessageFlags.Ephemeral });
    }

    await interaction.deferUpdate();

    const parts = interaction.customId.split(':');
    const targetUserId = parts[1];
    const encodedMcId = parts.slice(2).join(':');
    const mcId = encodedMcId ? safeDecode(encodedMcId) : undefined;
    const reason = interaction.fields.getTextInputValue('reject_reason').trim();
    const cfg = getConfig();
    const warnings = [];

    try {
      const targetMember = await interaction.guild.members.fetch(targetUserId);
      if (targetMember) {
        const rejectedDmEmbed = new EmbedBuilder()
          .setTitle(truncate(`${cfg.serverName} - 白名單審核未通過`, 256))
          .setDescription(truncate(`很遺憾通知您，您的白名單申請未通過。\n\n**原因**：\n${reason}\n\n如有疑問請聯絡管理員。`, 4096))
          .setColor(0xE74C3C)
          .setTimestamp();

        await targetMember.send({ embeds: [rejectedDmEmbed] }).catch(() => {
          warnings.push('無法私訊通知玩家');
        });
      }
    } catch {
      warnings.push('無法取得該玩家成員資料');
    }

    const gasRes = await updateStatusInGas({
      userId: targetUserId,
      mcId,
      status: '已拒絕',
      reviewer: formatUserTag(interaction.user),
      reason
    });
    if (!gasRes.ok) {
      warnings.push(`試算表同步失敗：${gasRes.error}`);
    }

    const updatedEmbed = rebuildBaseEmbed(interaction.message?.embeds?.[0], 0xE74C3C)
      .addFields(
        { name: '審核結果', value: `已拒絕 by <@${interaction.user.id}>`, inline: false },
        { name: '拒絕原因', value: truncate(reason, 1024), inline: false }
      );

    if (warnings.length > 0) {
      updatedEmbed.addFields({
        name: '注意事項',
        value: truncate(warnings.join('、'), 1024),
        inline: false
      });
    }

    await interaction.editReply({ embeds: [updatedEmbed], components: [] });
  } finally {
    sessionStore.releaseLock(lockKey);
  }
}

async function handleSelectMenu(interaction, { sessionStore, handleSessionTimeout }) {
  if (interaction.customId !== 'edit_question_select') return;

  const session = sessionStore.get(interaction.channel.id);
  if (!session || session.userId !== interaction.user.id) {
    return interaction.reply({ content: '無效操作或申請已過期。', flags: MessageFlags.Ephemeral });
  }

  if (!['REVIEW', 'EDIT_MC_ID', 'EDIT_FOLLOWUP'].includes(session.phase)) {
    return interaction.reply({ content: '目前無法修改題目。', flags: MessageFlags.Ephemeral });
  }

  const selectedValue = interaction.values[0];
  if (selectedValue === 'mcId') {
    sessionStore.update(interaction.channel.id, current => ({
      ...current,
      phase: 'EDIT_MC_ID',
      editingIndex: null
    }), handleSessionTimeout);

    await interaction.reply({
      content: session.platform === 'BEDROCK'
        ? '請輸入新的 Xbox 玩家代號（Gamertag）：'
        : '請輸入新的 Minecraft Java 版遊戲 ID：'
    });
    return;
  }

  const selectedIndex = parseInt(selectedValue, 10);
  const questions = session.questions || [];
  if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= questions.length) {
    return interaction.reply({ content: '找不到指定的題目。', flags: MessageFlags.Ephemeral });
  }

  sessionStore.update(interaction.channel.id, current => ({
    ...current,
    phase: 'EDIT_FOLLOWUP',
    editingIndex: selectedIndex
  }), handleSessionTimeout);

  const q = questions[selectedIndex];
  await interaction.reply({
    content: truncate(`請輸入第 ${selectedIndex + 2} 題的新答案：\n**${q.text}**`, 2000)
  });
}

function rebuildBaseEmbed(originalEmbed, color) {
  const transientNames = new Set([
    '⚠️ MCSM 寫入失敗（尚未核准）',
    '白名單寫入阻擋'
  ]);

  if (!originalEmbed) {
    return new EmbedBuilder().setTitle('白名單審核申請').setColor(color);
  }

  const builder = EmbedBuilder.from(originalEmbed).setColor(color);
  const filteredFields = (builder.data.fields || []).filter(f => !transientNames.has(f.name));
  builder.setFields(filteredFields);
  return builder;
}

module.exports = {
  registerInteractionHandler,
  safeDecode,
  isReviewAlreadyProcessed,
  encodeBoundedModalId
};
