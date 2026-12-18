// 수집기 3: AI 팀 회의실(팀룸) 읽기 전용 REST API
// 베이스 URL/토큰은 Script Properties에서만 읽는다 — 코드에 값 적지 않음.
//   TEAMROOM_API_BASE  (기본 https://ai-team-room-d7g.pages.dev)
//   TEAMROOM_API_KEY   (필수, read 범위 토큰)
//   TEAMROOM_ROOM_SLUGS (선택, 쉼표 구분. 비우면 /api/rooms에서 이름에 'pepper'가
//                         들어간 방을 자동으로 찾고, 없으면 'general'로 돌아감)
//
// 쓰기·MCP·admin은 403이고 GET /api/rooms, GET /api/rooms/:slug/messages만 허용됨(2026-12-18
// 기준 확인). after/limit 쿼리 지원 여부가 불확실해서 워터마크(마지막 메시지 id)는 보내보되,
// 서버가 무시하고 전체를 돌려줘도 소스키(메시지 id) upsert라 중복은 안 생긴다.
//
// '라벨만으로 완료 판정 금지' 규칙 때문에, 여기서는 완료 여부를 판정하지 않고 '후보'로만
// 쌓는다 — 실제로 쓸지/어떤 업무로 볼지는 일일_업무로그의 수동 확정 칸에서 사람이 정한다.
function collectTeamroom() {
  var cfg = getConfig_();
  if (!cfg.teamroomApiBase || !cfg.teamroomApiKey) {
    logCollectRun_('teamroom', 0, true, 'TEAMROOM_API_BASE/TEAMROOM_API_KEY 미설정', '');
    return;
  }

  var rooms = resolveTeamroomRooms_(cfg);
  if (!rooms.length) {
    logCollectRun_('teamroom', 0, true, '대상 방을 찾지 못함', '');
    return;
  }

  // 방마다 워터마크(마지막 메시지 id)가 다르므로 수집로그도 방 단위로 따로 남긴다.
  rooms.forEach(function (room) {
    var sourceTag = 'teamroom:' + room;
    var after = getLastWatermark_(sourceTag);
    var rows = [];
    var lastSeenId = after ? Number(after) : 0;
    var failed = false;
    var reason = '';
    try {
      // 한 번에 최대 200건(API 한도)이라, 매일 돌 때는 하루치가 200건을 넘길 일이 거의 없어
      // 문제가 안 됐지만 금요일 한 번만 도는 주간 트리거에서는 일주일치가 200건을 넘으면 뒤쪽
      // 메시지를 놓칠 수 있다 — 한 페이지가 꽉 차면(200건) 이어서 계속 가져온다. 서버가 after를
      // 지원 안 해서 매번 같은 페이지를 돌려주는 경우도 있어, 새 메시지가 더 없으면(lastSeenId가
      // 더 안 올라가면) 멈춘다(무한 루프 방지, 안전장치로 최대 25페이지=5000건까지만).
      var cursor = after;
      var page = 0;
      while (page < 25) {
        page++;
        var url = cfg.teamroomApiBase + '/api/rooms/' + encodeURIComponent(room) + '/messages'
          + (cursor ? '?after=' + encodeURIComponent(cursor) + '&limit=200' : '?limit=200');
        var res = UrlFetchApp.fetch(url, {
          headers: { Authorization: 'Bearer ' + cfg.teamroomApiKey },
          muteHttpExceptions: true
        });
        if (res.getResponseCode() !== 200) {
          failed = true;
          reason = 'HTTP' + res.getResponseCode();
          break;
        }
        var json = JSON.parse(res.getContentText());
        var messages = json.messages || json.data || [];
        var pageMaxId = lastSeenId;
        messages.forEach(function (msg) {
          if (msg.id && Number(msg.id) <= lastSeenId) return; // 서버가 after를 무시해도 중복 방지
          if (msg.id && Number(msg.id) > pageMaxId) pageMaxId = Number(msg.id);
          if (!isPepperResultCandidate_(msg)) return;
          rows.push(buildTeamroomRow_(msg, room));
        });
        if (!messages.length || pageMaxId <= lastSeenId) break; // 더 가져올 새 메시지 없음
        lastSeenId = pageMaxId;
        cursor = String(lastSeenId);
        if (messages.length < 200) break; // 마지막 페이지(꽉 안 찼으면 더 없는 것)
      }
    } catch (e) {
      failed = true;
      reason = e.message;
    }
    var upsertResult = upsertSourceRows_(rows);
    if (upsertResult.quarantined) reason += (reason ? ' ' : '') + '격리 ' + upsertResult.quarantined + '건';
    logCollectRun_(sourceTag, rows.length, failed, reason, lastSeenId ? String(lastSeenId) : after);
  });
}

