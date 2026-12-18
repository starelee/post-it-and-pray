// 마스킹 게이트: 원문을 그대로 복사하지 않고 한 줄 요약만 쓰며,
// 요약에도 금액·계좌·개인정보로 보이는 패턴이 남아 있으면 그 행 자체를 격리한다.
var MASK_PATTERNS = [
  /\d{2,3}-\d{3,4}-\d{4}/,     // 전화번호
  /\d{6}-\d{7}/,                // 주민등록번호 형태
  /\d{3,6}-\d{2,6}-\d{2,8}/,   // 계좌번호 형태(일반적인 하이픈 구분)
  /(?:₩|원)\s?\d[\d,]*/,       // 금액(원)
  /\d[\d,]*\s?만\s?원/          // 금액(만원)
];

function summarizeOneLine_(text) {
  if (!text) return '';
  var oneLine = String(text).split('\n')[0].trim();
  return oneLine.length > 200 ? oneLine.slice(0, 200) + '…' : oneLine;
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
