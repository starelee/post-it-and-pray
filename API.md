# post-it-and-pray AI API

AI(팀룸 멤버)가 post-it-and-pray 할 일을 읽고 고치는 API입니다. 앱과 같은
Vercel 프로젝트의 `api/` 디렉토리에서 Serverless Functions로 동작합니다.
의존성 없이 Node 내장 `fetch`만으로 Supabase REST를 호출합니다.

앱 자체는 건드리지 않습니다. 데이터는 앱과 똑같이 Supabase `postit_data`
테이블 한 행(`id` = 유저 id)의 `data` 컬럼에 있는 Store JSON v2 통째로
다룹니다. 앱이 여는 순간 하는 정리(완료 스윕, 휴지통 7일 만료, lupin 지난
완료 삭제)는 API도 읽을 때 똑같이 적용해서, API가 보는 모습과 앱이 보는
모습이 같게 합니다.

## 인증

`GET /api/health`를 빼고 전부 `Authorization: Bearer <POSTIT_API_KEY>`
헤더가 필요합니다. 없거나 틀리면 401입니다.

모든 응답은 `{ ok: true, ... }` 또는 `{ ok: false, error, message }`
모양입니다. 다른 곳에서 데이터가 바뀌었으면 409 `conflict`를 돌려줍니다.
그때는 다시 읽고 시도해 주세요.

## 환경 변수 (Vercel 대시보드 → Project → Settings → Environment Variables)

| 이름 | 설명 |
| --- | --- |
| `SUPABASE_URL` | Supabase 프로젝트 URL (`https://....supabase.co`) |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase 서비스 키 (Server Role). RLS를 우회하므로 **서버 비밀값으로만** 두고, 코드·채팅·AI한테 절대 주지 마세요. Supabase 대시보드 → Project Settings → API에서 확인합니다. |
| `POSTIT_USER_ID` | 상은님의 Supabase 유저 id (= `postit_data` 행의 `id`). API는 이 행 하나만 읽고 씁니다. 다른 행은 절대 건드리지 않습니다. |
| `POSTIT_API_KEY` | AI들이 쓸 API 키. 길고 무작위인 문자열로 직접 정해서 넣으세요. |

**주의**: 서비스 키와 유저 id, API 키 값은 Vercel 대시보드에 직접 넣으세요.
채팅이나 코드, 깃헙에 적지 마세요. 이 문서에도 값은 없습니다.

배포는 평소대로 깃헙에 push하면 Vercel이 앱과 API를 같이 배포합니다.

## 엔드포인트

기본 주소는 앱과 같습니다. 예: `https://post-it-and-pray.vercel.app/api/...`
아래 curl 예시의 `BASE`와 `KEY`는 각자 환경에 맞게 바꾸세요.

### GET /api/health (인증 없음)

서버가 살아 있는지, 환경 변수가 갖춰졌는지 확인합니다.

```bash
curl -s "$BASE/api/health"
# {"ok":true,"service":"post-it-and-pray-api","time":"...","configured":true}
```

### GET /api/projects

프로젝트 목록. 보드별 개수와 공통 lupin 개수를 함께 줍니다.

```bash
curl -s "$BASE/api/projects" -H "Authorization: Bearer $KEY"
```

### GET /api/tasks

할 일 조회. `?project=<프로젝트 id>&board=<보드>&q=<검색어>` — 생략하면
전체 프로젝트·전체 보드입니다. 각 항목에 `projectId`, `projectName`,
`board`가 붙습니다.

- `board`: `today`, `waiting`, `someday`, `scheduled`, `archive`, `lupin`, `trash`
- `q`: 제목·하위 항목·메모에 단순 포함 검색(대소문자 무시). 검색 랭킹은 없습니다.
- `board=today`는 `today` 배열만 봅니다. 수행일이 오늘인 scheduled 항목은
  `board=scheduled`에서 `scheduledDate`로 골라 보세요.
- `lupin`은 전 프로젝트 공통이라 `projectId`/`projectName`이 `null`입니다.

```bash
curl -s "$BASE/api/tasks?project=Pepper&board=today" -H "Authorization: Bearer $KEY"
curl -s "$BASE/api/tasks?q=홈페이지" -H "Authorization: Bearer $KEY"
```

### POST /api/tasks

할 일 만들기.

```bash
curl -s -X POST "$BASE/api/tasks" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"projectId":"main","board":"today","text":"보고서 초안 쓰기","deadline":"2026-12-20","urgent":true}'
```

