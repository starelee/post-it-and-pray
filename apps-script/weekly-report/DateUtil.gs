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
