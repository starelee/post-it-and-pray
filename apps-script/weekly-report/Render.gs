// 일일_업무로그 -> 주간보고 렌더러. 항목당 한 행, A열 주차·기간 / B열 이번주 / C열 다음주.
// D열(숨김)에 그 줄의 소스키를 남겨서 나중에 원천_로그/일일_업무로그로 추적할 수 있게 한다.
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

    var dateStr = normalizeDateStr_(row[col['날짜']]);
    var sourceKey = String(row[col['소스키']] || '');

    // post-it 하위항목 완료는 소스키가 "task.id_subtask.id" 형태라 '_' 앞부분이 상위 카드 id다.
    // 같은 상위 카드의 완료가 같은 날짜에 여럿이면 한 줄로 묶어서 "상위 제목"이 줄마다
    // 반복되지 않게 한다(아래 renderColumn_의 mergeSameGroup_). 그 외(카드 자체 완료,
    // 캘린더·팀룸 등)는 소스키 전체를 그룹 키로 써서 서로 합쳐지지 않는다.
    var underscoreIdx = sourceKey.indexOf('_');
    var groupKey = dateStr + '|' + (underscoreIdx !== -1 ? sourceKey.slice(0, underscoreIdx) : sourceKey);

    entries.push({
      category: category,
      text: String(text),
      type: row[col['유형']],
      dateStr: dateStr,
      sourceKey: sourceKey,
      groupKey: groupKey
    });
  }

  var thisWeekItems = entries.filter(function (e) {
    if (e.dateStr) return inDateRange_(e.dateStr, thisMonday, thisFriday);
    if (e.type === '완료') return false; // 완료인데 날짜가 없는 건 귀속할 수 없어 제외(있을 수 없는 조합)
    if (e.type === '대기') return !isFriday; // 금요일 마감 전까지는 이번주 유지
    return e.type === '예정' || e.type === '후보';
  });

  var nextWeekItemsRaw = entries.filter(function (e) {
    if (e.dateStr) return inDateRange_(e.dateStr, nextMonday, nextFriday);
    if (e.type === '대기') return isFriday; // 금요일 마감 때 미완료만 다음주로 이월
    return false;
  });

  // 이번 주에 이미 완료 실적으로 잡힌 post-it 카드(하위항목 완료 또는 카드 자체 완료)는, 같은
  // 카드가 scheduled 보드에 다음 주 날짜로도 올라가 있어도 다음주 계획에 중복으로 넣지 않는다
  // (예: 하위항목은 이번주 실적에, 상위 카드는 다음주 12/22 예정으로 또 나오는 문제 — 2026-12-18
  // 보고 수정). post-it 카드 id는 Date.now() 기반 숫자라 10자리 이상 숫자인 소스키로만 판별해서
  // 캘린더·팀룸 소스키와 우연히 겹치지 않게 한다.
  var doneParentIdsThisWeek = {};
  entries.forEach(function (e) {
    if (e.type !== '완료' || !e.dateStr || !inDateRange_(e.dateStr, thisMonday, thisFriday)) return;
    var us = e.sourceKey.indexOf('_');
    var parentId = us !== -1 ? e.sourceKey.slice(0, us) : e.sourceKey;
    if (/^\d{10,}$/.test(parentId)) doneParentIdsThisWeek[parentId] = true;
  });
  var nextWeekItems = nextWeekItemsRaw.filter(function (e) {
    if (e.type === '완료') return true;
    var us = e.sourceKey.indexOf('_');
    var parentId = us !== -1 ? e.sourceKey.slice(0, us) : e.sourceKey;
    return !doneParentIdsThisWeek[parentId];
  });

  var weekSheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAMES.WEEKLY);
  var weekLabel = fmtMD_(thisMonday) + '~' + fmtMD_(thisFriday);
  var homepageExtraN = readHomepageExtraCount_(weekSheet);

  var thisWeekRendered = renderColumn_(thisWeekItems, homepageExtraN);
  var nextWeekRendered = renderColumn_(nextWeekItems, homepageExtraN);

  writeWeekBlock_(weekSheet, weekLabel, thisWeekRendered, nextWeekRendered);
}

