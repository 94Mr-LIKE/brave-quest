/*
 * v4.2.12 E4：畢業收集冊的規則（純函式；node 可以 require）。內容表在 docs/data/album.js（window.ALBUM）；畫面在 docs/src/ui/menus.js renderAlbum。
 * 只讀存檔，不搬、不改舊資料：勇者之證＝certs 的 e:1、勳章＝badges（或舊 certs）、稱號＝titles、曙光燈＝lamps['曙光']、風魔王＝album.extra。
 * 唯一會寫的欄位：state.album.seen[格id] = true（打開放大看＝看過，「新！」消失；markSeen）。
 * state.album = { seen: { 格id: true }, extra: { 鍵: { d: 'YYYY-MM-DD' } } }；讀檔時 repair 補預設、清掉不認識的鍵（Save.migrate 呼叫）。
 */
(function () {
  'use strict';
  var isNode = typeof module !== 'undefined' && typeof require === 'function';
  var R = isNode ? require('./ending.js') : window.JQ.EndingRules;

  function obj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  var nodeData = null;
  // 內容表：瀏覽器 window.ALBUM；node 讀 docs/data/album.js（同 ending.js jobTable 的做法）。
  //   安全說明：new Function 只載入專案自己的固定路徑檔案 docs/data/album.js（只在 node 測試／工具裡跑），不接任何外部輸入或存檔內容。
  function dataOf(data) {
    if (data) return data;
    if (!isNode) return (typeof window !== 'undefined' && window.ALBUM) || { items: [], total: 0 };
    if (!nodeData) { var w = {}; new Function('window', require('fs').readFileSync(require('path').join(__dirname, '../../data/album.js'), 'utf8'))(w); nodeData = w.ALBUM; }
    return nodeData;
  }
  var DAY = /^\d{4}-\d{2}-\d{2}$/;
  function day(d) { return DAY.test(String(d || '')) ? String(d) : ''; }
  /** 格子用「2026/11/20」；沒有日期（從存檔碼還原、稱號沒存日期）寫「已拿到」 */
  function dateLine(d) { return d ? d.replace(/-/g, '/') : '已拿到'; }

  /** 這一格拿到了沒、日期（'' ＝沒有日期） */
  function status(state, it, endJob) {
    var s = it.src || {}, st = state || {}, got = false, d = '';
    if (s.type === 'endingCert') { got = !!endJob; d = got ? day(st.certs[endJob].d) : ''; }
    else if (s.type === 'badge') {
      got = R.hasBadge(st, it.job);
      if (got) d = day(obj(st.badges) && obj(st.badges[it.job]) ? st.badges[it.job].d : '') || day(obj(st.certs) && obj(st.certs[it.job]) ? st.certs[it.job].d : '');
    } else if (s.type === 'title') got = Array.isArray(st.titles) && st.titles.indexOf(it.name) >= 0;
    else if (s.type === 'lamp') got = obj(st.lamps) && st.lamps[s.subject] === true;
    else if (s.type === 'extra') { var e = obj(st.album) && obj(st.album.extra) ? st.album.extra[s.key] : null; got = obj(e); d = got ? day(e.d) : ''; }
    if (got && !d && s.dateFrom === 'endingCert' && endJob) d = day(st.certs[endJob].d);
    return { got: got, date: d };
  }
  function pillarWalked(state, A) { return !!(state && obj(state.east) && obj(state.east.done) && state.east.done[A.pillar_flag] === true); }

  /**
   * 冊子：{ items:[{ id, kind, name, shownName, job, special, metal, metalName, got, date, dateText, dateLine, isNew, hint, line, label, img, big }],
   *         total, got, fresh（新東西數）, kinds:{ award|medal|title|lamp: {got,total,fresh} }, endingJob, open（破關了沒） }
   * data＝window.ALBUM；opts＝{ jobs（G.data.jobs）, awards（ENDING_AWARDS） }
   */
  function book(state, data, opts) {
    var A = dataOf(data), o = opts || {}, st = state || {};
    var seen = obj(st.album) && obj(st.album.seen) ? st.album.seen : {};
    var endJob = R.endingCertJob(st), pillar = pillarWalked(st, A);
    var items = (A.items || []).map(function (it) {
      var r = status(st, it, endJob), x = { id: it.id, kind: it.kind, wind: !!it.wind, job: it.job || null, got: r.got, date: r.date };
      if (it.kind === 'medal' && it.job) {
        var info = R.jobInfo(it.job, o.jobs, o.awards);
        x.name = info.name + '的' + info.medalName; x.jobName = info.name; x.metal = info.metal; x.metalName = info.metalName;
        x.img = info.icon128; x.big = info.medalImg; x.special = info.special;
        x.hint = String(A.medal_hint || '').replace('{job}', info.name);
        x.line = info.praise || String(A.medal_line || '').replace('{job}', info.name);
      } else {
        x.name = it.name; x.metalName = it.metalName || ''; x.hint = it.hint || ''; x.line = it.line || '';
        x.img = it.img || null; x.imgOff = it.img_off || null; x.short = it.short || null;
        x.big = it.big || null; x.certBg = it.cert_bg || null; x.certBgWait = it.cert_bg_wait || null;   // v4.2.13 EB 風魔王格的真圖
        if (it.wind) x.artReady = A.wind_art_ready === true;
      }
      if (it.kind === 'award' && it.src && it.src.type === 'endingCert' && endJob) {
        var ci = R.jobInfo(endJob, o.jobs, o.awards); x.job = endJob; x.special = ci.special; x.jobName = ci.name;
      }
      if (it.wind) x.hint = pillar ? A.wind_hint : '？？？';
      x.shownName = it.kind === 'medal' && it.job ? x.jobName : x.got ? x.name : '？？？';   // 勳章格寫職業名（拿到、沒拿到都寫；全名在讀屏名稱與放大看）
      x.dateText = R.dateText(x.date);
      x.dateLine = x.got ? dateLine(x.date) : '還沒拿到';
      x.isNew = x.got && seen[it.id] !== true;
      x.label = label(x);
      return x;
    });
    var kinds = {};
    items.forEach(function (x) { var k = kinds[x.kind] = kinds[x.kind] || { got: 0, total: 0, fresh: 0 }; k.total++; if (x.got) k.got++; if (x.isNew) k.fresh++; });
    var got = items.filter(function (x) { return x.got; }).length;
    return { items: items, total: items.length, got: got, left: items.length - got, fresh: items.filter(function (x) { return x.isNew; }).length, kinds: kinds,
      endingJob: endJob, open: !!(obj(st.flags) && st.flags.ending_done === true) };
  }
  /** 讀屏用名稱（spec 2.1）：「賢者的冒險者勳章（銀）：已拿到，2026 年 11 月 20 日，新拿到的」／「劍士的冒險者勳章：還沒拿到。當上劍士以後，…」 */
  function label(x) {
    if (!x.got) {
      var who = x.wind ? '還沒拿到的東西' : x.name;
      return who + '：還沒拿到。' + (x.hint && x.hint !== '？？？' ? x.hint : '');
    }
    var parts = [x.name + (x.kind === 'medal' && x.metalName ? '（' + x.metalName + '）' : '') + '：已拿到'];
    if (x.dateText) parts.push(x.dateText);
    if (x.isNew) parts.push('新拿到的');
    return parts.join('，');
  }
  /** 已拿到的格 id（G.save 比較「多了東西」跳 banner 用） */
  function gotIds(state, data, opts) { return book(state, data, opts).items.filter(function (x) { return x.got; }).map(function (x) { return x.id; }); }
  /** 打開放大看＝看過：只記已拿到的格子；回傳 true＝這次新記（呼叫的人要存檔） */
  function markSeen(state, id, data) {
    var A = dataOf(data), it = (A.items || []).filter(function (x) { return x.id === id; })[0];
    if (!state || !it) return false;
    if (!status(state, it, R.endingCertJob(state)).got) return false;
    if (!obj(state.album)) state.album = { seen: {}, extra: {} };
    if (!obj(state.album.seen)) state.album.seen = {};
    if (state.album.seen[id] === true) return false;
    state.album.seen[id] = true;
    return true;
  }
  /** 讀檔修復（Save.migrate 在補預設值之前呼叫）：album 不是物件就給預設；只留 seen／extra；seen 只留認得的格 id 且值是 true；extra 只留物件值、認得的鍵 */
  function repair(s, data) {
    if (!s) return s;
    var A = dataOf(data), ids = {}, keys = {};
    (A.items || []).forEach(function (it) { ids[it.id] = true; if (it.src && it.src.type === 'extra') keys[it.src.key] = true; });
    var a = obj(s.album) ? s.album : {}, seen = obj(a.seen) ? a.seen : {}, extra = obj(a.extra) ? a.extra : {}, out = { seen: {}, extra: {} };
    Object.keys(seen).forEach(function (k) { if (ids[k] && seen[k] === true) out.seen[k] = true; });
    Object.keys(extra).forEach(function (k) { if (keys[k] && obj(extra[k])) out.extra[k] = extra[k]; });
    s.album = out;
    return s;
  }

  var Album = { book: book, label: label, gotIds: gotIds, markSeen: markSeen, repair: repair, dateLine: dateLine };
  if (typeof window !== 'undefined') { window.JQ = window.JQ || {}; window.JQ.Album = Album; }
  if (typeof module !== 'undefined') module.exports = Album;
})();
