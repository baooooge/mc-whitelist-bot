function sanitizeCell(value) {
  var str = String(value === null || value === undefined ? '' : value);
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

function getDefaultHeaders() {
  return [
    "提交時間",
    "審核狀態",
    "Discord 使用者",
    "Discord ID",
    "遊戲 ID",
    "遊戲版本",
    "審核者",
    "備註 / 拒絕原因"
  ];
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return ContentService
      .createTextOutput(JSON.stringify({ status: "error", message: "Server busy, please retry." }))
      .setMimeType(ContentService.MimeType.JSON);
  }

  try {
    var data = JSON.parse(e.postData.contents);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheets()[0];

    if (data.action === "SYNC_HEADERS" || (sheet.getLastRow() === 0 && (data.headers || data.action === "SUBMIT" || !data.action))) {
      var headers = (data.headers && data.headers.length > 0) ? data.headers : getDefaultHeaders();
      sheet.getRange(1, 1, 1, headers.length).setValues([headers.map(sanitizeCell)]);
      sheet.getRange(1, 1, 1, headers.length).setFontWeight("bold");
      var lastCol = sheet.getLastColumn();
      if (data.action === "SYNC_HEADERS" && lastCol > headers.length) {
        sheet.getRange(1, headers.length + 1, 1, lastCol - headers.length).clearContent();
      }
      if (data.action === "SYNC_HEADERS") {
        return ContentService
          .createTextOutput(JSON.stringify({ status: "success", action: "SYNC_HEADERS" }))
          .setMimeType(ContentService.MimeType.JSON);
      }
    }

    if (data.action === "SUBMIT" || !data.action) {
      var timestamp = Utilities.formatDate(new Date(), "GMT+8", "yyyy/MM/dd a h:mm");
      var baseRow = [
        timestamp,
        "待審核",
        sanitizeCell(data.discordUser || ""),
        "'" + String(data.discordId || ""),
        sanitizeCell(data.mcId || ""),
        data.platform === "BEDROCK" ? "基岩版" : "Java版",
        "-",
        "-"
      ];
      var safeAnswers = (data.answers || []).map(sanitizeCell);
      var finalRowData = baseRow.concat(safeAnswers);
      sheet.appendRow(finalRowData);
      return ContentService
        .createTextOutput(JSON.stringify({ status: "success", action: "SUBMIT" }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    if (data.action === "UPDATE_STATUS") {
      var values = sheet.getDataRange().getValues();
      var targetDiscordId = String(data.discordId || "").trim();
      var targetMcId = data.mcId ? String(data.mcId).trim() : "";
      var targetRowIdx = -1;

      for (var i = values.length - 1; i >= 1; i--) {
        var rowDiscordId = String(values[i][3]).replace(/^'/, "").trim();
        var rowStatus = String(values[i][1]).trim();
        var rowMcId = String(values[i][4]).replace(/^'/, "").trim();

        if (rowDiscordId === targetDiscordId && rowStatus === "待審核") {
          if (!targetMcId || rowMcId === targetMcId) {
            targetRowIdx = i;
            break;
          }
        }
      }

      if (targetRowIdx === -1) {
        for (var j = values.length - 1; j >= 1; j--) {
          var fallbackDiscordId = String(values[j][3]).replace(/^'/, "").trim();
          if (fallbackDiscordId === targetDiscordId) {
            targetRowIdx = j;
            break;
          }
        }
      }

      if (targetRowIdx !== -1) {
        sheet.getRange(targetRowIdx + 1, 2).setValue(sanitizeCell(data.status || ""));
        sheet.getRange(targetRowIdx + 1, 7).setValue(sanitizeCell(data.reviewer || "-"));
        if (data.reason) {
          sheet.getRange(targetRowIdx + 1, 8).setValue(sanitizeCell(data.reason));
        }
        return ContentService
          .createTextOutput(JSON.stringify({ status: "success", action: "UPDATE_STATUS", row: targetRowIdx + 1 }))
          .setMimeType(ContentService.MimeType.JSON);
      }

      return ContentService
        .createTextOutput(JSON.stringify({ status: "not_found" }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    return ContentService
      .createTextOutput(JSON.stringify({ status: "invalid_action" }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (error) {
    return ContentService
      .createTextOutput(JSON.stringify({ status: "error", message: error.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}
