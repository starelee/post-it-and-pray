// 수집로그 탭 기록 — 실패를 0건으로 위장하지 않는다.
function logCollectRun_(source, count, failed, reason, watermark) {
  var sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAMES.COLLECT_LOG);
  sheet.appendRow([new Date(), source, count, failed ? 'Y' : 'N', reason || '', watermark || '']);
}

function logCollectIssue_(source, kind, message) {
  logCollectRun_(source, 0, true, kind + ': ' + message, '');
}
