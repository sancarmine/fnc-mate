'use strict';
/* 만든 곳 · 기술문의
   여기만 고치고 `node build.mjs`를 돌리면 사용법 창, 엑셀 "설정" 시트, 읽어주세요.txt에 함께 반영돼요. */
const CREDIT = {
  name: '롱암몽키 (Long Arm Monkey)',
  // 기술문의 인스타그램 아이디(@ 있어도 없어도 됨). 비우면 표시 안 함
  instagram: '10n9_arm_monkey',
  // 다른 연락처가 생기면 여기에. 예: 'help@example.com', 'https://…', '010-0000-0000'. 비우면 표시 안 함
  contact: '',
};

/* 기술문의 목록 [{ text, url }] — 앱·엑셀·읽어주세요.txt가 같이 씀 */
CREDIT.contacts = () => {
  const out = [];
  const ig = String(CREDIT.instagram || '').trim().replace(/^@/, '');
  if (ig) out.push({ text: `인스타그램 @${ig}`, url: `https://www.instagram.com/${ig}/` });
  const c = String(CREDIT.contact || '').trim();
  if (c) {
    const url = /^https?:\/\//i.test(c) ? c : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c) ? `mailto:${c}` : null;
    out.push({ text: c, url });
  }
  return out;
};
