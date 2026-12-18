// 원천_로그 -> 일일_업무로그 병합. 자동 칸만 갱신하고, 오른쪽 수동 확정 칸(확정 업무명·
// 확정카테고리·확정 내용·포함 Y/N·메모)은 사람이 적은 값을 절대 덮어쓰지 않는다.
//
// 격리(원천_로그 상태=격리) 행: 새로 추가하지는 않지만, 이미 일일_업무로그에 들어가 있던 행이면
// 내용(자동)·유형만 격리 표시로 갱신한다 — 격리되기 전에 이미 원문이 그대로 들어가 있던 행이
// 그대로 남아있던 버그(이메일 등 leak) 수정. 격리 전에 들어간 것이므로 확정 내용(수동 칸)까지
// 건드리지는 않는다.
//
// 포함 Y/N 기본값: post-it과 캘린더(🌶Schedule 일정=전부 업무로 확인받음)는 Y, 팀룸은
// 라벨만으로 완료를 판정하지 않는다는 원칙 때문에 사람이 확인하기 전까지 빈 값(후보). post-it
// 하위항목 완료일에 실제 완료시각이 없어 '추정(근거 낮음)'으로 귀속한 날짜는, 첫 수집 시점에
// 수십 건이 한꺼번에 오늘로 쏠려 들어오는 문제가 있어 기본값을 Y로 주지 않는다(사람이 날짜를
// 확인하고 넣고 싶으면 직접 Y로 바꾸면 됨).
//
// 캘린더 소스는 수집기 자체가 "이번 주 월~다음 주 금"만 읽으므로, 그 범위 밖 날짜는 더 이상
// 수집기가 갱신하지 않는 옛 데이터다 — 새로 일일_업무로그에 추가하거나 포함 Y/N 기본값을 주지는
// 않되, 이미 들어가 있던 행이면 자동 칸(유형 등)은 최신 원천_로그 값으로 계속 맞춰 둔다(예:
// 과거 ±14일 수집 때 잘못 '완료'로 들어간 미래 일정을 Collector_Calendar.gs가 '예정'으로 고친 뒤
// 그 값이 일일_업무로그에도 반영되게).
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
    var sourceKey = row[scol['소스키']];
    var source = row[scol['소스']];
    var text = row[scol['원본텍스트(요약)']] || '';
    var existingRow = existingIndex[sourceKey];

    if (status === '격리') {
      // 격리되기 전에 이미 원문 그대로 들어간 행이 있으면 자동 칸만 안전한 값으로 바로잡는다.
      // 새로 격리된 행을 업무 로그에 추가하지는 않는다.
      if (existingRow) {
        dstSheet.getRange(existingRow, dcol['유형'] + 1).setValue('격리');
        dstSheet.getRange(existingRow, dcol['내용(자동)'] + 1).setValue(text);
      }
      continue;
    }

    var rawDate = normalizeDateStr_(row[scol['원본날짜']]);
    var dateBasis = row[scol['날짜근거']];
    var categoryHint = row[scol['카테고리후보']];
    var inCalWindow = source !== 'calendar' || inDateRange_(rawDate, calWindowStart, calWindowEnd);

    // 캘린더 소스가 수집기 범위 밖이고 일일_업무로그에 아예 없던 행이면 새로 추가하지 않는다.
    if (source === 'calendar' && !inCalWindow && !existingRow) continue;

    var type = statusToType_(status);
    // 카테고리후보가 '분류 필요'면(이번 주 활동 없는 오래된 waiting 카드 — Collector_Postit.gs
    // 참고) 무조건 [분류 필요]로 보낸다. 아니면 키워드로 추측하고, 그마저 못 맞추면([기타]로
    // 섣불리 넣지 않고) 역시 [분류 필요]로 보내 사람이 직접 카테고리를 정하게 한다.
    var category = categoryHint === '분류 필요' ? UNSORTED_CATEGORY_ : (guessCategory_(text) || UNSORTED_CATEGORY_);
    var isLowConfidencePostit = source === 'postit' && String(dateBasis).indexOf('추정') === 0;
    var isDeferredPostit = source === 'postit' && status === '보류'; // someday로 이관된 카드의 완료 — 실적 아님
    // 물음표/물결 섞인 혼잣말성 문구("이게 최선임? (너무 많지 않음?..)" 등)나, 캘린더의 조율성
    // 일정("~ 장소 조율")은 실적 보고로 보기 애매해서 기본 포함(Y)으로 자동 승격하지 않는다 — 행은
    // 그대로 수집하고, 일일_업무로그에서 사람이 보고 넣을지 정한다(완료 판정을 내용만 보고 성급히
    // 하지 않는다는 원칙과 같은 이유).
    var looksLikeMusing = /[?？]/.test(text);
    var looksLikeCoordination = source === 'calendar' && text.indexOf('조율') !== -1;
    var defaultInclude = !looksLikeMusing && !looksLikeCoordination &&
      ((source === 'calendar' && inCalWindow) || (source === 'postit' && !isLowConfidencePostit && !isDeferredPostit)) ? 'Y' : '';

    if (existingRow) {
      // 자동 칸(날짜·유형·카테고리(자동)·내용(자동)·날짜근거)만 갱신.
      dstSheet.getRange(existingRow, dcol['날짜'] + 1).setValue(rawDate);
      dstSheet.getRange(existingRow, dcol['유형'] + 1).setValue(type);
      dstSheet.getRange(existingRow, dcol['카테고리(자동)'] + 1).setValue(category);
      dstSheet.getRange(existingRow, dcol['내용(자동)'] + 1).setValue(text);
      dstSheet.getRange(existingRow, dcol['날짜근거'] + 1).setValue(dateBasis || '');

      // 포함 Y/N이 비어 있고 다른 수동 칸도 전부 비어 있으면(=사람이 아직 손댄 적 없는 행)
      // 현재 소스 기준 기본값으로 한 번만 채운다. 수동 칸에 뭐라도 적혀 있으면 절대 건드리지 않음.
      // 캘린더가 수집 범위 밖인 경우는 기본값을 새로 주지 않는다(이미 Y였다면 그대로 둠 — 삭제는
      // 사람 확인 후라는 원칙과 같은 이유로 건드리지 않되, 더 늘리지도 않음).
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
  if (status === '보류') return '보류'; // someday 이관 — 완료로 세지 않음(아래 defaultInclude 참고)
  return status || '';
}