function resolveTeamroomRooms_(cfg) {
  var props = PropertiesService.getScriptProperties();
  var pinned = props.getProperty('TEAMROOM_ROOM_SLUGS');
  if (pinned) {
    return pinned.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  }
  try {
    var res = UrlFetchApp.fetch(cfg.teamroomApiBase + '/api/rooms', {
      headers: { Authorization: 'Bearer ' + cfg.teamroomApiKey },
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) return ['general'];
    var json = JSON.parse(res.getContentText());
    var list = json.rooms || json.data || [];
    var matched = list
      .map(function (r) { return r.slug || r.room || r.name || ''; })
      .filter(function (slug) { return /pepper/i.test(slug); });
    return matched.length ? matched : ['general'];
  } catch (e) {
    return ['general'];
  }
}

// confirm/질문/공지 라벨은 제외하되, 라벨이 없거나 다른 값이어도 자동으로 '완료'로 보지는
// 않는다(아래 buildTeamroomRow_에서 status는 항상 '후보').
function isPepperResultCandidate_(msg) {
  var label = String(msg.label || msg.label_summary || '').toLowerCase();
  if (label.indexOf('confirm') !== -1 || label.indexOf('질문') !== -1 || label.indexOf('공지') !== -1) {
    return false;
  }
  return true;
}

function buildTeamroomRow_(msg, room) {
  var createdAt = msg.created_at ? new Date(msg.created_at) : new Date();
  return {
    sourceKey: 'teamroom:' + (msg.id != null ? msg.id : Utilities.getUuid()),
    source: 'teamroom',
    collectedAt: new Date(),
    rawDate: Utilities.formatDate(createdAt, 'Asia/Seoul', 'yyyy-MM-dd'),
    dateBasis: '실측',
    text: msg.content || '',
    categoryHint: '',
    project: room,
    status: '후보'
  };
}

// 예전 코드(이메일 마스킹 전/멘션 줄 버그)로 이미 들어간 원천_로그 행을 고치는 안전한 방법.
// 행을 지우지 않고, 워터마크만 0으로 되돌려서 다음 collectTeamroom() 실행이 그 방 메시지를
// 전부 다시 불러오게 한다 — 소스키(메시지 id)가 같으면 upsertSourceRows_가 그 행을 새 마스킹
// 규칙으로 덮어쓴다. 방 이름은 resolveTeamroomRooms_()와 같은 방식으로 정한다.
function resetTeamroomWatermarks() {
  var cfg = getConfig_();
  var rooms = resolveTeamroomRooms_(cfg);
  rooms.forEach(function (room) {
    logCollectRun_('teamroom:' + room, 0, false, '워터마크 수동 초기화', '0');
  });
}

// 수집로그 마지막 행에서 해당 소스의 워터마크를 찾는다.
// '0'으로 리셋한 워터마크가 시트에 저장되면서 숫자 0으로 바뀌어(문자열이 아니라) truthy
// 체크(`data[i][5]`)에 걸러져 과거의 다른(진짜) 워터마크로 건너뛰던 버그가 있었다 — 0도
// 유효한 값으로 보도록 빈 문자열/미기록일 때만 건너뛰게 고쳤다.
function getLastWatermark_(source) {
  var sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAMES.COLLECT_LOG);
  var data = sheet.getDataRange().getValues();
  for (var i = data.length - 1; i >= 1; i--) {
    if (data[i][1] === source && data[i][5] !== '' && data[i][5] != null) {
      return data[i][5];
    }
  }
  return '';
}