function addDays_(date, n) {
  var d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

function normalizeCategory_(value) {
  if (!value) return '[기타]';
  var v = String(value).trim();
  if (v === UNSORTED_CATEGORY_) return UNSORTED_CATEGORY_;
  if (CATEGORY_ORDER.indexOf(v) !== -1) return v;
  var bracketed = '[' + v.replace(/^\[|\]$/g, '') + ']';
  if (bracketed === UNSORTED_CATEGORY_) return UNSORTED_CATEGORY_;
  return CATEGORY_ORDER.indexOf(bracketed) !== -1 ? bracketed : '[기타]';
}

// 카테고리별로 묶어서 줄 배열을 만든다. 날짜 있는 항목은 날짜순으로, 같은 상위 카드(post-it
// 하위항목들)가 같은 날짜에 여럿 완료됐으면 한 줄로 합친다(mergeSameGroup_). 그 외에 같은
// 날짜가 이어지면 들여쓰기로 표시. 날짜 없는 항목은 카테고리마다 1)부터 새로 번호를 매긴다.
// 고정 4개 카테고리 뒤에, 분류가 불확실한 항목([분류 필요] — MergeLog.gs 참고)이 있으면 맨
// 아래에 한 번 더 붙인다(비어 있으면 생략 — [홈페이지]처럼 항상 표시하지는 않음).
// 반환값은 {lines, keys} — keys[i]는 lines[i]에 대응하는 소스키(여러 건 합쳐졌으면 쉼표로 이어
// 붙임, 카테고리 표시줄·빈 줄·'그외 홈페이지' 줄은 빈 문자열) — D열 추적용.
function renderColumn_(items, homepageExtraN) {
  var byCategory = {};
  CATEGORY_ORDER.concat([UNSORTED_CATEGORY_]).forEach(function (c) { byCategory[c] = []; });
  items.forEach(function (it) {
    (byCategory[it.category] || byCategory['[기타]']).push(it);
  });

  var lines = [];
  var keys = [];

  function renderCategory_(cat, alwaysShow) {
    var list = byCategory[cat];
    if (!list.length && !alwaysShow) return;

    lines.push(cat);
    keys.push('');

    var dated = mergeSameGroup_(list.filter(function (it) { return it.dateStr; }))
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
      keys.push(it.sourceKeys.join(','));
    });

    undated.forEach(function (it, idx) {
      var suffix = it.type === '대기' ? ' (대기 중)' : '';
      lines.push((idx + 1) + ') ' + it.text + suffix);
      keys.push(it.sourceKey || '');
    });

    if (cat === '[홈페이지]') {
      lines.push('그외 홈페이지 반영 ' + homepageExtraN + '건');
      keys.push('');
    }
    lines.push('');
    keys.push('');
  }

  CATEGORY_ORDER.forEach(function (cat) { renderCategory_(cat, cat === '[홈페이지]'); });
  renderCategory_(UNSORTED_CATEGORY_, false);

  while (lines.length && lines[lines.length - 1] === '') { lines.pop(); keys.pop(); }
  return { lines: lines, keys: keys };
}

// 같은 groupKey(날짜+상위 카드 id)를 가진 항목들을 하나로 합친다. "상위 - 하위" 형태의 문구가
// 전부 같은 상위 접두사를 공유하면 상위 제목은 한 번만 쓰고 하위 내용만 쉼표로 이어붙인다(예:
// "법인카드 - 영수증 정리, 결제 확인, 제출"). 접두사가 서로 다르면 그냥 ' / '로 이어붙인다.
function mergeSameGroup_(items) {
  var groups = {};
  var order = [];
  items.forEach(function (it) {
    if (!groups[it.groupKey]) {
      groups[it.groupKey] = { dateStr: it.dateStr, type: it.type, texts: [], sourceKeys: [] };
      order.push(it.groupKey);
    }
    groups[it.groupKey].texts.push(it.text);
    groups[it.groupKey].sourceKeys.push(it.sourceKey);
  });
  return order.map(function (gk) {
    var g = groups[gk];
    return { dateStr: g.dateStr, type: g.type, text: combineTexts_(g.texts), sourceKeys: g.sourceKeys };
  });
}

function combineTexts_(texts) {
  if (texts.length === 1) return texts[0];
  var split = texts.map(function (t) {
    var idx = t.indexOf(' - ');
    return idx === -1 ? null : { prefix: t.slice(0, idx), rest: t.slice(idx + 3) };
  });
  var samePrefix = split.every(function (s) { return s && s.prefix === split[0].prefix; });
  if (samePrefix) {
    return split[0].prefix + ' - ' + split.map(function (s) { return s.rest; }).join(', ');
  }
  return texts.join(' / ');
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
// 맨 위에 새 블록을 추가한다(과거 주차는 그대로 아래로 밀림 = 동결). D열(숨김)에는 그 줄을
// 만든 소스키를 남겨서 나중에 원천_로그/일일_업무로그로 추적할 수 있게 한다.
function writeWeekBlock_(sheet, weekLabel, thisWeekRendered, nextWeekRendered) {
  var thisWeekLines = thisWeekRendered.lines, thisWeekKeys = thisWeekRendered.keys;
  var nextWeekLines = nextWeekRendered.lines, nextWeekKeys = nextWeekRendered.keys;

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
    var sourceKeyNote = [thisWeekKeys[r], nextWeekKeys[r]].filter(Boolean).join(' | ');
    rows.push([r === 0 ? weekLabel : '', thisWeekLines[r] || '', nextWeekLines[r] || '', sourceKeyNote]);
  }
  sheet.getRange(2, 1, maxLines, 4).setValues(rows);
  sheet.hideColumns(4);
}
