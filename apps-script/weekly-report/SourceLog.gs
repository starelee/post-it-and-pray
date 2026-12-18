// 원천_로그 upsert — 소스키 기준. 같은 소스키가 있으면 그 행을 갱신하고, 없으면 새로 추가한다.
// 마스킹 게이트를 여기서 한 번에 적용해서 모든 수집기가 같은 규칙을 따르게 한다.
// 격리는 그 자체로 '실행 실패'가 아니므로 수집로그에 별도 실패 행을 만들지 않고, 건수만 세어
// 돌려준다 — 호출한 수집기가 자기 run 로그의 사유에 묶어서 남긴다.
function upsertSourceRows_(rows) {
  if (!rows || !rows.length) return { quarantined: 0 };
  var sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAMES.SOURCE_LOG);
  var data = sheet.getDataRange().getValues();
  var header = data[0];
  var keyCol = header.indexOf('소스키');

  var existingIndex = {};
  for (var i = 1; i < data.length; i++) {
    existingIndex[data[i][keyCol]] = i + 1; // 1-based 실제 행 번호
  }

  var toAppend = [];
  var quarantined = 0;
  rows.forEach(function (r) {
    var masked = applyMaskingGate_(r.text);
    if (masked.quarantined) quarantined++;
    var rowValues = [
      r.sourceKey,
      r.source,
      r.collectedAt,
      r.rawDate || '',
      r.dateBasis || '',
      masked.text,
      r.categoryHint || '',
      r.project || '',
      masked.status || r.status || '활성',
      masked.masked ? 'Y' : 'N'
    ];
    var existingRow = existingIndex[r.sourceKey];
    if (existingRow) {
      sheet.getRange(existingRow, 1, 1, rowValues.length).setValues([rowValues]);
    } else {
      toAppend.push(rowValues);
    }
  });

  if (toAppend.length) {
    sheet.getRange(sheet.getLastRow() + 1, 1, toAppend.length, toAppend[0].length).setValues(toAppend);
  }

  return { quarantined: quarantined };
}
