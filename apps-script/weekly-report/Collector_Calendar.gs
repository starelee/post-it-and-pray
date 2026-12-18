// 수집기 2: thisprizeis 계정의 🌶Schedule 캘린더(읽기 공유됨)
// 일정 설명(description)은 이름·전화번호·주소 등이 섞여 있을 수 있어 절대 가져오지 않고,
// 제목(summary)만 쓴다 — '원문 복사 금지, 한 줄 요약만' 규칙.
// 일정 존재 ≠ 완료이므로 여기서는 '예정/실적 후보'로만 적재하고, 완료 판정은 하지 않는다.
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
  var start = new Date(now);
  start.setDate(start.getDate() - 14);
  var end = new Date(now);
  end.setDate(end.getDate() + 14);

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
      status: '활성'
    };
  });

  var upsertResult = upsertSourceRows_(rows);
  var reason = upsertResult.quarantined ? '격리 ' + upsertResult.quarantined + '건' : '';
  logCollectRun_('calendar', rows.length, false, reason, now.toISOString());
}
