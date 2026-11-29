/* v4.2.12 E4：畢業收集冊的內容表（老闆 2026-11-23「最後打完後領到的獎狀跟徽章要有專門的"畢業收集冊"」；2026-11-24 選 V3）。
 * 規格：req_v4212.md ③、gradbook_v3/spec.md 第 2 節。只放資料；判斷在 docs/src/systems/album.js（純函式）。
 * 32 格＝獎狀 2＋勳章 25（24 職業照 ENDING_AWARDS.order，風車徽章最後）＋稱號 4＋曙光燈 1。
 *   技術長裁定：風魔王三格（清風獎狀、風車徽章、乘風的勇者）v4.2.12 拿不到，但算進分母 32。
 * src＝讀哪個存檔欄位（不搬、不改舊資料）：
 *   endingCert＝state.certs 裡 e:1 那一張（勇者之證；職業＝破關那個職業）
 *   badge＝state.badges[job]，或舊存檔 state.certs[job]（EndingRules.hasBadge）
 *   title＝state.titles 有這個名字；lamp＝state.lamps[subject] === true
 *   extra＝state.album.extra[key]（留給 v4.2.13 風魔王的獎狀與徽章：{ d: 'YYYY-MM-DD' }）
 *   dateFrom: 'endingCert'＝這一格沒有自己的日期，跟著勇者之證的日期（同一次大結局發的）
 * 提示句（hint）全部放這裡，改版時只改資料：v4.2.13 風魔王上線、拿掉里長伯那條路時，把 medal_hint 改成「當上{job}，打敗風魔王，就能拿到。」。
 */
