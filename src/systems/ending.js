/*
 * v4.2 第 4b 批：大結局的規則（純函式；node 可以 require）。畫面流程在 docs/src/fx/ending_flow.js。
 * 依據：v42_定案規劃.md 第三節 4b、第五節 N-END-1～11；大結局腳本 2.1（F0–F11 唯一版本）、2.2、5.3–5.7；裁定 K14；
 *   dialogs_v42_fill.js 的 ENDING_AWARDS、CERT_BOOK_RULE_4B（docs/data/ending_awards.js）。
 * 存檔欄位（4a 的 EastMigrate 已補預設）：
 *   flags.ending_done（F11 才設）、flags.ending_mv_seen（MV 播完才設）、lamps['曙光']（F8 第六盞燈亮）、
 *   certs[職業] = { d: 'YYYY-MM-DD', e: 1 }（e:1＝大結局那一張，給「重看結局」用）；titles 加「點亮曙光的人」（勇者另加「傳說中的勇者」）。
 *   金屬不存進存檔：一律由 ENDING_AWARDS.jobs[職業].metal 推出來（大結局腳本 5.3）。
 */
(function () {
  'use strict';
  var isNode = typeof module !== 'undefined' && typeof require === 'function';
  var QuestLog = isNode ? require('./questlog.js') : window.JQ.QuestLog;

  var DAWN = '曙光';                       // 第六盞燈的科目（lamps['曙光']；定案 #16）
  var TITLE_END = '點亮曙光的人';
  var END_Q1 = 'Q_END_1', END_Q2 = 'Q_END_2';
  /** F0–F11（大結局腳本 2.1）；勇者時 F7 換成 F7H（5.7 節：大結局版沒有 H0） */
  var STEPS = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11'];

  // v4.2.5：高級職業已經進 jobs.js，證書名牌的職業名一律從 jobs.js 讀（呼叫的人傳 G.data.jobs；沒傳就看瀏覽器載入的 window.JOBS）。
  //   原本的暫代職業名表（god_hand 神之手、thunder_sage 天地雷鳴士、hero 勇者）拿掉，名字和 jobs.js 一樣，行為不變
  function jobName(job, jobs) {
    var all = jobs || (typeof window !== 'undefined' && window.JOBS) || {};
    return (all[job] && all[job].name) || job;
  }
  function obj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  /** 證書資料：呼叫的人傳的 A ＞ Ending.awards（node 測試用）＞ window.ENDING_AWARDS（docs/data/ending_awards.js） */
  function awardsOf(A) { return A || Ending.awards || (typeof window !== 'undefined' && window.ENDING_AWARDS) || { jobs: {}, order: [], metal_name: {}, tier_name: {} }; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  /** 領證日期（裝置時間）：'YYYY-MM-DD' */
  function dateKey(now) { var d = new Date(now); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  /** 證書上的日期文字：「2026 年 11 月 9 日」；從存檔碼還原的證書沒有日期 → 空字串（5.3 節） */
  function dateText(d) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || '')); return m ? m[1] + ' 年 ' + Number(m[2]) + ' 月 ' + Number(m[3]) + ' 日' : ''; }

  /**
   * 職業的證書與勳章資料（金屬只有這一個入口，5.3 節）。jobs＝G.data.jobs（拿職業名）。
   * 找不到資料的職業 → 銅、圖騰用木劍，console 警告，不擋頒獎（5.3 節例外）。
   */
  function jobInfo(job, jobs, A) {
    A = awardsOf(A);
    var j = (A.jobs || {})[job];
    if (!j) { if (typeof console !== 'undefined') console.warn('[證書] ENDING_AWARDS 沒有職業 ' + job + '，先用銅'); j = { tier: 'basic', metal: 'copper', praise: '', medal: ['item_wood_sword'] }; }
    var name = jobName(job, jobs);
    var tierName = (A.tier_name || {})[j.tier] || '';
    var metalName = (A.metal_name || {})[j.metal] || j.metal;
    var fill = function (tpl, size) { return String(tpl || '').replace('{id}', job).replace('{metal}', j.metal).replace('{size}', size || ''); };
    return {
      id: job, name: name, tier: j.tier, tierName: tierName,
      nameplate: tierName ? tierName + '　' + name : name,          // 見習只寫「見習冒險者」（5.3 節）
      metal: j.metal, metalName: metalName, praise: j.praise || '', special: !!j.special,
      color: j.color || null,   // v4.2 第 4c 批：證書職業名牌的職業代表色（美術盤點 15-2；RGB 在 medals_B_proc.JOBS）

      title: j.title || null, titleId: j.title_id || null, body: j.body || A.body || [],
      certBg: j.cert_bg || A.cert_bg, medalName: j.medal_name || A.medal_name || '冒險者勳章',
      medalImg: j.medal_img || fill(A.medal_img), icon64: fill(A.medal_icon, 64), icon128: fill(A.medal_icon, 128),
      medalLine: (j.special && j.title ? j.title : name) + '・' + metalName,   // 勳章卡小字：「劍士・銅」／「傳說中的勇者・黃金」
      witnesses: j.witnesses || []
    };
  }

  /** 證書冊要顯示的職業（CERT_BOOK_RULE_4B：JOBS 裡沒有的職業先隱藏；順序＝ENDING_AWARDS.order） */
  function shownJobs(jobs, A) {
    A = awardsOf(A);
    var hide = (A.book_rule && A.book_rule.hide_if_no_job) || [];
    return (A.order || []).filter(function (id) { return hide.indexOf(id) < 0 || !!(jobs && jobs[id]); });
  }
  function hasCert(state, job) { return !!(state && obj(state.certs) && obj(state.certs[job])); }
  /** 證書冊：{ slots:[{ …jobInfo, got, date }], shown, got }；「已領 N／M」的 M＝顯示的格數 */
  function certBook(state, jobs, A) {
    var ids = shownJobs(jobs, A), slots = ids.map(function (id) {
      var info = jobInfo(id, jobs, A), c = hasCert(state, id) ? state.certs[id] : null;
      info.got = !!c; info.date = c ? c.d || '' : ''; info.ending = !!(c && c.e === 1);
      return info;
    });
    return { slots: slots, shown: slots.length, got: slots.filter(function (s) { return s.got; }).length };
  }

  /** 發證書：同職業只發一次（N-END-10）。ending＝大結局那一張（e:1）。回傳 true＝這次發了 */
  function awardCert(state, job, now, ending) {
    if (!obj(state.certs)) state.certs = {};
    if (hasCert(state, job)) return false;
    var c = { d: dateKey(now) };
    if (ending) c.e = 1;
    state.certs[job] = c;
    return true;
  }
  /** 大結局那一張證書的職業（重看結局用）；沒有就 null */
  function endingCertJob(state) {
    var c = (state && obj(state.certs)) ? state.certs : {};
    var k = Object.keys(c).filter(function (id) { return obj(c[id]) && c[id].e === 1; })[0];
    return k || null;
  }

  // ───────── v4.2.12 E1：轉職證書、徽章（老闆 2026-11-23：「只要有轉職都有證書」「甚麼職業打敗，就拿甚麼徽章」）─────────
  // 存檔欄位（三種東西分開存）：
  //   jobCerts[職業] = { d: 'YYYY-MM-DD' }＝轉職證書（轉職成功當下發；見習建角就有）；{ r: 1 }＝舊存檔補發（沒有日期，畫面寫「補發」）
  //   badges[職業]   = { d: 'YYYY-MM-DD' }＝徽章（冒險者勳章；金屬照樣由 ENDING_AWARDS 推，不存）；{ d?, r: 1 }＝從舊存檔 certs 換算來的
  //   certs[職業]    ＝原本的「勇者之證＋勳章」一組；v4.2.12 起只在大結局發（e:1＝勇者之證，之後歸畢業收集冊）；舊存檔的內容一律不刪、不改
  /** 有沒有這個職業的轉職證書 */
  function hasJobCert(state, job) { return !!(state && obj(state.jobCerts) && obj(state.jobCerts[job])); }
  /** 發轉職證書：同職業只發一次；回傳 true＝這次發了 */
  function awardJobCert(state, job, now) {
    if (!state || !job) return false;
    if (!obj(state.jobCerts)) state.jobCerts = {};
    if (hasJobCert(state, job)) return false;
    state.jobCerts[job] = { d: dateKey(now) };
    return true;
  }
  /** 有沒有這個職業的徽章：badges，或舊存檔 certs 那一組裡的勳章（還沒換算過的存檔、舊測試直接寫 certs 也算） */
  function hasBadge(state, job) { return !!(state && ((obj(state.badges) && obj(state.badges[job])) || hasCert(state, job))); }
  /** 發徽章：同職業只發一次；回傳 true＝這次發了 */
  function awardBadge(state, job, now) {
    if (!state || !job) return false;
    if (!obj(state.badges)) state.badges = {};
    if (obj(state.badges[job])) return false;
    var had = hasCert(state, job);   // 舊 certs 已經有勳章：換算成 badges，不算「這次新發」
    state.badges[job] = had ? backfillBadge(state.certs[job]) : { d: dateKey(now) };
    return !had;
  }
  function backfillBadge(c) { var b = { r: 1 }; if (c && /^\d{4}-\d{2}-\d{2}$/.test(String(c.d || ''))) b.d = c.d; return b; }
  /**
   * 打敗「最後的頭目」時發徽章的共用規則（老闆：「甚麼職業打敗，就拿甚麼徽章」；技術長裁定 v4212 第 2 節）：
   *   用哪個職業打敗，就拿那個職業的徽章（已經有就不重發）。回傳 { job, got }（got＝這次新拿到）。
   *   v4.2.12：佛格（大結局 F7／勇者 H2）呼叫。v4.2.13：風魔王打贏時也呼叫這一支（可重打，每換一個職業打贏就多一枚）；
   *   屆時「破關後找里長伯領」那條路（chiefBranch 'cert'）拿掉，已經領到的徽章不會消失。
   */
  function awardFinalBossBadge(state, now) {
    var job = (state && state.player && state.player.job) || 'novice';
    return { job: job, got: awardBadge(state, job, now) };
  }
  /** 證書冊（轉職證書）：{ slots:[{ …jobInfo, got, date, reissued, badge }], shown, got }；格子順序與顯示規則同 certBook */
  function jobCertBook(state, jobs, A) {
    var ids = shownJobs(jobs, A), slots = ids.map(function (id) {
      var info = jobInfo(id, jobs, A), c = hasJobCert(state, id) ? state.jobCerts[id] : null;
      info.got = !!c; info.date = c ? c.d || '' : ''; info.reissued = !!(c && !c.d);
      info.badge = hasBadge(state, id);
      return info;
    });
    return { slots: slots, shown: slots.length, got: slots.filter(function (s) { return s.got; }).length };
  }
  /** 徽章冊（數徽章；里長伯判斷「還沒領完」用） */
  function badgeBook(state, jobs, A) {
    var ids = shownJobs(jobs, A);
    return { shown: ids.length, got: ids.filter(function (id) { return hasBadge(state, id); }).length };
  }
  /** 轉職證書上的字（不是破關用語）：大標、副標、勉勵（沿用 ENDING_AWARDS 每職業那一句 praise）、署名 */
  /**
   * v4.2.13 EB 清風獎狀（打敗風魔王第一次；畢業收集冊 album.extra.wind_award）上的字：drawCert 的轉職證書版型（jobCert）換字。
   *   內文照劇情組企劃 5.3「謝謝你讓風魔王想起來：風會推雲、帶來雨水，還能幫大家曬米粉。」；名牌寫稱號「乘風的勇者」。
   */
  var WIND_CERT_TEXT = { title: '清 風 獎 狀', sub: '— 雲上的風，想起來了 —', signer: '雲上　風魔王殿', seal: ['風魔', '王殿'], nameplate: '乘風的勇者', color: '#2f9e86',
    body: ['謝謝你讓風魔王想起來：', '風會推雲、帶來雨水，還能幫大家曬米粉。'] };
  var JOB_CERT_TEXT = { title: '轉 職 證 書', sub: '— 新的旅程開始了 —', signer: '金包里　慈護宮', seal: ['慈護', '宮印'], reissued: '補發',
    body: function (name) { return ['恭喜你成為「' + name + '」！', '繼續加油，一步一步變得更厲害！']; } };
  /**
   * 舊存檔補發（讀檔時，Save.migrate → EastMigrate.repair 呼叫；只新增、不刪任何已經拿到的東西）：
   *   1) jobCerts：player.jobs 裡當過的職業（含見習、含目前職業）都補一張 { r: 1 }（沒有日期＝補發）
   *   2) badges：舊 certs 裡每個職業的勳章換算成 badges[職業]（日期照 certs，標 r:1）；certs 本身不動（勇者之證 e:1 保留）
   *   valid＝職業表（jobs.js），不認識的鍵清掉（同 certs 的做法）
   */
  var jobTable0 = null;
  // 職業表：瀏覽器 window.JOBS；node 讀 docs/data/jobs.js（同 eastmigrate.js 的做法）。
  //   安全說明：new Function 只載入專案自己的固定路徑檔案 docs/data/jobs.js（只在 node 測試／工具裡跑），不接任何外部輸入或存檔內容。
  function jobTable() {
    if (!isNode) return (typeof window !== 'undefined' && window.JOBS) || null;
    if (!jobTable0) { var w = {}; new Function('window', require('fs').readFileSync(require('path').join(__dirname, '../../data/jobs.js'), 'utf8'))(w); jobTable0 = w.JOBS || {}; }
    return jobTable0;
  }
  function backfill(s, valid) {
    if (!s) return s;
    if (valid === undefined) valid = jobTable();
    var ok = function (k) { return !valid || Object.prototype.hasOwnProperty.call(valid, k); };
    if (!obj(s.jobCerts)) s.jobCerts = {};
    Object.keys(s.jobCerts).forEach(function (k) { if (!ok(k) || !obj(s.jobCerts[k])) delete s.jobCerts[k]; });
    var p = obj(s.player) ? s.player : {}, ids = ['novice'].concat(Object.keys(obj(p.jobs) ? p.jobs : {}));
    if (typeof p.job === 'string' && p.job) ids.push(p.job);
    ids.forEach(function (id) { if (ok(id) && !obj(s.jobCerts[id])) s.jobCerts[id] = { r: 1 }; });
    if (!obj(s.badges)) s.badges = {};
    Object.keys(s.badges).forEach(function (k) { if (!ok(k) || !obj(s.badges[k])) delete s.badges[k]; });
    var c = obj(s.certs) ? s.certs : {};
    Object.keys(c).forEach(function (id) { if (ok(id) && obj(c[id]) && !obj(s.badges[id])) s.badges[id] = backfillBadge(c[id]); });
    return s;
  }

  /** 中途關掉網頁：打贏佛格（Q_END_1 完成）但還沒 F11 → 下次開遊戲從 F1 接（大結局腳本 2.2；N-END-4） */
  function needsResume(state, quests) {
    if (!state || !quests || !quests[END_Q1]) return false;
    var r = state.quests && state.quests[END_Q1];
    return !!(r && r.status === 'done') && !(obj(state.flags) && state.flags.ending_done === true);
  }
  /** F0 結束（打贏佛格）：章末記成第九章、接下 Q_END_2（存檔由呼叫的人在這之後寫一次） */
  function afterFinalBoss(state, quests) {
    if (quests[END_Q1] && quests[END_Q1].chapter_end && !(state.chapter >= quests[END_Q1].chapter_end)) state.chapter = quests[END_Q1].chapter_end;
    if (quests[END_Q2] && QuestLog.status(state, quests, END_Q2) === 'available') QuestLog.accept(state, quests, END_Q2);
  }
  function addTitle(state, t) { if (!Array.isArray(state.titles)) state.titles = []; if (state.titles.indexOf(t) < 0) state.titles.push(t); }
  /** F8：第六盞燈亮 */
  function lightDawn(state) { if (!obj(state.lamps)) state.lamps = {}; state.lamps[DAWN] = true; }
  /**
   * F11：結局完成（N-END-1）。flags.ending_done、lamps['曙光']、稱號「點亮曙光的人」、Q_END_2 完成（經濟 0／0）。
   * 證書在 F7 發（awardCert），MV 看完的旗標在 F5 播完時設；這裡不動那兩個。
   */
  function finish(state, quests, data) {
    if (!obj(state.flags)) state.flags = {};
    lightDawn(state);
    addTitle(state, TITLE_END);
    if (quests[END_Q2]) {
      if (QuestLog.status(state, quests, END_Q2) === 'available') QuestLog.accept(state, quests, END_Q2);
      if (QuestLog.status(state, quests, END_Q2) === 'active') { QuestLog.recordHelp(state, quests, END_Q2); QuestLog.complete(state, quests, END_Q2, data); }
    }
    state.flags.ending_done = true;
    return true;
  }
  /** 勇者特別版的稱號（5.7 節；G5 老闆選 A） */
  function heroTitle(state, A) { var j = (awardsOf(A).jobs || {}).hero; if (j && j.title) addTitle(state, j.title); }

  /** 結局流程（第一次）：F1–F11，目前職業是勇者時 F7→F7H */
  function flowSteps(job) { return STEPS.map(function (s) { return s === 'F7' && job === 'hero' ? 'F7H' : s; }); }

  /**
   * 破關後和里長伯說話（大結局腳本 5.5 觸發條件，依序）：
   *   'cert'＝還沒領過的職業（勇者以外）→ 小頒獎；'hero'＝勇者還沒領 → 勇者特別版（破關後版，有 H0）；
   *   'idle_hint'＝這個職業已領、還沒領完 → D_END_CHIEF_IDLE＋D_END_CERT_HINT；'idle'＝全部領完 → 只有 D_END_CHIEF_IDLE；
   *   null＝還沒破關（照舊播 D_CHIEF_IDLE／委託）
   */
  function chiefBranch(state, jobs, A) {
    if (!(state && obj(state.flags) && state.flags.ending_done === true)) return null;
    // v4.2.13 EB（技術長裁定 v4213 第 7 點，老闆「甚麼職業打敗，就拿甚麼徽章」）：「破關後換職業找里長伯領」那條路拿掉——
    //   里長伯不再發徽章（'cert'／'hero' 不再回傳；ending_flow.chiefTalk 那兩段留著但走不到），徽章改成打敗風魔王時當下的職業拿（windVictory）。
    //   已經領到的徽章不會消失（badges／certs 都不動）；里長伯照樣可以聊天：還沒拿齊＝'idle_hint'（提示去打風魔王），拿齊＝'idle'。
    var book = badgeBook(state, jobs, A);
    return book.got < book.shown ? 'idle_hint' : 'idle';
  }

  /**
   * v4.2.13 EB 風魔王打贏（game.js bvictory 呼叫；firstWin 由呼叫的人在 QuestLog.onBossDefeated 之前用 state.bosses 判斷）：
   *   每一次：當下職業拿冒險者勳章（awardFinalBossBadge；已有就不重發、日期不變）；當下是勇者 → 稱號「傳說中的勇者」（裁定第 7 點：打敗佛格或風魔王都給）
   *   第一次（mon.first_rewards）：稱號「乘風的勇者」、畢業收集冊 album.extra.wind_award／wind_medal＝{ d: 'YYYY-MM-DD' }（已經有就不改日期）
   *   回傳 { first, badge: { job, got }, legend（這次新拿到傳說中的勇者）, title（這次新拿到的稱號或 null）, award, medal（這次新收進冊子） }
   */
  function hasTitle(state, t) { return Array.isArray(state.titles) && state.titles.indexOf(t) >= 0; }
  function windVictory(state, mon, firstWin, now, A) {
    var out = { first: !!firstWin, badge: awardFinalBossBadge(state, now), legend: false, title: null, award: false, medal: false };
    if (out.badge.job === 'hero') {
      var hj = (awardsOf(A).jobs || {}).hero, ht = (hj && hj.title) || '傳說中的勇者';
      if (!hasTitle(state, ht)) { addTitle(state, ht); out.legend = true; }
    }
    var fr = mon && mon.first_rewards;
    if (firstWin && fr) {
      if (fr.title && !hasTitle(state, fr.title)) { addTitle(state, fr.title); out.title = fr.title; }
      if (!obj(state.album)) state.album = { seen: {}, extra: {} };
      if (!obj(state.album.extra)) state.album.extra = {};
      var ex = state.album.extra, d = dateKey(now);
      if (fr.award && !obj(ex[fr.award])) { ex[fr.award] = { d: d }; out.award = true; }
      if (fr.medal && !obj(ex[fr.medal])) { ex[fr.medal] = { d: d }; out.medal = true; }
    }
    return out;
  }

  /** 第六座燈座：結局後一直顯示；結局走進海風公園（F7 開始）時也顯示（opts.duringEnding） */
  function dawnLampShown(state, duringEnding) { return !!duringEnding || !!(state && obj(state.flags) && state.flags.ending_done === true); }
  /** 燈座顯示、還沒亮 → D_LAMP_DAWN_DARK（K12；N-DLG-3），亮了照舊 D_LAMP_LIT */
  function lampDialog(state, subject) {
    if (subject !== DAWN) return null;
    return state && state.lamps && state.lamps[DAWN] ? 'D_LAMP_LIT' : 'D_LAMP_DAWN_DARK';
  }

  var Ending = {
    DAWN: DAWN, TITLE_END: TITLE_END, STEPS: STEPS, END_Q1: END_Q1, END_Q2: END_Q2,
    dateKey: dateKey, dateText: dateText, jobInfo: jobInfo, shownJobs: shownJobs, hasCert: hasCert, certBook: certBook,
    awardCert: awardCert, endingCertJob: endingCertJob, needsResume: needsResume, afterFinalBoss: afterFinalBoss,
    lightDawn: lightDawn, finish: finish, heroTitle: heroTitle, flowSteps: flowSteps, chiefBranch: chiefBranch,
    dawnLampShown: dawnLampShown, lampDialog: lampDialog,
    WIND_CERT_TEXT: WIND_CERT_TEXT, hasJobCert: hasJobCert, awardJobCert: awardJobCert, hasBadge: hasBadge, awardBadge: awardBadge, awardFinalBossBadge: awardFinalBossBadge, windVictory: windVictory,
    jobCertBook: jobCertBook, badgeBook: badgeBook, backfill: backfill, JOB_CERT_TEXT: JOB_CERT_TEXT
  };
  if (typeof window !== 'undefined') { window.JQ = window.JQ || {}; window.JQ.EndingRules = Ending; }
  if (typeof module !== 'undefined') module.exports = Ending;
})();