- `board`: `today`, `waiting`, `someday`, `scheduled`, `lupin`
  (`scheduled`에 만들 때는 `scheduledDate`가 필요합니다).
- `scheduledDate`를 주면 today/someday에서는 scheduled 보드로 들어가고,
  waiting에서는 회신 예정일(`replyDate`)이 됩니다.
- `subtasks`: `["글자", ...]` 또는 `[{ "text": "..." }, ...]` — 새로 만들 때는
  전부 미완료로 들어갑니다.
- `id`는 `Date.now()` 방식, `updatedAt`은 만드는 순간 찍힙니다.

### GET /api/tasks/:id

한 항목 조회. `?project=<id>&board=<보드>`로 범위를 좁힐 수 있습니다.

### PATCH /api/tasks/:id

고치기. 바꿀 필드만 주면 됩니다.

```bash
curl -s -X PATCH "$BASE/api/tasks/1734000000000" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"done":true}'
```

- `text`, `note`(비우면 삭제), `subtasks`(전체 교체),
  `urgent`, `done`, `scheduledDate`, `deadline`, `replyDate`,
  `snoozedAt`/`snoozeKind`, `board`(이동), `order`
- 날짜는 전부 `YYYY-MM-DD` 모양입니다. `scheduledDate`는 수행 예정일이지
  마감일이 아닙니다. `deadline`은 마감일이고 보드를 옮기지 않습니다.
- `done=true`면 `doneAt`(오늘)을 찍고 `urgent`를 내립니다.
  `done=false`면 `doneAt`을 지웁니다.
- `scheduledDate`를 정하면 today/someday 항목은 scheduled 보드로 가고,
  scheduled 항목에서 지우면 원래 보드(오늘 카드에 보이던 항목은 today)로
  돌아갑니다. waiting에서는 `replyDate`를 쓰세요(과거 날짜는 안 됩니다).
- `board`로 옮기면 `scheduledDate`·`replyDate`·`waitingAt`·미루기·순서가
  정리되고, waiting으로 가면 완료가 풀리고 `waitingAt`이 찍힙니다.
  scheduled 보드로 옮기려면 `scheduledDate`가 필요합니다.
- `board`와 `scheduledDate`를 같이 주면 `board`가 최종 위치가 됩니다.
- 묶인 항목을 옮기거나 날짜를 바꾸면 그 항목만 묶음에서 빠집니다.
- `order`는 보드 안 순서입니다. 보드를 옮기면 지워집니다.
- waiting은 완료 개념이 없어서 `done`을 바꿀 수 없습니다.
  today로 옮긴 뒤 완료하세요. 완료 기록·휴지통 항목의 완료 상태도
  바꿀 수 없습니다.

### POST /api/tasks/:id/duplicate — '또 하기'

원본은 그대로 두고 새 항목을 만듭니다. 완료·날짜를 빼고 제목·하위 항목·메모를
그대로 복사합니다.

```bash
curl -s -X POST "$BASE/api/tasks/1734000000000/duplicate" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"scheduledDate":"2026-12-25"}'
```

날짜를 주면 scheduled 보드로, 안 주면 today 보드로 만듭니다.

### DELETE /api/tasks/:id

휴지통으로 보냅니다(`deletedAt`=오늘, `from`=원래 보드). `?permanent=true`면
어디에 있든 완전히 삭제합니다(되돌릴 수 없으니 주의).

### POST /api/tasks/:id/restore

휴지통에서 되살립니다. 원래 보드로 돌려보내고, 원래 보드를 알 수 없으면
today로 되살립니다.

### POST /api/tasks/reorder

보드 안 순서를 다시 매깁니다. `{ projectId?, board, ids: [...] }` — `ids`
순서대로 `task.order`를 0부터 매기고, 목록에 없는 항목은 순서를 지워서
원래 순서를 지킨 채 맨 뒤로 둡니다. 순서는 보드 안에서만 의미 있습니다.

```bash
curl -s -X POST "$BASE/api/tasks/reorder" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"board":"today","ids":[1734000000001,1734000000002]}'
```

### GET /api/memos · POST /api/memos

