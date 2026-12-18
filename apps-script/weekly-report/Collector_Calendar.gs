// 수집기 2: thisprizeis 계정의 🌶Schedule 캘린더(selee818에 공유됨)
// 일정 설명(description)은 이름·전화번호·주소 등이 섞여 있을 수 있어 절대 가져오지 않고,
// 제목(summary)만 쓴다 — '원문 복사 금지, 한 줄 요약만' 규칙.
// 일정 존재 ≠ 완료이고 개인 일정과 업무 일정을 자동으로 구분할 신뢰할 만한 신호가 없어서,
// 팀룸과 같은 방식으로 전부 '후보'로만 쌓는다 — 보고서에 넣을지는 일일_업무로그에서 사람이 정한다.
// 수집 범위도 앞뒤 14일(개인 일정까지 섞여 들어옴)이 아니라 이번 주~다음 주(월~금)로 좁힌다 —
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
      status: '후보'
    };
  });

  var upsertResult = upsertSourceRows_(rows);
  var reason = upsertResult.quarantined ? '격리 ' + upsertResult.quarantined + '건' : '';
  logCollectRun_('calendar', rows.length, false, reason, now.toISOString());
}
