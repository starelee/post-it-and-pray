// 수집기 1: post-it-and-pray API (Pepper 프로젝트만)
// 완료시각 필드가 없으면(이 필드가 생기기 전에 완료된 하위항목) '완료로 처음 관측된 수집일'에
// 귀속시키고 날짜근거를 '추정'으로 남긴다 — 근거 낮음 표시를 여기서 함께 한다.
// 이름에 밑줄을 붙이면 Apps Script가 '비공개'로 취급해 실행 드롭다운과 메뉴 호출 대상에서
// 빠질 수 있어 일부러 밑줄 없이 둔다(내부 헬퍼 함수들은 그대로 _ 유지).
// '이관(moved)' 여부는 post-it API에 별도 필드가 있는 게 아니라, 카드가 지금 어느 보드에
// 있는지(=이 함수가 받는 board 인자) 그 자체가 그 정보다 — 카드가 현재 someday(언젠가) 보드에
// 있으면 '실제로 하기로 한 일'에서 빠진 상태이므로, 완료 표시가 남은 하위항목이 있어도 '완료
// 실적'으로 세지 않는다(아래 buildPostitRows_).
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
  var now = new Date();
  var thisMonday = mondayOfWeek_(now);
  var thisFriday = addDays_(thisMonday, 4);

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
        rows = rows.concat(buildPostitRows_(task, board, thisMonday, thisFriday));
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

function buildPostitRows_(task, board, thisMonday, thisFriday) {
  var out = [];
  var collectedAt = new Date();
  var project = task.projectName || '';
  var todayStr = Utilities.formatDate(collectedAt, 'Asia/Seoul', 'yyyy-MM-dd');
  var hasDoneSubtask = !!(task.subtasks && task.subtasks.some(function (st) { return st.done; }));

  // 하위항목 완료 = 완료일 실적 (브리핑 핵심 로직 1). 단, 카드가 지금 someday(언젠가) 보드에
  // 있으면 '이관'된 것이라 완료 실적으로 세지 않는다 — 행 자체는 그대로 남기되(삭제 아님)
  // 상태를 '보류'로 남겨서 병합 단계가 기본 포함(Y)으로 치지 않게 한다.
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
        status: board === 'someday' ? '보류' : '활성'
      });
    });
  }

  // 카드 자체가 완료된 경우의 실적. 단, 완료된 하위항목이 하나라도 있으면 그 줄들이 이미 위에서
  // "상위 제목 - 하위1, 하위2, ..." 한 줄로 렌더러(Render.gs)에서 합쳐지므로, 부모 카드 완료를
  // 또 별도 줄로 안 붙인다(상위 카드 이름이 중복 표시되는 문제 — 2026-12-18 보고 수정).
  if (task.done && !hasDoneSubtask) {
    out.push({
      sourceKey: String(task.id),
      source: 'postit',
      collectedAt: collectedAt,
      rawDate: task.doneAt || todayStr,
      dateBasis: task.doneAt ? '실측' : '추정(근거 낮음)',
      text: task.text,
      categoryHint: '',
      project: project,
      status: board === 'someday' ? '보류' : '활성'
    });
  } else if (!task.done && board === 'waiting') {
    // 대기 스냅샷 — 완료 전까지 상태만 갱신(매일 upsert로 최신 내용 유지). waiting 보드 카드는
    // post-it API상 scheduledDate가 존재하지 않는 필드라(SCHEMA.md) 날짜 없이 '진행중' 번호
    // 목록으로 표시된다. 이번 주 활동(하위 완료·수정·마감일)이 전혀 없는 오래된 열린 카드는
    // "미뤄두기만 한 안건"일 수 있어 카테고리후보를 '분류 필요'로 남긴다 — 행을 숨기거나 지우지
    // 않고, 렌더러가 평소 카테고리 '진행' 목록 대신 맨 아래 [분류 필요] 섹션으로 보내게 하는
    // 신호일 뿐이다(MergeLog.gs가 읽어서 카테고리(자동)에 반영).
    out.push({
      sourceKey: String(task.id),
      source: 'postit',
      collectedAt: collectedAt,
      rawDate: '',
      dateBasis: '',
      text: task.text,
      categoryHint: isActiveThisWeek_(task, thisMonday, thisFriday) ? '' : '분류 필요',
      project: project,
      status: '대기'
    });
  } else if (!task.done && (board === 'scheduled' || board === 'someday')) {
    // 예정 스냅샷 — 완료 전까지 상태만 갱신(매일 upsert로 최신 내용 유지)
    out.push({
      sourceKey: String(task.id),
      source: 'postit',
      collectedAt: collectedAt,
      rawDate: task.scheduledDate || '',
      dateBasis: task.scheduledDate ? '실측' : '',
      text: task.text,
      categoryHint: '',
      project: project,
      status: '예정'
    });
  }

  return out;
}

// waiting 카드가 이번 주에 실제로 움직였는지(하위항목 완료·수정·마감일 중 하나라도 이번 주
// 범위면 활동 있음) — 전부 아니면 "미뤄두기만 한" 오래된 카드로 보고 분류후보를 '분류 필요'로
// 남긴다(buildPostitRows_ 참고). updatedAt은 post-it API 문서(API.md)상 "미루기만으로는
// 안 올라감"이라 오직 실제 내용 변경만 활동으로 잡힌다.
function isActiveThisWeek_(task, monday, friday) {
  if (task.updatedAt && inDateRange_(String(task.updatedAt).slice(0, 10), monday, friday)) return true;
  if (task.deadline && inDateRange_(String(task.deadline).slice(0, 10), monday, friday)) return true;
  if (task.subtasks && task.subtasks.some(function (st) {
    return st.done && st.doneAt && inDateRange_(String(st.doneAt).slice(0, 10), monday, friday);
  })) return true;
  return false;
}