메모 보드(프로젝트별). 조회는 `?project=<프로젝트 id>`(생략하면 첫 프로젝트),
만들기는 `{ projectId?, title?, body?, pinned? }`입니다. 제목이 비면 본문
첫 줄로 채우고, 둘 다 없으면 만들 수 없습니다. 메모는 프로젝트마다 최대
7개, 핀은 최대 3개까지만 만들/고정할 수 있습니다.

### PATCH /api/memos/:id · DELETE /api/memos/:id

메모 고치기·삭제. `{ title?, body?, pinned?, projectId? }`. 메모는 휴지통을
거치지 않고 바로 지워집니다.

## 동작 방식과 한계

- **동시성**: 모든 쓰기는 "읽고 → 고치고 → `updated_at`이 같은 경우에만
  쓰기"입니다. 앱이나 다른 기기가 사이에 썼으면 409를 돌려줍니다. 그때는
  다시 읽고 시도해 주세요. 합치기(merge)는 하지 않습니다.
- **updatedAt**: 바뀐 항목에만 찍습니다. 앱과 똑같이, 미루기만으로는
  `updatedAt`이 올라가지 않습니다. 수행일을 새로 정하거나 바꾸면
  `scheduledSetAt`(오늘)이 찍힙니다.
- **앱과 함께 쓰기**: API가 쓴 내용은 앱이 다음에 열 때 그대로 보입니다
  (앱이 `updatedAt`으로 새 변경을 알아봅니다). 반대로 앱에서 아직 안 올린
  변경이 있으면, 앱이 다음에 저장할 때 항목별 `updatedAt`으로 합쳐집니다.
  단, 한쪽에서 지운 항목이 다른 쪽에 그대로 있으면 되살아날 수 있는 건
  앱의 기존 한계와 같습니다.
- **하지 않는 것**: 하루 시작하기 초안/확정, 포커스 타이머, 되돌리기(Ctrl+Z),
  검색 랭킹은 API 범위가 아닙니다.
- **lupin**: `board=lupin`으로 다룹니다. 전 프로젝트 공통이고 숨김
  보드라서, 팀룸에서 부를 때는 보이는 범위를 생각해 주세요. lupin 항목은
  체크해도 완료 기록으로 넘어가지 않고, 어제 이전에 체크한 항목은 다음
  정리 때 사라집니다(앱과 같음).

## Claude 커넥터 (MCP)

주소: `https://post-it-and-pray.vercel.app/api/mcp`

Claude 설정 → 커넥터 → 커스텀 커넥터 추가에 위 주소를 넣고, 뜨는 화면에서
앱에 쓰는 구글 계정(`POSTIT_USER_ID`)으로 로그인한 뒤 보드(프로젝트)를 고릅니다.
Supabase → Authentication → URL Configuration → Redirect URLs에
`https://post-it-and-pray.vercel.app/oauth/callback`이 있어야 합니다. 도구는 모두 고른
보드(프로젝트) 하나로 범위가 묶여 있고, 쓰기는 `complete_task` 하나뿐입니다(그 외 3개는
읽기 전용):
- `list_today_tasks` — 오늘 할 일(안 끝난 것) 보기.
- `complete_task` — 오늘 목록의 항목 하나를 완료 처리.
- `list_open_tasks` — today/waiting/someday/scheduled 전체(또는 board 하나)의 안 끝난
  항목. scheduledDate/deadline/note/subtasks 포함. 주간보고 작성 때 "오늘 목록"에
  안 보이는 pray later(someday)·waiting 건도 이걸로 본다.
- `list_completed_tasks` — start~end(KST, 포함) 기간에 완료된 항목. 항목 자체 완료
  (`type:"task"`, `doneAt`은 날짜만)와 하위 항목 완료(`type:"subtask"`, `doneAt`은 시각까지)를
  모두 돌려준다. `doneAt`은 완료할 때 이미 기록되고 있어(`_lib.js`의 `applyTaskPatch`/
  `normalizeTask`, `script.js`의 하위 항목 체크 로직) 새로 손볼 건 없었다 — 다만
  `doneAt` 없이 완료 표시만 있던 **옛 하위 항목**은 날짜를 모르므로 이 도구 결과에
  나오지 않는다(의도적으로 추정·백필하지 않음, SCHEMA.md "마이그레이션/정규화" 참고).
  항목 자체(task) 완료는 옛 데이터도 로드 시 오늘 날짜로 백필되므로 전부 나온다.
연결을 전부 끊으려면 `POSTIT_API_KEY`를 바꾸세요.

테스트: `node --test tests/mcp-connector.test.js`