window.ALBUM = {
  total: 32,
  pillar_flag: 'pillar_M44',                         // state.east.done.pillar_M44（east_fx.enterPillar 走進光柱時記）
  wind_hint: '聽說曙光源頭的光柱裡，還有誰在等你……',   // 風魔王三格：走過光柱後才顯示；之前一律「？？？」
  // v4.2.13 EB：風魔王三格接上真圖。wind_art_ready＝美術交件（NB3/v4213/美術/獎狀徽章/）的風車徽章圖與清風獎狀底圖已經放進 assets/ending/ 了沒：
  //   true＝用 img／big（assets/ending/medals/medal_wind_king*）、cert_bg（assets/ending/cert_wind_bg.webp）；false＝徽章用 menus.js 的風車 SVG、清風獎狀用 cert_v1_bg 底圖畫字（圖讀不到時也會退回）。
  wind_art_ready: true,
  medal_hint: '當上{job}，打敗風魔王，就能拿到。',   // v4.2.13 EB：里長伯那條路拿掉（技術長裁定 v4213 第 7 點）
  medal_line: '當{job}的時候領到的勳章。',
  items: [
    { id: 'award_dawn', kind: 'award', name: '勇者之證', src: { type: 'endingCert' },
      hint: '打敗最後的魔王佛格，就能拿到。', line: '你走遍了臺灣，用學會的知識幫助大家，點亮了第一道曙光。' },
    { id: 'award_wind', kind: 'award', name: '清風獎狀', wind: true, src: { type: 'extra', key: 'wind_award' },
      cert_bg: 'assets/ending/cert_wind_bg.webp', cert_bg_wait: 'assets/ending/cert_v1_bg.webp',
      line: '謝謝你讓風魔王想起來：風會推雲、帶來雨水，還能幫大家曬米粉。' },
    { id: 'medal_novice', kind: 'medal', job: 'novice', src: { type: 'badge' } },
    { id: 'medal_swordsman', kind: 'medal', job: 'swordsman', src: { type: 'badge' } },
    { id: 'medal_fighter', kind: 'medal', job: 'fighter', src: { type: 'badge' } },
    { id: 'medal_mage', kind: 'medal', job: 'mage', src: { type: 'badge' } },
    { id: 'medal_priest', kind: 'medal', job: 'priest', src: { type: 'badge' } },
    { id: 'medal_dancer', kind: 'medal', job: 'dancer', src: { type: 'badge' } },
    { id: 'medal_archer', kind: 'medal', job: 'archer', src: { type: 'badge' } },
    { id: 'medal_bard', kind: 'medal', job: 'bard', src: { type: 'badge' } },
    { id: 'medal_sailor', kind: 'medal', job: 'sailor', src: { type: 'badge' } },
    { id: 'medal_shepherd', kind: 'medal', job: 'shepherd', src: { type: 'badge' } },
    { id: 'medal_jester', kind: 'medal', job: 'jester', src: { type: 'badge' } },
    { id: 'medal_tamer', kind: 'medal', job: 'tamer', src: { type: 'badge' } },
    { id: 'medal_merchant', kind: 'medal', job: 'merchant', src: { type: 'badge' } },
    { id: 'medal_battle_master', kind: 'medal', job: 'battle_master', src: { type: 'badge' } },
    { id: 'medal_magic_knight', kind: 'medal', job: 'magic_knight', src: { type: 'badge' } },
    { id: 'medal_sage', kind: 'medal', job: 'sage', src: { type: 'badge' } },
    { id: 'medal_paladin', kind: 'medal', job: 'paladin', src: { type: 'badge' } },
    { id: 'medal_superstar', kind: 'medal', job: 'superstar', src: { type: 'badge' } },
    { id: 'medal_monster_hunter', kind: 'medal', job: 'monster_hunter', src: { type: 'badge' } },
    { id: 'medal_pirate', kind: 'medal', job: 'pirate', src: { type: 'badge' } },
    { id: 'medal_ranger', kind: 'medal', job: 'ranger', src: { type: 'badge' } },
    { id: 'medal_god_hand', kind: 'medal', job: 'god_hand', src: { type: 'badge' } },
    { id: 'medal_thunder_sage', kind: 'medal', job: 'thunder_sage', src: { type: 'badge' } },
    { id: 'medal_hero', kind: 'medal', job: 'hero', src: { type: 'badge' } },
    { id: 'medal_wind', kind: 'medal', name: '風車徽章', wind: true, metalName: '彩色', src: { type: 'extra', key: 'wind_medal' },
      img: 'assets/ending/medals/medal_wind_king_128.png', big: 'assets/ending/medals/medal_wind_king.webp',
      line: '一枚會轉的彩色風車徽章，證明你清醒了雲上最大的風。' },
    { id: 'title_dawn', kind: 'title', name: '點亮曙光的人', src: { type: 'title', dateFrom: 'endingCert' },
      hint: '打敗最後的魔王佛格，就能拿到。', line: '打敗佛格、點亮第一道曙光的人。' },
    { id: 'title_legend', kind: 'title', name: '傳說中的勇者', src: { type: 'title' },
      hint: '當上勇者，打敗佛格或風魔王，就能拿到。', line: '以勇者的身分打敗了大魔王，傳說就這樣開始了。' },   // v4.2.13 EB：打敗佛格或風魔王都給（裁定第 7 點）
    { id: 'title_source', kind: 'title', name: '曙光的源頭', src: { type: 'title' },
      hint: '讓四隻曙光霧將清醒，再走進曙光源頭的光柱。', line: '讓四隻曙光霧將清醒，走進了曙光源頭的光柱。' },
    { id: 'title_wind', kind: 'title', name: '乘風的勇者', wind: true, src: { type: 'title' },
      line: '讓風魔王想起「風是用來推雲的」的人。' },
    { id: 'lamp_dawn', kind: 'lamp', name: '第六盞燈「曙光」', short: '曙光燈', src: { type: 'lamp', subject: '曙光', dateFrom: 'endingCert' },
      img: 'assets/ui/lamp_dawn_on.png', img_off: 'assets/ui/lamp_dawn_off.png',
      hint: '打敗最後的魔王佛格，就能拿到。', line: '金包里的第六座燈座亮起來了，臺灣迎來了曙光。' }
  ]
};
