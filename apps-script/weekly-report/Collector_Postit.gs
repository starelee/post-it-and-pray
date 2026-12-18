// 수집기 1: post-it-and-pray API (Pepper 프로젝트만)
// 완료시각 필드가 없으면(이 필드가 생기기 전에 완료된 하위항목) '완료로 처음 관측된 수집일'에
// 귀속시키고 날짜근거를 '추정'으로 남긴다 — 근거 낮음 표시를 여기서 함께 한다.
// 이름에 밑줄을 붙이면 Apps Script가 '비공개'로 취급해 실행 드롭다운과 메뉴 호출 대상에서
// 빠질 수 있어 일부러 밑줄 없이 둔다(내부 헬퍼 함수들은 그대로 _ 유지).
function collectPostit() {
  var cfg = getConfig_();
  if (!cfg.postitApiKey) {
    logCollectRun_('postit', 0, true, 'POSTIT_API_KEY 미설정', '');
    return;
  }

  var boards = ['today', 'waiting', 'someday', 'scheduled', 'archive'];
  var rows = [];
  var failed = false;
  var reason = '';

  boards.forEach(function (board) {
    try {
      var url = cfg.postitApiBase + '/api/tasks?project=' + encodeURIComponent(cfg.postitProjectId) + '&board=' + board;
      var res = UrlFetchApp.fetch(url, {
        headers: { Authorization: 'Bearer ' + cfg.postitApiKey },
        muteHttpExceptions: true
      });
      if (res.getResponseCode() !== 200) {
        failed = true;
        reason += board + ':HTTP' + res.getResponseCode() + ' ';
        return;
      }
      var json = JSON.parse(res.getContentText());
      (json.tasks || []).forEach(function (task) {
        rows = rows.concat(buildPostitRows_(task, board));
      });
    } catch (e) {
      failed = true;
      reason += board + ':' + e.message + ' ';
    }
  });

  var upsertResult = upsertSourceRows_(rows);
  if (upsertResult.quarantined) reason += '격리 ' + upsertResult.quarantined + '건 ';
  logCollectRun_('postit', rows.length, failed, reason, new Date().toISOString());
}

function buildPostitRows_(task, board) {
  var out = [];
  var collectedAt = new Date();
  var project = task.projectName || '';
  var todayStr = Utilities.formatDate(collectedAt, 'Asia/Seoul', 'yyyy-MM-dd');

  // 하위항목 완료 = 완료일 실적 (브리핑 핵심 로직 1)
  if (task.subtasks && task.subtasks.length) {
    task.subtasks.forEach(function (st) {
      if (!st.done) return;
      var key = task.id + '_' + st.id;
      var hasTimestamp = !!st.doneAt;
      out.push({
        sourceKey: key,
        source: 'postit',
        collectedAt: collectedAt,
        rawDate: hasTimestamp ? st.doneAt.slice(0, 10) : todayStr,
        dateBasis: hasTimestamp ? '실측' : '추정(완료로 처음 관측된 수집일, 근거 낮음)',
        text: task.text + ' - ' + st.text,
        categoryHint: '',
        project: project,
        status: '활성'
      });
    });
  }

  // 카드 자체가 완료된 경우(하위항목 유무와 무관하게 부모 카드 자체의 완료 실적)
  if (task.done) {
    out.push({
      sourceKey: String(task.id),
      source: 'postit',
      collectedAt: collectedAt,
      rawDate: task.doneAt || todayStr,
      dateBasis: task.doneAt ? '실측' : '추정(근거 낮음)',
      text: task.text,
      categoryHint: '',
      project: project,
      status: '활성'
    });
  } else if (board === 'waiting' || board === 'scheduled' || board === 'someday') {
    // 대기/예정 스냅샷 — 완료 전까지 상태만 갱신(매일 upsert로 최신 내용 유지)
    out.push({
      sourceKey: String(task.id),
      source: 'postit',
      collectedAt: collectedAt,
      rawDate: task.scheduledDate || '',
      dateBasis: task.scheduledDate ? '실측' : '',
      text: task.text,
      categoryHint: '',
      project: project,
      status: board === 'waiting' ? '대기' : '예정'
    });
  }

  return out;
}
