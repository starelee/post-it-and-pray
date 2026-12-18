// 날짜 계산 공용 헬퍼. 전부 Asia/Seoul 기준으로 쓰는 걸 전제로 한다.
var WEEKDAY_KR_ = ['일', '월', '화', '수', '목', '금', '토'];

function mondayOfWeek_(d) {
  var date = new Date(d);
  date.setHours(0, 0, 0, 0);
  var day = date.getDay(); // 0 = 일요일
  var diff = (day === 0 ? -6 : 1 - day);
  date.setDate(date.getDate() + diff);
  return date;
}

function fmtMD_(date) {
  return (date.getMonth() + 1) + '/' + date.getDate();
}

// 'YYYY-MM-DD' -> 'M/D(요일)'
function fmtDateLabel_(dateStr) {
  var d = new Date(dateStr + 'T00:00:00+09:00');
  return fmtMD_(d) + '(' + WEEKDAY_KR_[d.getDay()] + ')';
}

function inDateRange_(dateStr, start, end) {
  if (!dateStr) return false;
  var d = new Date(dateStr + 'T00:00:00+09:00');
  return d >= start && d <= end;
}

// 시트 셀에서 읽은 날짜값을 'YYYY-MM-DD' 문자열로 통일한다. 'YYYY-MM-DD' 형태로 써 넣은
// 문자열이라도 구글 시트가 자동으로 Date 값으로 바꿔 저장/반환하는 경우가 있어서, 문자열이든
// Date 객체든 같은 형태로 맞춰야 inDateRange_ 등 날짜 비교가 깨지지 않는다.
function normalizeDateStr_(value) {
  if (!value) return '';
  if (typeof value === 'string') {
    return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : value;
  }
  return Utilities.formatDate(new Date(value), 'Asia/Seoul', 'yyyy-MM-dd');
}