// 카테고리 자동 분류 — 어디까지나 초안이고, 틀리면 일일_업무로그의 '확정카테고리'에서 사람이
// 고친다. 카테고리는 CATEGORY_ORDER([홍보]/[홈페이지]/[디자인]/[기타]) 4개 고정.
var CATEGORY_KEYWORDS_ = [
  { category: '[홈페이지]', keywords: ['홈페이지', '웹사이트', 'WAF', 'PMS', '어드민', '상담사페이지', '대출계산기', 'DB', '서버', '취약점', 'WEB-', '게시글 업로드'] }, // '게시글 업로드'는 홈페이지 게시판에 올리는 작업 제목에 실제로 쓰는 표현(2026-12-18 확인)이라 추가
  { category: '[디자인]', keywords: ['디자인', '배너', '리플렛', '홍보물 디자인', '시안', '납품', '클립아트'] },
  { category: '[홍보]', keywords: ['홍보', '보도', '기자', '인터뷰', '기사', '언론', '점심'] } // '점심'은 🌶Schedule 캘린더의 매체 관계 점심 일정 제목에 실제로 들어가는 패턴(2026-12-18 확인)이라 추가
];

// 못 맞추면 '[기타]'로 바로 넣지 않고 null을 돌려준다 — 호출부(MergeLog.gs의 mergeToDailyLog)가
// [분류 필요]로 보내 사람이 직접 정하게 한다. "확실한 [기타]"는 아직 키워드 목록이 없으니, 실제로
// 더 쌓이면 키워드를 추가하면 된다(예: '위탁업체 수정'처럼 홈페이지 업로드인지 애매한 건은 섣불리
// 키워드로 안 넣었다 — post-it 데이터에 카테고리·태그 필드가 따로 없어서(API.md 확인) 제목
// 키워드 매칭이 유일한 판별 근거다).
function guessCategory_(text) {
  for (var i = 0; i < CATEGORY_KEYWORDS_.length; i++) {
    var entry = CATEGORY_KEYWORDS_[i];
    for (var j = 0; j < entry.keywords.length; j++) {
      if (text.indexOf(entry.keywords[j]) !== -1) return entry.category;
    }
  }
  return null;
}
