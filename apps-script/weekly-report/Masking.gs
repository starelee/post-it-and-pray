// 마스킹 게이트: 원문을 그대로 복사하지 않고 한 줄 요약만 쓰며,
// 요약에도 금액·계좌·개인정보로 보이는 패턴이 남아 있으면 그 행 자체를 격리한다.
var MASK_PATTERNS = [
  /\d{2,3}-\d{3,4}-\d{4}/,     // 전화번호
  /\d{6}-\d{7}/,                // 주민등록번호 형태
  /\d{3,6}-\d{2,6}-\d{2,8}/,   // 계좌번호 형태(일반적인 하이픈 구분)
  /(?:₩|원)\s?\d[\d,]*/,       // 금액(원)
  /\d[\d,]*\s?만\s?원/,         // 금액(만원)
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ // 이메일 주소
];

// 멘션(@이름)만 있고 내용이 없는 첫 줄은 건너뛰고, 실제 내용이 있는 첫 줄을 요약으로 쓴다.
function summarizeOneLine_(text) {
  if (!text) return '';
  var lines = String(text).split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
  var picked = lines[0] || '';
  for (var i = 0; i < lines.length; i++) {
    var withoutMentions = lines[i].replace(/@\S+/g, '').trim();
    if (withoutMentions) {
      picked = lines[i];
      break;
    }
  }
  return picked.length > 200 ? picked.slice(0, 200) + '…' : picked;
}

// 반환: { text, masked(boolean), quarantined(boolean), status }
function applyMaskingGate_(rawText) {
  var summary = summarizeOneLine_(rawText);
  for (var i = 0; i < MASK_PATTERNS.length; i++) {
    if (MASK_PATTERNS[i].test(summary)) {
      return { text: '[격리: 금액/계좌/개인정보로 보이는 패턴 감지]', masked: true, quarantined: true, status: '격리' };
    }
  }
  return { text: summary, masked: false, quarantined: false, status: null };
}
