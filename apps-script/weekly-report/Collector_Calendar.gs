// 수집기 2: thisprizeis 계정의 🌶Schedule 캘린더 하나만 읽는다(selee818에 공유됨).
// 일정 설명(description)은 이름·전화번호·주소 등이 섞여 있을 수 있어 절대 가져오지 않고,
// 제목(summary)만 쓴다 — '원문 복사 금지, 한 줄 요약만' 규칙.
// 🌶Schedule 캘린더에 있는 일정은 전부 업무라고 확인받아서(다른 캘린더는 아예 읽지 않음),
// 팀룸과 달리 '후보'가 아니라 바로 포함되는 실적으로 쌓는다. 단, 일정 존재 ≠ 완료이므로
// 오늘(Asia/Seoul) 이전/당일 일정만 '활성'(→완료)으로, 아직 오지 않은 미래 일정은 '예정'으로
// 구분한다(그렇지 않으면 아직 열리지 않은 회의까지 '완료'로 잡히는 문제가 생긴다).
// 수집 범위는 앞뒤 14일(개인 일정까지 섞여 들어옴)이 아니라 이번 주~다음 주(월~금)로 좁힌다 —
// 주간보고가 쓰는 범위와 맞춰서 관계없는 주의 일정이 섞이지 않게.
function collectCalendar() {
  var cfg = getConfig_();
  var cal;
  try {
    cal = CalendarApp.getCalendarById(cfg.scheduleCalendarId);
  } catch (e) {
    logCollectRun_('calendar', 0, true, '캘린더 접근 실패: ' + e.message, '');
    return;
  }
  if (!cal) {
    logCollectRun_('calendar', 0, true, '캘린더를 찾을 수 없음: ' + cfg.scheduleCalendarId, '');
    return;
  }

  var now = new Date();
  var start = mondayOfWeek_(now);
  var end = new Date(start);
  end.setDate(end.getDate() + 11); // 이번 주 월요일부터 다음 주 금요일까지(11일)
  end.setHours(23, 59, 59, 999);

  var events;
  try {
    events = cal.getEvents(start, end);
  } catch (e) {
    logCollectRun_('calendar', 0, true, e.message, '');
    return;
  }

  var todayStr = Utilities.formatDate(now, 'Asia/Seoul', 'yyyy-MM-dd');
  var rows = events.map(function (ev) {
    var occDate = Utilities.formatDate(ev.getStartTime(), 'Asia/Seoul', 'yyyy-MM-dd');
    return {
      sourceKey: ev.getId() + '@' + occDate,
      source: 'calendar',
      collectedAt: now,
      rawDate: occDate,
      dateBasis: '실측',
      text: ev.getTitle(),
      categoryHint: '',
      project: '',
      status: occDate <= todayStr ? '활성' : '예정'
    };
  });

  var upsertResult = upsertSourceRows_(rows);
  var reason = upsertResult.quarantined ? '격리 ' + upsertResult.quarantined + '건' : '';
  logCollectRun_('calendar', rows.length, false, reason, now.toISOString());
}

// 정비용: 원천_로그에 이미 들어간 캘린더 행 중, 수집기 범위(이번 주 월~다음 주 금) 밖이라
// collectCalendar()가 더 이상 갱신하지 않는 옛 행의 상태(활성/예정)를 오늘 날짜 기준으로 바로
// 잡는다. 범위를 좁히기 전(+-14일)에 들어온 미래 일정이 '활성'(완료)으로 영영 남아있는 문제를
// 고치기 위한 것 — 행을 지우거나 새로 만들지 않고 '상태' 칸만 고친다.
function fixCalendarPastFutureStatus() {
  var sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAMES.SOURCE_LOG);
  var data = sheet.getDataRange().getValues();
  var header = data[0];
  var col = {};
  header.forEach(function (h, i) { col[h] = i; });

  var todayStr = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
  var fixed = 0;
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    if (row[col['소스']] !== 'calendar') continue;
    var status = row[col['상태']];
    if (status !== '활성' && status !== '예정') continue; // 격리 등은 건드리지 않음
    var dateStr = normalizeDateStr_(row[col['원본날짜']]);
    if (!dateStr) continue;
    var correct = dateStr <= todayStr ? '활성' : '예정';
    if (status !== correct) {
      sheet.getRange(i + 1, col['상태'] + 1).setValue(correct);
      fixed++;
    }
  }
  logCollectRun_('calendar', 0, false, '상태 정비 ' + fixed + '건 고침', '');
}
