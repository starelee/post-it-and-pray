// 원천_로그 -> 일일_업무로그 병합. 자동 칸만 갱신하고, 오른쪽 수동 확정 칸(확정 업무명·
// 확정카테고리·확정 내용·포함 Y/N·메모)은 사람이 적은 값을 절대 덮어쓰지 않는다.
// 격리된 행(원천_로그 상태=격리)은 업무 로그로 넘기지 않는다.
// 포함 Y/N 기본값: post-it과 캘린더(🌶Schedule 일정=전부 업무로 확인받음)는 Y, 팀룸은
// 라벨만으로 완료를 판정하지 않는다는 원칙 때문에 사람이 확인하기 전까지 빈 값(후보).
//
// 캘린더 소스는 수집기 자체가 "이번 주 월~다음 주 금"만 읽으므로, 병합도 같은 범위로 맞춘다 —
// 수집 범위를 좁히기 전(±14일)에 이미 들어온 범위 밖 옛 캘린더 행이 계속 병합되며 일일_업무로그에
// '완료'/'예정'으로 남는 걸 막기 위함(행 자체는 원천_로그에서 지우지 않음, 병합만 건너뜀).
function mergeToDailyLog() {
  var now = new Date();
  var calWindowStart = mondayOfWeek_(now);
  var calWindowEnd = addDays_(calWindowStart, 11);

  var srcSheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAMES.SOURCE_LOG);
  var dstSheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAMES.DAILY_LOG);

  var srcData = srcSheet.getDataRange().getValues();
  var srcHeader = srcData[0];
  var scol = {};
  srcHeader.forEach(function (h, i) { scol[h] = i; });

  var dstData = dstSheet.getDataRange().getValues();
  var dstHeader = dstData[0];
  var dcol = {};
  dstHeader.forEach(function (h, i) { dcol[h] = i; });

  var existingIndex = {};
  for (var i = 1; i < dstData.length; i++) {
    var key = dstData[i][dcol['소스키']];
    if (key) existingIndex[key] = i + 1; // 1-based 실제 행 번호
  }

  var toAppend = [];
  for (var r = 1; r < srcData.length; r++) {
    var row = srcData[r];
    var status = row[scol['상태']];
    if (status === '격리') continue;

    var sourceKey = row[scol['소스키']];
    var source = row[scol['소스']];
    var text = row[scol['원본텍스트(요약)']] || '';
    var rawDate = normalizeDateStr_(row[scol['원본날짜']]);
    var dateBasis = row[scol['날짜근거']];

    // 캘린더 소스는 수집기가 읽는 범위(이번 주 월~다음 주 금) 밖이면 병합하지 않는다
    // (범위를 좁히기 전에 들어온 옛 행이 계속 '완료'/'예정'으로 남는 걸 막음).
    if (source === 'calendar' && !inDateRange_(rawDate, calWindowStart, calWindowEnd)) continue;

    var type = statusToType_(status);
    var category = guessCategory_(text);
    var defaultInclude = (source === 'postit' || source === 'calendar') ? 'Y' : '';

    var existingRow = existingIndex[sourceKey];
    if (existingRow) {
      // 자동 칸(날짜·유형·카테고리(자동)·내용(자동)·날짜근거)만 갱신.
      dstSheet.getRange(existingRow, dcol['날짜'] + 1).setValue(rawDate);
      dstSheet.getRange(existingRow, dcol['유형'] + 1).setValue(type);
      dstSheet.getRange(existingRow, dcol['카테고리(자동)'] + 1).setValue(category);
      dstSheet.getRange(existingRow, dcol['내용(자동)'] + 1).setValue(text);
      dstSheet.getRange(existingRow, dcol['날짜근거'] + 1).setValue(dateBasis || '');

      // 포함 Y/N이 비어 있고 다른 수동 칸도 전부 비어 있으면(=사람이 아직 손댄 적 없는 행)
      // 현재 소스 기준 기본값으로 한 번만 채운다. 수동 칸에 뭐라도 적혀 있으면 절대 건드리지 않음.
      // (이미 메모리에 읽어둔 dstData에서 판단 — 추가 getRange 호출 없이)
      var existingRowValues = dstData[existingRow - 1];
      var manualTouched = ['확정 업무명', '확정카테고리', '확정 내용', '메모'].some(function (h) {
        return existingRowValues[dcol[h]] !== '';
      });
      if (!manualTouched && existingRowValues[dcol['포함 Y/N']] === '' && defaultInclude) {
        dstSheet.getRange(existingRow, dcol['포함 Y/N'] + 1).setValue(defaultInclude);
      }
    } else {
      var newRow = new Array(dstHeader.length).fill('');
      newRow[dcol['날짜']] = rawDate;
      newRow[dcol['유형']] = type;
      newRow[dcol['카테고리(자동)']] = category;
      newRow[dcol['내용(자동)']] = text;
      newRow[dcol['소스키']] = sourceKey;
      newRow[dcol['날짜근거']] = dateBasis || '';
      newRow[dcol['포함 Y/N']] = defaultInclude;
      toAppend.push(newRow);
    }
  }

  if (toAppend.length) {
    dstSheet.getRange(dstSheet.getLastRow() + 1, 1, toAppend.length, dstHeader.length).setValues(toAppend);
  }
}

function statusToType_(status) {
  if (status === '활성') return '완료';
  if (status === '대기') return '대기';
  if (status === '예정') return '예정';
  if (status === '후보') return '후보';
  return status || '';
}

// 카테고리 자동 분류 — 어디까지나 초안이고, 틀리면 일일_업무로그의 '확정카테고리'에서 사람이
// 고친다. 카테고리는 CATEGORY_ORDER([홍보]/[홈페이지]/[디자인]/[기타]) 4개 고정.
var CATEGORY_KEYWORDS_ = [
  { category: '[홈페이지]', keywords: ['홈페이지', '웹사이트', 'WAF', 'PMS', '어드민', '상담사페이지', '대출계산기', 'DB', '서버', '취약점', 'WEB-'] },
  { category: '[디자인]', keywords: ['디자인', '배너', '리플렛', '홍보물 디자인', '시안', '납품', '클립아트'] },
  { category: '[홍보]', keywords: ['홍보', '보도', '기자', '인터뷰', '기사', '언론'] }
];

function guessCategory_(text) {
  for (var i = 0; i < CATEGORY_KEYWORDS_.length; i++) {
    var entry = CATEGORY_KEYWORDS_[i];
    for (var j = 0; j < entry.keywords.length; j++) {
      if (text.indexOf(entry.keywords[j]) !== -1) return entry.category;
    }
  }
  return '[기타]';
}
