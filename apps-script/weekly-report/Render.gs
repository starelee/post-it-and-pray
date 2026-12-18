// 일일_업무로그 -> 주간보고 렌더러. 항목당 한 행, A열 주차·기간 / B열 이번주 / C열 다음주.
// 최신 주차 블록만 재생성하고 과거 주차는 그대로 둔다(맨 위 블록의 주차 라벨이 이번 주와
// 같으면 그 블록만 지우고 새로 씀, 다르면 맨 위에 새 블록을 추가).
var INDENT_ = '             '; // 13칸 — 원본 주간보고.xlsx의 같은 날짜 이어지는 줄 들여쓰기와 동일

function renderWeeklyReport() {
  var now = new Date();
  var thisMonday = mondayOfWeek_(now);
  var thisFriday = addDays_(thisMonday, 4);
  var nextMonday = addDays_(thisMonday, 7);
  var nextFriday = addDays_(nextMonday, 4);
  var isFriday = now.getDay() === 5;

  var dailySheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAMES.DAILY_LOG);
  var data = dailySheet.getDataRange().getValues();
  var header = data[0];
  var col = {};
  header.forEach(function (h, i) { col[h] = i; });

  var entries = [];
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    if (row[col['포함 Y/N']] !== 'Y') continue; // 사람이 포함으로 확정한 것만

    var category = normalizeCategory_(row[col['확정카테고리']] || row[col['카테고리(자동)']]);
    var text = row[col['확정 내용']] || row[col['내용(자동)']] || '';
    var name = row[col['확정 업무명']];
    if (name) text = String(name) + (text ? ' - ' + text : '');

    var dateVal = row[col['날짜']];
    var dateStr = dateVal ? Utilities.formatDate(new Date(dateVal), 'Asia/Seoul', 'yyyy-MM-dd') : '';
    // 날짜 열이 이미 'YYYY-MM-DD' 문자열인 경우(시트가 문자열로 저장한 경우)도 그대로 받아준다.
    if (typeof dateVal === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateVal)) dateStr = dateVal.slice(0, 10);

    entries.push({
      category: category,
      text: String(text),
      type: row[col['유형']],
      dateStr: dateStr
    });
  }

  var thisWeekItems = entries.filter(function (e) {
    if (e.dateStr) return inDateRange_(e.dateStr, thisMonday, thisFriday);
    if (e.type === '완료') return false; // 완료인데 날짜가 없는 건 귀속할 수 없어 제외(있을 수 없는 조합)
    if (e.type === '대기') return !isFriday; // 금요일 마감 전까지는 이번주 유지
    return e.type === '예정' || e.type === '후보';
  });

  var nextWeekItems = entries.filter(function (e) {
    if (e.dateStr) return inDateRange_(e.dateStr, nextMonday, nextFriday);
    if (e.type === '대기') return isFriday; // 금요일 마감 때 미완료만 다음주로 이월
    return false;
  });

  var weekSheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAMES.WEEKLY);
  var weekLabel = fmtMD_(thisMonday) + '~' + fmtMD_(thisFriday);
  var homepageExtraN = readHomepageExtraCount_(weekSheet);

  var thisWeekLines = renderColumn_(thisWeekItems, homepageExtraN);
  var nextWeekLines = renderColumn_(nextWeekItems, homepageExtraN);

  writeWeekBlock_(weekSheet, weekLabel, thisWeekLines, nextWeekLines);
}

function addDays_(date, n) {
  var d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

function normalizeCategory_(value) {
  if (!value) return '[기타]';
  var v = String(value).trim();
  if (CATEGORY_ORDER.indexOf(v) !== -1) return v;
  var bracketed = '[' + v.replace(/^\[|\]$/g, '') + ']';
  return CATEGORY_ORDER.indexOf(bracketed) !== -1 ? bracketed : '[기타]';
}

// 카테고리별로 묶어서 줄 배열을 만든다. 날짜 있는 항목은 날짜순으로, 같은 날짜가 이어지면
// 들여쓰기로 합친다. 날짜 없는 항목은 카테고리마다 1)부터 새로 번호를 매긴다.
function renderColumn_(items, homepageExtraN) {
  var byCategory = {};
  CATEGORY_ORDER.forEach(function (c) { byCategory[c] = []; });
  items.forEach(function (it) {
    (byCategory[it.category] || byCategory['[기타]']).push(it);
  });

  var lines = [];
  CATEGORY_ORDER.forEach(function (cat) {
    var list = byCategory[cat];
    if (!list.length && cat !== '[홈페이지]') return; // 홈페이지는 실적 없어도 항상 표시

    lines.push(cat);

    var dated = list.filter(function (it) { return it.dateStr; })
      .sort(function (a, b) { return a.dateStr < b.dateStr ? -1 : (a.dateStr > b.dateStr ? 1 : 0); });
    var undated = list.filter(function (it) { return !it.dateStr; });

    var lastDate = null;
    dated.forEach(function (it) {
      if (it.dateStr === lastDate) {
        lines.push(INDENT_ + it.text);
      } else {
        lines.push(fmtDateLabel_(it.dateStr) + ' ' + it.text);
        lastDate = it.dateStr;
      }
    });

    undated.forEach(function (it, idx) {
      var suffix = it.type === '대기' ? ' (대기 중)' : '';
      lines.push((idx + 1) + ') ' + it.text + suffix);
    });

    if (cat === '[홈페이지]') {
      lines.push('그외 홈페이지 반영 ' + homepageExtraN + '건');
    }
    lines.push('');
  });

  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

// 재생성 전에 맨 위 블록에서 '그외 홈페이지 반영 N건' 값을 읽어 보존한다.
function readHomepageExtraCount_(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  var scanRows = Math.min(lastRow - 1, 80);
  var values = sheet.getRange(2, 2, scanRows, 2).getValues();
  for (var i = 0; i < values.length; i++) {
    for (var c = 0; c < 2; c++) {
      var m = /그외 홈페이지 반영 (\d+)건/.exec(String(values[i][c]));
      if (m) return Number(m[1]);
    }
  }
  return 0;
}

// 맨 위 블록의 주차 라벨이 이번 주와 같으면 그 블록만 지우고 새로 쓰고(재생성), 다르면
// 맨 위에 새 블록을 추가한다(과거 주차는 그대로 아래로 밀림 = 동결).
function writeWeekBlock_(sheet, weekLabel, thisWeekLines, nextWeekLines) {
  var lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    var topLabel = sheet.getRange(2, 1).getValue();
    if (topLabel === weekLabel) {
      var labelColumn = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      var blockLen = 1;
      for (var i = 1; i < labelColumn.length; i++) {
        if (labelColumn[i][0]) break;
        blockLen++;
      }
      sheet.deleteRows(2, blockLen);
    }
  }

  var maxLines = Math.max(thisWeekLines.length, nextWeekLines.length, 1);
  sheet.insertRowsBefore(2, maxLines);
  var rows = [];
  for (var r = 0; r < maxLines; r++) {
    rows.push([r === 0 ? weekLabel : '', thisWeekLines[r] || '', nextWeekLines[r] || '']);
  }
  sheet.getRange(2, 1, maxLines, 3).setValues(rows);
}
