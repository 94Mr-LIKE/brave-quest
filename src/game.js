/*
 * 遊戲流程控制：標題 → 建角／讀檔 → 地圖、對話、委託、寶箱、戰鬥、商店、旅店、轉職、存檔、遊玩時間
 * 規則都在 src/systems/*（可在 node 測試）；這裡只負責把規則接到畫面上。
 */
(function () {
  'use strict';
  var J = window.JQ;
  var SLOT = 'main';

  var C = J.CONFIG;
  var G = {
    state: null, data: null, questions: [], provider: null, phaser: null, mapScene: null, busy: false,
    held: {}, heldOrder: [], tickTimer: 0, lastSave: 0, npcIndex: {}, battleCtx: null,
    joy: { dir: null, force: 0 },
    // 開發者模式（碰撞格子疊圖，會看到寶箱位置）：只在本機開啟（localhost、127.0.0.1、file://）；正式網站帶了參數也不開
    DEBUG: /[?&]debug=1\b/.test(location.search) && (location.protocol === 'file:' || /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/.test(location.hostname)),
    BIGPILOT: /[?&]debug=bigpilot\b/.test(location.search),   // v0.5：試做大地圖（art_src/bigpilot）暫時取代 M02
    // 測試用：把最大貼圖尺寸調小（例如 ?maxtex=1024），檢查大背景自動切塊
    MAX_TEX_OVERRIDE: (function () { var m = /[?&]maxtex=(\d+)/.exec(location.search); return m ? Math.max(256, Number(m[1])) : 0; })(),
    mapLoadLog: []   // 地圖背景載入時間紀錄（debug.mapLoadLog()）
  };

  // ---------------------------------------------------------------- 啟動
  G.boot = function () {
    G.data = J.World.fromWindow(window);
    if (J.Ferry) J.Ferry.install(G.data, window.FERRIES);   // v3.0 船班（codex3）：航線與票券留在獨立模組
    if (G.BIGPILOT && J.BigPilot) J.BigPilot.load(G);
    var norm = J.Answer.normalizeQuestions(window.QUESTIONS || []);
    G.questions = norm.valid;
    if (norm.invalid.length) console.warn('[題庫] 有 ' + norm.invalid.length + ' 題格式不對，已略過：', norm.invalid.slice(0, 5));
    var warn = J.World.validate(G.data);
    if (warn.length) console.warn('[世界資料] ' + warn.length + ' 則提醒：', warn.slice(0, 10));
    Object.keys(G.data.maps).forEach(function (mid) {
      (G.data.maps[mid].npcs || []).forEach(function (n) { G.npcIndex[n.id] = { npc: n, map: mid }; });
    });
    var storage = null;
    try { storage = window.localStorage; storage.getItem('bq_save'); } catch (e) { storage = null; }
    if (!storage) {   // 瀏覽器封鎖網站資料時：改用記憶體（關掉就沒了），提醒用存檔碼備份
      var mem = {};
      storage = { getItem: function (k) { return k in mem ? mem[k] : null; }, setItem: function (k, v) { mem[k] = String(v); }, removeItem: function (k) { delete mem[k]; }, _m: mem };
      setTimeout(function () { J.UI.toast('這台裝置無法存檔，請用存檔碼備份進度。', 6000); }, 1500);
    }
    J.SaveProvider.migrateLegacyKeys(storage);   // 舊 key「jinshan-quest-save」→「bq_save」
    G.provider = new J.SaveProvider.LocalSaveProvider(storage);
    // v1.0.2（老闆「舊玩家也要算進去」）：這台裝置已經有存檔、還沒送過 +1 → 啟動時送一次（非同步，不擋標題畫面；失敗不重送）
    if (J.Counter) setTimeout(function () { try { J.Counter.reportExisting(storage).then(function (r) { G.counterBoot = r; }); } catch (e) { G.counterBoot = 'skipped'; } }, 0);
    // v4.2.5 AC 舊玩家補報轉數：這台裝置所有存檔裡最高的轉數 r → 1..r 沒送過的補送（旗標 bq_tier1～3；非同步、失敗不重送）
    if (J.Counter) setTimeout(function () { try { J.Counter.reportSavedTiers(storage, G.data.jobs).then(function (r) { G.tierBoot = r; }); } catch (e) { G.tierBoot = 'skipped'; } }, 0);
    // 請瀏覽器把本站資料標成「持久保存」，降低存檔被自動清除的機會（不支援或被拒絕都不影響遊戲）
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {}); } catch (e) { /* 忽略 */ }
    J.UI.init();
    J.HUD.init({
      journal: function () { if (!G.blocked()) J.Menus.journal(G); },
      quests: function () { if (!G.blocked()) J.Menus.questList(G); },
      bag: function () { if (!G.blocked()) J.Menus.bag(G); },
      settings: function () { if (!G.blocked()) J.Settings.open(G); },
      joystick: function (dir, force) { G.joy = { dir: dir, force: force }; },
      // 在搖桿上「輕點一下」（沒有拖曳）：當作點了搖桿底下的地圖（例如搖桿蓋住的寶箱）
      mapTap: function (cx, cy) { G.lastMapTap = { x: cx, y: cy }; if (G.mapScene && !G.blocked() && !J.UI.blocksMove()) G.mapScene.tapAtClient(cx, cy); },   // v0.9.5 放大地圖開著也能點
      action: function () { if (G.mapScene && !J.UI.isOpen()) G.mapScene.actionKey(); },
      cancel: function () {
        // B 鍵：有視窗就關掉（同 Esc），沒有就打開背包選單
        if (J.UI.isOpen()) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return; }
        if (!G.blocked() && G.state) J.Menus.bag(G);
      }
    });
    document.title = C.GAME_TITLE;
    G.bindKeys();
    G.showTitle();
  };

  G.blocked = function () { return G.busy || !!G.inEnding || (G.battleCtx && !G.battleCtx.over); };   // v4.2：大結局過場中選單打不開（N-END-5）

  G.showTitle = function () {
    J.HUD.show(false);
    // v1.0.1 首頁「已有 N 位冒險者加入」：讀到數字才顯示（3 秒逾時、500、離線都不顯示）
    var counterEl = J.UI.h('p.title-count', { hidden: true, 'aria-live': 'polite' });
    // v4.2.5 AC 下面一條「一轉 N 位 · 二轉 N 位」（只放 Counter.TIER_SHOWN 的轉數）：同一次 GET /count；沒有 tiers、讀不到、逾時 → 整條不顯示，不影響總人數
    var tiersEl = J.UI.h('p.title-tiers', { hidden: true, 'aria-live': 'polite' });
    // 第二輪 S1：瀏覽器若拿到舊的 counter.js（快取，沒有 fetchStats／tierParts）→ 退回 fetchCount、不顯示膠囊，首頁照常
    if (J.Counter) (J.Counter.fetchStats ? J.Counter.fetchStats() : J.Counter.fetchCount().then(function (c) { return { count: c, tiers: null }; })).then(function (st) {
      var n = st.count, parts = n !== null && J.Counter.tierParts ? J.Counter.tierParts(st.tiers) : null;   // 第二輪 S3：總人數有顯示才放膠囊
      G.counterShown = n; G.tiersShown = st.tiers;
      if (n !== null) { counterEl.textContent = J.Counter.label(n); counterEl.hidden = false; }
      if (parts) {   // 分隔點只給眼睛看；讀屏改讀逗號（兩段之間停一下）
        parts.forEach(function (t, i) { if (i) { tiersEl.appendChild(J.UI.h('span', { 'aria-hidden': 'true', text: ' · ' })); tiersEl.appendChild(J.UI.h('span.sr-only', { text: '，' })); } tiersEl.appendChild(J.UI.h('span', { text: t })); });
        tiersEl.hidden = false;
      }
    });
    Promise.all([G.provider.load(SLOT), G.provider.loadError(SLOT)]).then(function (r) {
      var s = r[0], err = r[1];
      var titleHandle = J.Title.show({
        counterEl: counterEl, tiersEl: tiersEl,
        summary: s ? { name: s.player.name, level: s.player.level, job: s.player.job } : null,
        loadError: s ? '' : err, migrated: !!(s && s.migratedFrom),
        onContinue: function () { G.state = s; G.startWorld(false); },
        onNew: function (name, gender) { G.newGame(name, gender); },
        onImport: function (code) {
          return J.SaveCode.importAny(code).then(function (res) {
          if (!res.ok) return res.error;
          // 本機已經有存檔時，先確認才取代（審查 F-13）；取消就什麼都不動
          var ask = s ? J.UI.confirm('這會取代目前的存檔（等級 ' + s.player.level + '、名字 ' + s.player.name + '），確定嗎？', '確定取代', '取消')
            : err ? J.UI.confirm('這會取代這台裝置上讀不進來的存檔，確定嗎？', '確定取代', '取消') : Promise.resolve(true);
          return ask.then(function (yes) {
            if (!yes) return '已取消，原本的存檔沒有變動。';
            G.state = res.state;
            G.save(true);
            G.startWorld(false);
            return '';
          });
          });
        }
      });
      G.titleHandle = titleHandle;
      // 標題曲（還沒點畫面解鎖聲音時，music.js 會記住、解鎖後自動開始）；存檔裡關掉音樂就不播
      // 存檔裡關掉音樂：標題畫面就先關（music.js 不會下載任何音樂檔）
      if (s && s.settings && s.settings.music === false) { if (G.musicReady()) { try { window.JQ.Music.setEnabled(false); } catch (e) { /* 忽略 */ } } }
      else G.bgm('title');
      G.checkLoadLink(s);
    });
  };

  /** 把網址上的 #load=… 拿掉（避免重新整理又跳出來；也不讓存檔碼留在瀏覽紀錄的網址列） */
  G.clearLoadHash = function () {
    try { history.replaceState(null, '', location.href.split('#')[0]); } catch (e) { try { location.hash = ''; } catch (x) { /* 忽略 */ } }
  };

  /**
   * 掃 QR Code 開啟的網址：<遊戲網址>#load=<存檔碼>
   * 先驗證存檔碼；本機已有存檔時說明會取代哪一份，按「讀取」才覆蓋，取消就什麼都不動。
   */
  G.checkLoadLink = function (local) {
    var code = J.SaveCode.parseHash(location.hash);
    if (!code) return;
    G.clearLoadHash();   // 先清掉網址上的存檔碼：就算存檔碼有問題讓頁面卡住，重新整理也不會再讀一次
    J.SaveCode.importAny(code).then(function (res) {
      if (!res.ok) { G.clearLoadHash(); J.UI.toast('QR Code 存檔讀不出來：' + res.error + '（原本的存檔沒有變動）', 6000); return; }
      var p = res.state.player;
      var msg = '要讀取這個 QR Code 的存檔嗎？（名字 ' + p.name + '、等級 ' + p.level + '）' +
        (local ? '這會取代目前的存檔（等級 ' + local.player.level + '、名字 ' + local.player.name + '）。' : '');
      J.UI.confirm(msg, '讀取存檔', '取消').then(function (yes) {
        G.clearLoadHash();
        if (!yes) { J.UI.toast('已取消，原本的存檔沒有變動。'); return; }
        J.Audio.unlock();   // 按鈕是使用者手勢：順便解鎖 iPad 音效
        G.state = res.state;
        G.save(true);
        if (G.titleHandle) G.titleHandle.close(true);
        G.startWorld(false);
      });
    });
  };

  G.newGame = function (name, gender) {
    var st = J.State.createNewState(name, gender, Date.now());
    var m1 = G.data.maps.M01 ? 'M01' : Object.keys(G.data.maps)[0];
    var map = G.data.maps[m1];
    var start = map.start || { x: 2, y: 2 };
    st.mapDims = J.MapInfo.currentDims(G.data.maps);   // 新遊戲的座標就是目前地圖的座標
    st.location = { map: m1, x: start.x, y: start.y };
    if (map.inn) st.lastInn = { map: m1, x: map.inn.x, y: map.inn.y + 1 };
    else st.lastInn = { map: m1, x: start.x, y: start.y };
    G.state = st;
    G.startWorld(true);
    // v1.0.1 建立角色成功：這台裝置第一次才匿名送一次 +1（不含名字或任何資料；失敗不重送、不影響遊戲）
    if (J.Counter) { try { J.Counter.reportNew(window.localStorage).then(function (r) { G.counterReport = r; }); } catch (e) { G.counterReport = 'skipped'; } }
  };

  G.startWorld = function (isNew) {
    var st = G.state;
    if (J.Ferry) J.Ferry.ensure(st);   // v3.0 船班（codex3）：舊存檔補票券欄位，不改 schema
    J.Daily.ensure(st.daily, Date.now());
    J.Character.clampVitals(st, G.data);
    // v0.5：地圖放大後，舊存檔的位置（location、lastInn）換算到新地圖最近能站的格子
    var moved = J.MapInfo.migrateCoords(st, G.data.maps, G.data.tilesets);
    if (moved.length) console.info('[存檔] 地圖尺寸改變，位置已換算：', moved);
    // v0.7：上次在戰鬥中關掉或重新整理 → 存檔裡還有沒結算的經驗值，現在結算（進地圖後再顯示升級）
    G.pendingLevelUp = J.Session.settlePlayerExp(st);
    // v1.0 立志小考：上次考到一半就關掉（inProgress）→ 算考過一次、沒通過（48 號第 4 節）
    G.pendingTrialQuit = J.JobTrial.recover(st);
    // v1.0 舊存檔升級（Save.migrate 留下的紀錄）：進地圖後說明一次
    // 紀錄要等孩子看完說明才清掉（看到一半關掉網頁，下次還會再播；夜班審查第 5 點）
    if (st.migratedV3) G.pendingMigrate = st.migratedV3;
    // v1.1 第一章（59 號 5.1 第 4 點）：Ch1Migrate 幫舊存檔補了委託 → 進地圖後旁白說明一次（同樣看完才清）
    if (st.migratedCh1) G.pendingMigrateCh1 = st.migratedCh1;
    // v1.3 台北章（62 號 5.1 第 5 點）：Ch3Migrate 動過舊存檔 → 進地圖後旁白 D_MIGRATE_CH3 一次（看完才清）
    if (st.migratedCh3) G.pendingMigrateCh3 = st.migratedCh3;
    if (st.migratedSouth) G.pendingMigrateSouth = st.migratedSouth;   // v3.0（70 號 5.1 第 6 點）
    // v2.0 新經濟（67 號 5.2）：EconMigrate 換算過舊存檔 → 進地圖後旁白 D_MIGRATE_ECON 一次（看完才清）
    if (st.migratedEcon) G.pendingMigrateEcon = st.migratedEcon;
    G.applySettings(true);
    G.save(true);
    J.HUD.show(true);
    G.refreshHud();
    setTimeout(G.onResize, 50);   // HUD 出現後量它的高度（直向時畫面貼在 HUD 下面）
    var loc = st.location && G.data.maps[st.location.map] ? st.location : { map: 'M01', x: undefined, y: undefined };
    G.ensurePhaser(function () {
      G.phaser.scene.start('Map', { mapId: loc.map, x: loc.x, y: loc.y });
      setTimeout(G.onResize, 0);   // v1.4 直放：地圖畫面加高
    });
    G.pendingIntro = !!isNew;
    if (G.tickTimer) clearInterval(G.tickTimer);
    G.tickTimer = setInterval(G.tick, 1000);
    if (J.Playtime.isOverLimit(st.playtime, st.settings, Date.now())) setTimeout(function () { J.Settings.limitScreen(G); }, 600);
  };

  G.ensurePhaser = function (cb) {
    if (G.phaser) { cb(); return; }
    var portrait = G.layoutMode();
    var z = G.zoomPlan();
    G.phaser = new Phaser.Game({
      type: Phaser.AUTO, parent: 'game', width: C.VIEW_W, height: C.VIEW_H, pixelArt: true, roundPixels: true,
      backgroundColor: '#0e1430', banner: false, audio: { noAudio: true },
      input: { keyboard: false },
      // v0.9 直向：畫面放大到滿寬、貼在 HUD 下面（以前置中，上面空了一大塊）
      scale: z.integer ? { mode: Phaser.Scale.NONE, zoom: z.zoom, autoCenter: Phaser.Scale.CENTER_BOTH }
        : { mode: Phaser.Scale.FIT, autoCenter: portrait ? Phaser.Scale.CENTER_HORIZONTALLY : Phaser.Scale.CENTER_BOTH },
      scene: []
    });
    G.phaser.scene.add('Map', J.MapScene, false);
    G.phaser.scene.add('Battle', J.BattleScene, false);
    window.addEventListener('resize', G.onResize);
    G.phaser.events.once('ready', cb);
  };

  /**
   * 放大方式：能用整數倍又不浪費太多畫面時用整數倍（像素一樣大）；
   * 否則用等比例填滿（FIT），避免在 1.8 倍這類視窗留下一大圈黑邊。
   */
  G.zoomPlan = function () {
    var f = Math.min(window.innerWidth / C.VIEW_W, window.innerHeight / C.VIEW_H);
    var n = Math.floor(f);
    if (G.isPortrait()) return { integer: false, zoom: 1 };   // 直向一律等比例放大到滿寬
    return { integer: n >= 1 && f - n < 0.2, zoom: Math.max(1, n) };
  };
  G.isPortrait = function () { return window.innerHeight > window.innerWidth * 1.05; };
  /** 直向（平板直拿）：body.portrait，畫面貼在 HUD 下面；記下 HUD 高度給 CSS 用 */
  G.layoutMode = function () {
    var portrait = G.isPortrait();
    document.body.classList.toggle('portrait', portrait);
    var hud = document.getElementById('hud');
    if (hud && !hud.hidden && hud.offsetHeight) document.documentElement.style.setProperty('--hud-h', hud.offsetHeight + 'px');
    return portrait;
  };
  /**
   * v1.4 直放時遊戲畫面變高（老闆：直放時畫面只佔中間一條，下面到搖桿空一大塊）：
   * 地圖畫面寬度照舊 640（放大倍數不變＝角色大小不變），高度加長到「HUD 下緣～搖桿／A、B 鍵上緣」，地圖多顯示好幾列。
   * 戰鬥（HUD 藏起來時）、橫放、電腦版維持 640×360。搖桿被視窗蓋住（display:none）時沿用上一次量到的位置，畫面不會跟著跳。
   * （wip_v14_ui/v14_tallview_apply.js；v2.2.1 由 wip_v20/v221_fixes_apply.js 併進來）
   */
  G.viewSize = function () {
    var W = C.VIEW_W, H = C.VIEW_H, hud = document.getElementById('hud');
    if (!G.isPortrait() || !hud || hud.hidden) return { w: W, h: H };
    var key = window.innerWidth + 'x' + window.innerHeight, bottom = null;
    ['#pad .joystick', '#pad .abtn', '#pad .bbtn'].forEach(function (sel) {
      var e = document.querySelector(sel);
      var r = e && e.getBoundingClientRect();
      if (r && r.height > 0 && r.top > window.innerHeight / 2) bottom = Math.min(bottom === null ? Infinity : bottom, r.top - 8);
    });
    if (bottom === null) bottom = G._padTop && G._padTop.key === key ? G._padTop.y : window.innerHeight;
    else G._padTop = { key: key, y: bottom };
    var h = Math.floor((bottom - (hud.offsetHeight || 0)) * W / Math.max(1, window.innerWidth));
    h = Math.max(H, Math.min(H * 3, h));
    // 地圖比畫面矮（例如慈護宮正殿 24×20 格）：畫面只加高到地圖高度，地圖下面不會露出一條空白
    var ms = G.mapScene;
    if (ms && ms.size && ms.size.h) h = Math.max(H, Math.min(h, ms.size.h * C.TILE));
    return { w: W, h: h - (h % 2) };
  };
  G.applyView = function () {
    if (!G.phaser || !G.phaser.scale || !G.phaser.scale.gameSize) return;
    var v = G.viewSize(), sc = G.phaser.scale;
    if (sc.gameSize.width !== v.w || sc.gameSize.height !== v.h) sc.setGameSize(v.w, v.h);
    document.body.classList.toggle('tall-view', v.h > C.VIEW_H);
    var cv = G.phaser.canvas, r = cv && cv.getBoundingClientRect();
    if (r && r.height) document.documentElement.style.setProperty('--canvas-gap', Math.max(0, Math.round(window.innerHeight - r.bottom)) + 'px');
  };
  G.onResize = function () {
    var portrait = G.layoutMode();
    if (!G.phaser || !G.phaser.scale) return;
    G.applyView();
    var sc = G.phaser.scale, z = G.zoomPlan();
    if (sc.scaleMode === Phaser.Scale.NONE && z.integer) sc.setZoom(z.zoom);
    if (sc.scaleMode === Phaser.Scale.FIT) {
      var want = portrait ? Phaser.Scale.CENTER_HORIZONTALLY : Phaser.Scale.CENTER_BOTH;
      if (sc.autoCenter !== want) { sc.autoCenter = want; }
      sc.refresh();
    }
    G.applyView();   // v1.4 重新量畫布下緣（提示泡泡的位置用）
  };

  // ---------------------------------------------------------------- 共用
  G.stats = function () { return J.Character.stats(G.state, G.data); };
  G.refreshHud = function () { if (G.state) { J.HUD.update(G.state, G.stats()); if (G.albumBase !== G.state && G.albumNotice) G.albumNotice(); } };   // v4.2.12 E4：換了存檔先記下畢業收集冊的基準
  /** 戰鬥進行中（還沒結束）？ */
  G.inBattle = function () { return !!(G.battleCtx && !G.battleCtx.over && !G.battleCtx.won); };   // 打贏（won）之後就可以存檔
  /**
   * 存檔。v0.9 老闆指示「非戰鬥時間才可存檔」：戰鬥中（自動存檔、答題、怪物攻擊、離開頁面…）一律不寫入，
   * 戰鬥結束（G.bend）才寫。戰鬥中途重新整理 → 回到戰鬥前的狀態（這場答題的金幣、經驗值都還沒寫入，不會重複拿）。
   */
  G.save = function (force) {
    if (!G.state || G.restoring) return Promise.resolve();
    if (G.inBattle()) { G.saveSkipped = (G.saveSkipped || 0) + 1; return Promise.resolve(false); }
    // v4.2 大結局過場中不存檔（大結局腳本 2.2：打贏佛格時存一次、F11 自動存一次；重看結局一律不存，存檔逐位元組不變）
    //   4b 夜班修正 3：結局中一律不存（F0 的存檔在進結局前、F11 的存檔在 inEnding 關掉之後，不用特例）
    if (G.inEnding) { G.saveSkipped = (G.saveSkipped || 0) + 1; return Promise.resolve(false); }
    G.albumNotice();
    G.lastSave = Date.now();
    return G.provider.save(SLOT, G.state).catch(function (e) { J.UI.toast('存檔失敗：' + e.message); });
  };
  /**
   * v4.2.12 E4：畢業收集冊多了東西（大結局、里長伯的徽章、光柱的稱號…）→ 存檔時跳 banner「收進畢業收集冊了！」（req ③）；卡片上的「新 N」由 Album.book 算。
   *   基準跟著存檔物件走：換了存檔（讀檔、新遊戲）先記下現在的數量，不跳；破關前冊子上鎖，不跳。
   */
  G.albumNotice = function () {
    var st = G.state;
    if (!J.Album || !window.ALBUM || !st) return;
    var n = J.Album.gotIds(st, window.ALBUM, { jobs: G.data && G.data.jobs }).length;
    if (G.albumBase === st && n > G.albumGot && st.flags && st.flags.ending_done === true) { J.UI.banner('收進畢業收集冊了！'); G.albumBanners = (G.albumBanners || 0) + 1; }
    G.albumBase = st; G.albumGot = n;
  };
  G.applySettings = function () {
    var s = G.state.settings;
    J.Audio.setEnabled(s.sound !== false);
    J.TTS.setEnabled(s.tts !== false);
    // v0.9.3：音量「小／中／大」、語速預設「稍快」、家長選的語音（數值見 state.js 的 AUDIO）
    var A = J.State.AUDIO;
    J.Voice.configure({ volume: A.voiceVolume(s), rateMult: A.voiceSpeed(s), pref: s.voiceLang || 'taigi', voiceName: s.voiceName || '',
      allowCloud: s.voiceCloud !== false, playerName: G.state.player.name || '' });   // 雲端語音念的文字會把這個名字換成「勇者」
    J.HUD.setTouchMode(s.touchControls || 'auto');
    if (G.musicReady()) {
      try { window.JQ.Music.setEnabled(s.music !== false); window.JQ.Music.setVolume(A.musicVolume(s)); } catch (e) { /* 忽略 */ }
    }
    if (G.limitHandle && !J.Playtime.isOverLimit(G.state.playtime, s, Date.now())) { G.limitHandle.close(true); G.limitHandle = null; }
  };
  G.resume = function () { };

  // ---------------------------------------------------------------- 音樂（作曲家的 music.js；還沒完成時安全略過）
  /** JQ.Music 有沒有載入（API：playBgm(id)、stopBgm(ms)、jingle(id,onEnd)、setVolume、setEnabled） */
  G.musicReady = function () { return typeof window.JQ.Music !== 'undefined' && !!window.JQ.Music && typeof window.JQ.Music.playBgm === 'function'; };
  G.musicLog = [];   // 測試用：遊戲要求播過哪些音樂
  G.bgm = function (id) {
    G.musicLog.push('bgm:' + id);
    G.currentBgm = id;
    if (!G.musicReady() || (G.state && G.state.settings.music === false)) return;
    // v0.9.3 還沒讀存檔（標題畫面）時也用新的預設音量「中」
    if (!G.state) { try { window.JQ.Music.setVolume(J.State.AUDIO.MUSIC_VOL.mid); } catch (e) { /* 忽略 */ } }
    try { window.JQ.Music.playBgm(id); } catch (e) { /* 音樂出錯不影響遊戲 */ }
  };
  /** v0.9.5 家長設定「重看片頭動畫」：播片頭（配標題序曲），結束後換回原本地圖的音樂 */
  G.replayOpening = function () {
    if (!J.Opening || J.Opening.isPlaying() || G.blocked()) return false;
    var prev = G.currentBgm, music = G.musicReady() && !(G.state && G.state.settings.music === false);
    document.body.classList.add('opening-on');
    // 片頭蓋滿整個畫面：先讓遊戲畫面（Phaser）睡著，平板只需要畫片頭，比較順
    var slept = false;
    try { if (G.phaser && G.phaser.loop && G.phaser.loop.sleep) { G.phaser.loop.sleep(); slept = true; } } catch (e) { slept = false; }
    return J.Opening.play({ music: music, onDone: function () {
      document.body.classList.remove('opening-on');
      if (slept) { try { G.phaser.loop.wake(); } catch (e) { /* 忽略 */ } }
      G.held = {}; G.heldOrder = [];
      if (music && prev) { G.currentBgm = null; G.bgm(prev); }
    } });
  };
  /** v4.2 家長設定「重看結局」（破關後才有）：F1–F10 每一段都能跳過、MV 有跳過與 Esc；不改存檔、不再發證書（大結局腳本 2.2；N-END-3） */
  G.replayEnding = function () {
    if (!J.Ending || G.blocked() || !(G.state && G.state.flags && G.state.flags.ending_done)) return false;
    J.Ending.play(G, { replay: true });
    return true;
  };
  G.stopBgm = function (ms) { if (G.musicReady()) { try { window.JQ.Music.stopBgm(ms || 300); } catch (e) { /* 忽略 */ } } };
  /**
   * 短曲（勝利、升級、委託完成、旅店休息、珍貴道具、點燈、累倒、開寶箱、結局）。
   * 沒有 music.js 時改播音效 fallback；onEnd 一定會被呼叫（最多等 maxMs）。
   */
  G.jingle = function (id, onEnd, fallback, maxMs) {
    G.musicLog.push('jingle:' + id);
    var called = false;
    var done = function () { if (called) return; called = true; if (onEnd) onEnd(); };
    var useMusic = G.musicReady() && !(G.state && G.state.settings.music === false) && typeof window.JQ.Music.jingle === 'function';
    if (useMusic) {
      try { window.JQ.Music.jingle(id, done); } catch (e) { useMusic = false; }
    }
    if (!useMusic) { if (fallback) J.Audio.play(fallback); setTimeout(done, Math.min(maxMs || 1500, 1500)); }
    else setTimeout(done, maxMs || 9000);   // 保險：music.js 沒呼叫 onEnd 時也會繼續
  };
  G.heroKey = function () { return J.Assets.heroKey(G.state.player.gender, G.state.player.job); };

  /** 說話的人：名字與頭像 sprite */
  G.speaker = function (who) {
    var SP = window.SPEAKERS || {};
    var name = SP[who] !== undefined ? SP[who] : null;
    var sprite = null;
    if (who === 'hero' || who === 'player') { name = G.state.player.name; sprite = G.heroKey(); }
    else if (who === 'pet') { name = name || '番薯仔'; sprite = 'pet_imo'; }
    else if (who === 'narrator') { name = ''; }
    else if (/^animal:/.test(who)) { name = who.slice(7); sprite = G.animalSprite || null; }   // v0.9.3 會走動的動物（黃牛）
    // v0.9.3 B14：旅店老闆的稱呼以 SPEAKERS 為準（例：「樹屋旅店老闆」）；v0.9.4 圖依老闆性別選（MapInfo.innKeeperSprite）
    else if (who === '__inn') { name = J.MapInfo.innKeeperName(G.mapScene && G.mapScene.map, G.data.dialogs, SP); sprite = J.MapInfo.innKeeperSprite(G.mapScene && G.mapScene.map, G.data.dialogs, window.VOICES, J.Assets.has); }
    else if (/^inn_/.test(who) && !G.npcIndex[who]) { sprite = J.MapInfo.innSpeakerSprite(who, window.VOICES, J.Assets.has); }   // v0.9.4 審查：頭像和地圖上的老闆同性別
    else if (G.npcIndex[who]) { sprite = G.npcIndex[who].npc.sprite; name = name || G.npcIndex[who].npc.name || who; }
    else if (G.data.monsters[who]) { sprite = G.data.monsters[who].sprite; name = name || G.data.monsters[who].name; }
    if (name === null) name = who;
    return { name: J.UI.fill(G.fillMon(name), G.state && G.state.player.name), sprite: sprite };
  };
  /**
   * v4.2.13 EB：台詞與說話者名字裡的 {mon:<怪物 id>} 換成怪物名字（風魔王的名字老闆還沒定，只寫在 monsters.js wind_king.name 一處；
   *   dialogs.js 的 SPEAKERS／台詞、voices.js 的 name 都寫 {mon:wind_king}）。沒有這個怪物就保留原字。
   */
  G.fillMon = function (text) {
    var s = String(text == null ? '' : text);
    if (s.indexOf('{mon:') < 0) return s;
    var M = (G.data && G.data.monsters) || {};
    return s.replace(/\{mon:([a-z0-9_]+)\}/g, function (all, id) { return M[id] && M[id].name ? M[id].name : all; });
  };

  /** 播放 dialogs.js 的一段對話；找不到時用 fallback 句子 */
  G.say = function (id, fallback, only) {
    var D = G.data.dialogs || {};
    // v4.2.3 only：和 D[id] 句序對齊的句子（不播的句子放 null；例：委託進行中只播開始對話的一句），語音鍵照原句序
    var lines = (id && D[id]) ? (only || D[id]) : (fallback || []);
    // v4.2.13 EB：{mon:wind_king}（INT：只有真的有 {mon:} 的對話才複製一份，其他對話照舊直接傳原本那一段資料——v423_quest_progress_taigi 比的是同一份資料）
    if (lines.some(function (l) { return l && typeof l.text === 'string' && l.text.indexOf('{mon:') >= 0; })) lines = lines.map(function (l) { return l && typeof l.text === 'string' && l.text.indexOf('{mon:') >= 0 ? Object.assign({}, l, { text: G.fillMon(l.text) }) : l; });
    G.busy = true;
    var s = G.state.settings;
    return J.UI.dialog(lines, {
      speaker: G.speaker, playerName: G.state.player.name, playerGender: G.state.player.gender, taigiSub: s.taigiSub,
      tts: s.tts !== false, voiceAuto: s.voiceAuto !== false, dialogId: (id && D[id]) ? id : null
    }).then(function () { G.busy = false; });
  };

  /** 職業公會所在地圖的名字（jobs.js 的 JOB_RULES.change_map） */
  G.jobMapName = function () {
    var id = G.data.jobRules && G.data.jobRules.change_map;
    return (id && G.data.maps[id] && G.data.maps[id].name) || '城裡';
  };
  /** v0.9.6（47 號 B12）升到轉職等級時的提示：先說最近的金包里慈護宮（有神像的室內地圖），再說職業公會 */
  G.jobUnlockText = function () {
    var shrine = Object.keys(G.data.maps).filter(function (k) { return G.data.maps[k].statue; })[0];
    var shrineName = shrine ? (G.data.maps[shrine].name || '慈護宮') : null;
    return shrineName ? '可以考立志小考了！到' + shrineName + '的神像前，或' + G.jobMapName() + '的職業公會都可以，考過就能轉職。' : '可以到' + G.jobMapName() + '的職業公會考立志小考了！';
  };
  /** 有五盞燈的地圖名字 */
  G.lampMapName = function () {
    var ids = Object.keys(G.data.maps).filter(function (k) { return G.data.maps[k].lamps; });
    return ids.length ? G.data.maps[ids[0]].name : '村子';
  };

  G.coef = function (mapId) {
    var id = mapId || (G.mapScene && G.mapScene.mapId), m = G.data.maps[id], lv = m ? m.level : 1;
    if (J.SouthMigrate && G.state) lv = J.SouthMigrate.mapLevel(G.state, id, lv);   // v3.0 舊南部旗標：M04、M08、M10 照 v2.0 的等級
    return J.World.mapCoef(lv);
  };

  /** 答對後：升級、補滿、提示 */
  G.afterReward = function (levels) {
    G.refreshHud();
    if (levels > 0) {
      J.Character.onLevelUp(G.state, G.data);
      G.jingle('levelup', null, 'levelup');
      J.UI.banner('等級提升！現在是 ' + G.state.player.level + ' 級');
      var unlock = (G.data.jobRules && G.data.jobRules.unlock_level) || 10;
      // v1.0：只有見習冒險者升到 10 級時提示（轉職後職業等級從 1 開始，再升到 10 級不用再提示）
      if (G.state.player.job === 'novice' && G.state.player.level >= unlock && G.state.player.level - levels < unlock) J.UI.toast(G.jobUnlockText(), 5000);
      G.refreshHud();
    }
  };

  // ---------------------------------------------------------------- 地圖
  G.onMapReady = function (scene) {
    G.mapScene = scene;
    G.applyView();   // v1.4 直放：依這張地圖的高度決定畫面加高多少
    G.mapReadyCount = (G.mapReadyCount || 0) + 1;   // v0.9.5 慈護宮轉職：等轉職後重新開始的場景好了再放光芒
    // v0.9.5 從別張地圖「走進來」才算進廟（轉職換走路圖時同一張地圖重新開始，不再介紹一次）
    var enteredMap = G.lastReadyMap !== scene.mapId;
    G.lastReadyMap = scene.mapId;
    G.mapChanging = 0;
    if (G.pendingChange) { var pc = G.pendingChange; G.pendingChange = null; setTimeout(function () { G.changeMap(pc[0], pc[1], pc[2], pc[3]); }, 0); }
    if (G.pendingLevelUp > 0) { var plv = G.pendingLevelUp; G.pendingLevelUp = 0; setTimeout(function () { G.afterReward(plv); }, 800); }
    var st = G.state, map = scene.map;
    st.location = { map: scene.mapId, x: scene.p.tx, y: scene.p.ty };
    var firstVisit = !st.visited[scene.mapId];   // v0.9.6 這份存檔第一次來這張地圖（慈護宮介紹只播一次）
    st.visited[scene.mapId] = true;
    // v3.0（70 號 8.3【建議】）見習 Lv31 以上第一次進神木森林：精靈族長提醒「到宮廟或府城公會轉職」（D_SOUTH_JOB_HINT）
    if (firstVisit && scene.mapId === 'M04' && st.player.job === 'novice' && st.player.level >= 31 && (G.data.dialogs || {}).D_SOUTH_JOB_HINT) { G.southJobHint = (G.southJobHint || 0) + 1; setTimeout(function () { if (G.mapScene === scene && !G.blocked()) G.say('D_SOUTH_JOB_HINT', []); }, 1200); }
    if (map.inn) {
      var w = function (x, y) { return scene.walkable(x, y); };
      var spot = w(map.inn.x, map.inn.y + 1) ? { c: map.inn.x, r: map.inn.y + 1 } : J.Pathfind.nearestWalkable(w, scene.size.w, scene.size.h, { c: map.inn.x, r: map.inn.y }, null);
      if (spot) J.Character.setInn(st, scene.mapId, spot.c, spot.r);
    }
    // v0.9.3 地名＋建議等級「擎天草原 Lv1–4」。v0.9.6（47 號 B06）同一張地圖重新開始（轉職換走路圖）不再跳地名，免得蓋住轉職的光芒
    if (enteredMap) J.HUD.mapBanner(J.MapInfo.nameWithLevel(map, scene.mapId));
    G.bgm(J.MapInfo.bgmFor(map));
    if (J.Daily && J.Daily.setMap) J.Daily.setMap(G.state && G.state.daily, scene.mapId);   // v2.0 新經濟（67 號第二節第 8 項）：每日小任務的金幣跟著目前所在區
    if (J.Minimap) J.Minimap.attach(G, scene);
    G.refreshHud();
    G.save();
    // v0.9.5 進廟（MT1：有神像的室內地圖）時，廟公介紹慈護宮
    // （場景物件換地圖時會重用：要確認 0.5 秒後還在同一張地圖、沒有正在換圖）
    // v0.9.6（47 號觀察 1、CTO）每份存檔只在第一次進廟時介紹；之後只有地名橫幅，要聽介紹可以面對正殿裡的廟公說話
    if (map.type === 'interior' && map.statue && enteredMap && firstVisit && !G.pendingIntro) {
      var introMap = scene.mapId;
      setTimeout(function () { if (G.mapScene === scene && scene.mapId === introMap && !scene.transitioning && !G.mapChanging && !G.blocked()) G.templeIntro(scene); }, 500);
    }
    // v1.4.1（63 號第七節第 4 點）：還沒轉職、見習 Lv17 以上走進石門水庫（M15）時，旁白多一句「要轉職的話，可以搭車去慈護宮、行天宮或指南宮」（D_TY_JOB_HINT）。
    //   每次開遊戲最多說一次（只記在 G.tyJobHintShown，不寫進存檔、不改存檔格式）；那時候有別的對話、視窗或戰鬥就這次不說，下次走進來再說
    if (enteredMap && scene.mapId === 'M15' && !G.tyJobHintShown && (G.data.dialogs || {}).D_TY_JOB_HINT && st.player.level >= 17 && J.Character.needsJobHint(st, G.data)) {
      setTimeout(function () {
        if (G.mapScene !== scene || scene.mapId !== 'M15' || scene.transitioning || G.mapChanging || G.blocked() || (J.UI.isOpen && J.UI.isOpen()) || G.tyJobHintShown) return;
        G.tyJobHintShown = true;
        G.say('D_TY_JOB_HINT', [{ who: 'narrator', text: '要轉職的話，可以搭車去慈護宮、行天宮或指南宮。' }]);
      }, 700);
    }
    if (enteredMap) G.autoAccept(scene);   // v4.2（K7）第一次進 M40：五燈試煉的 5 個頭目委託一起接下
    // v4.2 第 4c 批：第一次進 M42／M43 自動開始 Q_POST_1／Q_POST_2（trigger.enter；定案 #7、#42）
    var enterEvent = enteredMap ? G.enterEvents(scene) : null;
    // v4.2 第 4c 批（裁定 K11）：見習已出師、還沒轉職的孩子走進 M42 → 霧仔說 D_EAST_JOB_HINT。照 D_TY_JOB_HINT：每次開遊戲最多說一次
    //   （只記在 G.eastJobHintShown，不寫存檔）；接在 Q_POST_1 的開場後面；那時候有別的對話、視窗就這次不說，下次走進來再說
    if (enteredMap && scene.mapId === 'M42' && !G.eastJobHintShown && (G.data.dialogs || {}).D_EAST_JOB_HINT && J.Character.needsJobHint(st, G.data)) {
      (enterEvent || Promise.resolve()).then(function () {
        setTimeout(function () {
          if (G.mapScene !== scene || scene.mapId !== 'M42' || scene.transitioning || G.mapChanging || G.blocked() || (J.UI.isOpen && J.UI.isOpen()) || G.eastJobHintShown) return;
          G.eastJobHintShown = true;
          G.say('D_EAST_JOB_HINT', []);
        }, 700);
      });
    }
    var migrateV3Done = null;   // v1.0 升級說明播完的時間點（第一章說明要接在它後面，不會兩段對話同時跳出來）
    if (G.pendingMigrate) {
      var mg = G.pendingMigrate; G.pendingMigrate = null;
      G.migrateShown = mg;   // 測試用
      migrateV3Done = new Promise(function (res) {
        setTimeout(function () {
          G.say('D_MIGRATE_V3', [{ who: 'narrator', text: '勇者大冒險更新了！頭目有三條血，打完一條會變身、體力回滿。' }]).then(function () {
            if (mg.robe) return G.say(mg.robe.refund ? 'D_MIGRATE_ROBE_NOVICE' : 'D_MIGRATE_ROBE', [{ who: 'narrator', text: '法袍已經換成同樣價錢的防具。' }]);
          }).then(function () {
            if (G.state) { delete G.state.migratedV3; G.migrateDone = true; G.save(); }   // 看完了才清掉
          }).then(res, res);
        }, 500);
      });
    }
    if (G.pendingMigrateCh1) {
      var mc = G.pendingMigrateCh1; G.pendingMigrateCh1 = null;
      G.migrateCh1Shown = mc;   // 測試用
      migrateV3Done = (migrateV3Done || new Promise(function (res) { setTimeout(res, 500); })).then(function () {   // v1.3：記下來，台北章的說明接在後面
        return G.say('D_MIGRATE_CH1', [{ who: 'narrator', text: '金包里附近多了新的地方：竹子湖、基隆港、金瓜石！' }]);
      }).then(function () {
        if (G.state) { delete G.state.migratedCh1; G.migrateCh1Done = true; G.save(); }   // 看完了才清掉
      });
    }
    // v1.3 台北章（62 號 5.1 第 5 點）：紅樹林搬到北投旁邊的說明（接在前面的升級說明後面，不會兩段同時跳出來）
    if (G.pendingMigrateCh3) {
      var mc3 = G.pendingMigrateCh3; G.pendingMigrateCh3 = null;
      G.migrateCh3Shown = mc3;   // 測試用
      migrateV3Done = (migrateV3Done || new Promise(function (res) { setTimeout(res, 500); })).then(function () {   // v2.0：記下來，新經濟的說明接在後面
        return G.say('D_MIGRATE_CH3', [{ who: 'narrator', text: '紅樹林搬到台北北投的旁邊了！以後也可以從北投走過去。' }]);
      }).then(function () {
        if (G.state) { delete G.state.migratedCh3; G.migrateCh3Done = true; G.save(); }   // 看完了才清掉
      });
    }
    // v2.0 新經濟（67 號 5.2）：經驗值換算、物價調整的說明（接在前面的升級說明後面，不會兩段同時跳出來）
    if (G.pendingMigrateEcon) {
      var me = G.pendingMigrateEcon; G.pendingMigrateEcon = null;
      G.migrateEconShown = me;   // 測試用
      migrateV3Done = (migrateV3Done || new Promise(function (res) { setTimeout(res, 500); })).then(function () {   // v3.0：南部的說明接在後面
        return G.say('D_MIGRATE_ECON', [{ who: 'narrator', text: "勇者大冒險更新了！你的等級和能力都沒有變。" }]);
      }).then(function () {
        if (G.state) { delete G.state.migratedEcon; G.migrateEconDone = true; G.save(); }   // 看完了才清掉
      });
    }
    // v3.0 南部（70 號 5.1 第 6 點）：舊存檔改過南部（舊南部旗標、補記去過、補發碎片、點燈）→ 旁白 D_MIGRATE_SOUTH 一次（接在前面的說明後面；看完才清）
    if (G.pendingMigrateSouth) {
      var msx = G.pendingMigrateSouth; G.pendingMigrateSouth = null;
      G.migrateSouthShown = msx;   // 測試用
      (migrateV3Done || new Promise(function (res) { setTimeout(res, 500); })).then(function () {
        return G.say('D_MIGRATE_SOUTH', [{ who: 'narrator', text: '嘉義、台南和高雄的地方變了！以前去過的地方照樣能去。' }]);
      }).then(function () { if (G.state) { delete G.state.migratedSouth; G.migrateSouthDone = true; G.save(); } });
    }
    if (G.pendingTrialQuit && G.pendingTrialQuit.length) {
      var quit = G.pendingTrialQuit; G.pendingTrialQuit = null;
      var PET = ((G.data.jobRules || {}).trial_dialogs || {}).pet || {};
      setTimeout(function () { G.say(PET.quit || 'D_TRIAL_QUIT_PET', [{ who: 'pet', text: '上次小考中途離開，也算考一次喔。明天再一起加油！' }]); }, 600);
      G.trialQuitShown = quit;   // 測試用
    }
    // v4.2 打贏佛格後結局沒看完就關掉網頁（Q_END_1 完成、還沒 ending_done）→ 從 F1 接著播（大結局腳本 2.2；N-END-4）
    if (!G.inEnding && !G.endingResumeQueued && J.Ending && J.EndingRules && J.EndingRules.needsResume(st, G.data.quests)) { G.endingResumeQueued = true; J.Ending.resumeWhenReady(G); }
    if (G.pendingIntro) {
      G.pendingIntro = false;
      setTimeout(function () { G.say('D_INTRO', [{ who: 'pet', text: '我是番薯仔！我們一起把光找回來吧！' }]).then(function () { J.UI.toast('找頭上有「！」的人說話吧！', 4000); }); }, 400);
    }
  };

  G.changeMap = function (to, x, y, facing) {
    if (!G.data.maps[to]) { console.warn('[地圖] 不存在：' + to); return; }
    J.UI.closePassMove();   // v0.9.3 開著放大地圖走到出口：換地圖前把舊地圖關掉
    G.state.location = { map: to, x: x, y: y };
    G.save();
    var sc = G.mapScene;
    // 上一次換地圖還沒完成（場景重新開始、圖檔還在載入）：等它好了（onMapReady）再換，避免同一張圖被兩個載入器同時載入
    if (G.mapChanging && Date.now() - G.mapChanging < 20000) { G.pendingChange = [to, x, y, facing]; return; }
    if (sc && sc.load && sc.load.isLoading && sc.load.isLoading()) { G.pendingChange = [to, x, y, facing]; return; }
    G.mapChanging = Date.now();
    sc.scene.restart({ mapId: to, x: x, y: y, facing: facing });
  };

  // ---------------------------------------------------------------- 鍵盤與方向
  G.bindKeys = function () {
    var MAP = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', w: 'up', s: 'down', a: 'left', d: 'right', W: 'up', S: 'down', A: 'left', D: 'right' };
    window.addEventListener('keydown', function (e) {
      var tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      // v0.9.3 放大地圖（passMove 視窗）開著時方向鍵照樣能走；其他視窗開著時不動
      if (J.UI.blocksMove()) return;
      if (MAP[e.key]) { G.setHeld(MAP[e.key], true); e.preventDefault(); }
      else if (J.UI.isOpen()) return;
      else if (G.isActionKey(e.key, tag)) {
        if (G.mapScene && G.state) { e.preventDefault(); G.mapScene.actionKey(); }
      }
    });
    window.addEventListener('keyup', function (e) { if (MAP[e.key]) G.setHeld(MAP[e.key], false); });
    window.addEventListener('blur', function () { G.held = {}; G.heldOrder = []; });
  };
  /**
   * v0.9.6（47 號 B01）哪些按鍵是「對話、調查」：Z 一律是（不管焦點停在哪個按鈕上）；
   * 空白鍵、Enter 在焦點停在按鈕上時讓給那個按鈕（用鍵盤 Tab 到按鈕的人要能按它），其他時候也是對話。
   * 用滑鼠點過的 HUD 按鈕會自動失去焦點（hud.js、dom.js），所以空白鍵、Enter 不會再重新打開背包。
   */
  G.isActionKey = function (key, tag) {
    if (key === 'z' || key === 'Z') return true;
    return (key === ' ' || key === 'Enter') && tag !== 'BUTTON';
  };
  G.setHeld = function (d, on) {
    G.held[d] = on;
    G.heldOrder = G.heldOrder.filter(function (x) { return x !== d; });
    if (on) G.heldOrder.push(d);
  };
  /**
   * 現在要往哪裡走：搖桿優先（8 方向）；鍵盤只按一個鍵＝那個方向，
   * v1.0.6 同時按住一個垂直鍵和一個水平鍵＝斜走（例如 ↑＋→、W＋D；規則在 systems/move8.js）
   */
  G.heldDir = function () {
    if (G.inEnding) return null;   // v4.2 大結局：主角自動走，方向鍵、搖桿不接手
    if (G.joy.dir) return G.joy.dir;
    return J.Move8.heldDir(G.held, G.heldOrder);
  };
  /** 移動速度倍率：搖桿推越遠走越快（0.7～1.25 倍）；鍵盤、點擊是 1 倍 */
  G.moveSpeed = function () {
    if (!G.joy.dir) return 1;
    return 0.55 + 0.7 * Math.max(0, Math.min(1, G.joy.force));
  };

  // ---------------------------------------------------------------- NPC 與委託
  /** v1.3（62 號 4.5）JOB_RULES.places 裡 kind: 'npc' 的轉職地點（行天宮、指南宮的志工；不含職業公會）→ 地點；不是就 null */
  function jobPlaceFor(npcId) {
    var R = G.data.jobRules || {}, gid = R.change_npc || 'guild';
    return (R.places || []).filter(function (p) { return p && p.kind === 'npc' && p.npc === npcId && p.npc !== gid; })[0] || null;
  }
  G.jobPlaceFor = jobPlaceFor;   // 測試用
  function npcRole(npc, map) {
    if (npc.virtual) return { role: 'inn', info: map.inn };
    if (map.inn && map.inn.npc === npc.id) return { role: 'inn', info: map.inn };
    if (map.shop && map.shop.npc === npc.id) return { role: 'shop', info: map.shop };
    var ex = (map.extra_shops || []).filter(function (s) { return s.npc === npc.id; })[0];
    if (ex) return { role: 'shop', info: ex };
    if (npc.id === ((G.data.jobRules && G.data.jobRules.change_npc) || 'guild')) return { role: 'guild' };
    var jp = jobPlaceFor(npc.id);   // v1.3 行天宮、指南宮的志工阿伯
    if (jp) return { role: 'jobplace', place: jp.id };
    if (npc.role === 'travel' || npc.travel) return { role: 'travel' };
    return { role: 'quest' };
  }
  function questIds(npc) { return npc.quests && npc.quests.length ? npc.quests : (npc.quest ? [npc.quest] : []); }

  /** NPC 頭上的記號：'bang'（有新委託）、'ready'（可以回報）、null */
  G.npcMarker = function (npc) {
    var m = questMarker(npc);
    // v1.3.1 可以挑錯的阿伯（收集到諺語、還沒答對、沒有委託要處理、不是旅店商店）：藍色「?」
    if (m || npc.virtual || !J.Proverbs || !G.mapScene || npcRole(npc, G.mapScene.map).role !== 'quest') return m;
    var f = J.QuestLog.forNpc(G.state, G.data.quests, npc.id, questIds(npc), G.testModeOn());   // v4.2.10 T1b 測試模式：前置沒做完的委託也算可接
    if (f && (f.status === 'available' || f.status === 'active')) return null;
    return J.Proverbs.quizFor(G.state, npc.id, G.mapScene.mapId, window.PROVERB_QUIZ) ? 'proverb' : null;
  };
  function questMarker(npc) {
    if (npc.virtual) return null;
    var f = J.QuestLog.forNpc(G.state, G.data.quests, npc.id, questIds(npc), G.testModeOn());   // v4.2.10 T1b 測試模式：頭頂、小地圖的「！」也顯示前置沒做完的委託
    if (!f) return null;
    if (f.status === 'available') return 'bang';
    var q = G.data.quests[f.id];
    if (J.QuestLog.canComplete(G.state, G.data.quests, f.id, G.data)) return 'ready';
    if ((q.kind || 'help') === 'help') return 'bang';
    return null;
  };

  /**
   * v0.9.5（老闆 2026-10-11）：金包里慈護宮正殿（MT1）的媽祖神像也能轉職——和職業公會同一套流程（J.Menus.guild）、同樣的等級條件，
   * 轉職時加上祝福光芒（MapScene.blessFx）。職業公會先保留（等老闆決定）。
   */
  G.shrineJob = function (scene) {
    if (G.blocked()) return;
    G.shrineLog = (G.shrineLog || 0) + 1;   // 測試用
    G.jobPlace('temple');
  };

  /**
   * v1.0 第一批（48 號 1.5、2.4、第 4 節；35 號第十二節）：慈護宮神像（temple，廟公）、府城職業公會（guild，公會導師）規則一樣。
   * 見習還不到 10 級、也沒有以前當過的職業 → locked 台詞。其他 → 轉職清單：
   *   換回以前當過的（back）：D_JOB_BACK → 換；小考通過過的（change）：D_JOB_LV1 → 換；
   *   立志小考（trial）：今天考過沒通過 → D_TRIAL_AGAIN；剩不到 15 分鐘 → 提醒；可以考 → D_TRIAL_INTRO → 20 題 →
   *     通過：D_TRIAL_PASS → D_JOB_LV1 → 轉職（光芒、換裝、存檔；慈護宮再播 D_TEMPLE_BLESS、D_TEMPLE_JOB_DONE）；
   *     沒通過：D_TRIAL_FAIL → 結果畫面（答錯的單元）→ D_TRIAL_FAIL_PET。
   */
  G.jobPlace = function (place) {
    if (G.blocked()) return Promise.resolve();
    var st = G.state, R = G.data.jobRules || {}, TD = (R.trial_dialogs || {})[place] || {}, PET = (R.trial_dialogs || {}).pet || {};
    var need = (R.master_level && R.master_level.novice) || R.unlock_level || 10;
    var held = Object.keys(st.player.jobs || {}).some(function (j) { return j !== st.player.job; });
    G.jobPlaceLog = (G.jobPlaceLog || []).concat([place]);   // 測試用
    if (J.JobTrial.noviceLevel(st) < need && !held) {
      return G.say(TD.locked || (place === 'guild' ? 'D_GUILD_IDLE' : 'D_TEMPLE_LOCKED'), [{ who: place === 'guild' ? 'guild' : place === 'temple' ? 'temple_keeper' : G.placeWho(place), text: '見習冒險者到 ' + need + ' 級，就能來考立志小考喔。' }]);
    }
    // v1.1（59 號 7.1 節）見習還沒拿到英語之光（第一章章末頭目還沒打）：慈護宮多提醒一句，不擋轉職；府城公會不加
    var hintCh1 = place === 'temple' && st.player.job === 'novice' && !(st.lights && st.lights['英語']);
    if (hintCh1) G.templeHintLog = (G.templeHintLog || 0) + 1;   // 測試用
    var intro = place === 'guild' ? G.say(R.dialog_open || 'D_GUILD_JOB', [])
      : hintCh1 ? G.say('D_TEMPLE_HINT_CH1', [{ who: 'temple_keeper', text: '換了職業，等級會從 1 開始。' }, { who: 'temple_keeper', text: '也可以先讓漁港的大章魚清醒，再回來換職業喔。' }]) : Promise.resolve();   // 備用文字和 dialogs.js 的 D_TEMPLE_HINT_CH1 一致（用「清醒」）
    return intro.then(function () {
      J.Menus.guild(G, { place: place, title: place === 'guild' ? '⚔️ 職業公會' : place === 'temple' ? '✨ 慈護宮・轉職' : '✨ ' + G.placeName(place) + '・轉職', label: place === 'guild' ? '職業公會' : place === 'temple' ? '慈護宮轉職' : G.placeName(place) + '轉職',
        shrine: place === 'temple' && !!(G.mapScene && G.mapScene.map && J.MapInfo.shrineSpots(G.mapScene.map).length),   // v4.2.9 A2：在神像前開的清單，版面讓出神像（menus.js）
        onPick: function (jobId, kind) { G.jobPick(place, jobId, kind); } });
    });
  };

  /** v1.3（62 號 4.5）轉職地點的主持人（台詞的說話者）：公會導師、慈護宮廟公、宮廟志工阿伯 */
  G.placeWho = function (place) {
    if (place === 'guild') return 'guild';
    if (place === 'temple') return 'temple_keeper';
    var p = ((G.data.jobRules || {}).places || []).filter(function (x) { return x.id === place; })[0];
    return (p && p.npc) || 'temple_keeper';
  };
  /** 轉職地點的名字（選單標題「✨ 行天宮・轉職」） */
  G.placeName = function (place) {
    if (place === 'temple') return '慈護宮';
    var p = ((G.data.jobRules || {}).places || []).filter(function (x) { return x.id === place; })[0];
    return (p && p.name) || '轉職';
  };
  /**
   * v1.3（62 號 4.5）和行天宮、指南宮的志工阿伯說話：這次遊玩第一次先介紹宮廟（intro_place，只用 S32、S35 的事實），
   * 再走和慈護宮一樣的轉職流程（G.jobPlace）。不畫神像、不讓神明說話、不點香、不擲筊、不收費。
   */
  G.templeVolunteer = function (npc, place) {
    if (G.blocked()) return Promise.resolve();
    var TD = (((G.data.jobRules || {}).trial_dialogs) || {})[place] || {};
    G.placeIntroSeen = G.placeIntroSeen || {};
    var first = !G.placeIntroSeen[place];
    G.placeIntroSeen[place] = true;
    G.templeVolunteerLog = (G.templeVolunteerLog || []).concat([place]);   // 測試用
    // v2.0（69 號 5.1）opensTier：第一次和鎮瀾宮志工說話就開放中級職業（存檔 state.tierOpen；介紹宮廟後旁白 D_INTER_OPEN）
    var plc = (((G.data.jobRules || {}).places) || []).filter(function (x) { return x.id === place; })[0] || {};
    var opens = plc.opensTier && !(G.state.tierOpen && G.state.tierOpen[plc.opensTier]) ? plc.opensTier : null;
    if (opens) { G.state.tierOpen = G.state.tierOpen || {}; G.state.tierOpen[opens] = true; G.tierOpenLog = (G.tierOpenLog || []).concat([opens]); G.save(); }
    return (first || opens ? G.say(TD.intro_place || npc.dialog, []) : Promise.resolve()).then(function () {
      if (opens === 'adv') return G.say('D_ADV_OPEN', [{ who: 'narrator', text: '你到過鹿耳門聖母廟了！高級職業開放了！' }, { who: 'narrator', text: '把需要的中級職業都練到 50 級，就可以在這裡和佛光山挑戰。' }]);   // v3.0（70 號 2.7）鹿耳門聖母廟；v4.2.5 高級職業上線
      if (opens) return G.say('D_INTER_OPEN', [{ who: 'narrator', text: '從現在起，在任何一間宮廟都可以挑戰中級職業了！' }]);
    }).then(function () { return G.jobPlace(place); });
  };

  /**
   * v2.1 中級職業（2 轉）的台詞：trial_dialogs 裡有「○○2」（例：intro2＝D_TRIAL2_INTRO_TEMPLE，劇本組 dialogs_trial2.js）就換成 2 轉的，沒有就照 1 轉的；
   * 開場 intro 沒有 2 轉台詞時是 null（jobPick 改說華語備用句，不念 1 轉的「答對 16 題」）
   */
  G.trial2 = function (o) {
    var r = {};
    Object.keys(o || {}).forEach(function (k) { if (!/2$/.test(k)) r[k] = o[k + '2'] || o[k]; });
    r.intro = (o || {}).intro2 || null;
    return r;
  };

  /**
   * v4.2.5 高級職業（3 轉）的台詞：trial_dialogs 裡有「○○3」就用；沒有就退到 2 轉的「○○2」，再沒有照 1 轉的（和 G.trial2 同一種退法）。
   * 開場 intro 只認 intro3（2 轉開場寫的是「答對 18 題」，不能借）；沒有時是 null（jobPick 改說華語備用句）
   */
  G.trial3 = function (o) {
    var r = {};
    Object.keys(o || {}).forEach(function (k) { if (!/[23]$/.test(k)) r[k] = o[k + '3'] || o[k + '2'] || o[k]; });
    r.intro = (o || {}).intro3 || null;
    return r;
  };

  /** 轉職清單上按了某個職業 */
  G.jobPick = function (place, jobId, kind) {
    var st = G.state, D = G.data, R = D.jobRules || {}, TD = (R.trial_dialogs || {})[place] || {}, PET = (R.trial_dialogs || {}).pet || {};
    var who = place === 'guild' ? 'guild' : place === 'temple' ? 'temple_keeper' : G.placeWho(place), name = D.jobs[jobId].name;
    var tier = D.jobs[jobId].tier;
    // v4.2.5（26 號 3.3）高級職業第一次只在南部 2 間轉：別的地點不考、不轉（清單上按鈕已經是灰的，這裡再擋一次）
    //   第 5 輪（老闆「可在任何宮廟換」）：只有 back（以前當過＋通過過小考，placeAllows 傳 state 才會檢查）放行；change、trial 照舊擋
    if (J.Character.placeAllows && !J.Character.placeAllows(D, place, jobId, kind === 'back' ? st : null)) return G.say(null, [{ who: who, text: '高級職業第一次要到鹿耳門聖母廟或佛光山才能轉喔。當過以後，任何宮廟都能換回去。' }]);
    if (D.jobs[jobId].tier === 'inter') { TD = G.trial2(TD); PET = G.trial2(PET); }   // v2.1：2 轉台詞（有就用，沒有照 1 轉；開場另有備用句）
    if (tier === 'adv') { TD = G.trial3(TD); PET = G.trial3(PET); }     // v4.2.5：3 轉台詞（有就用，沒有退 2 轉、再退 1 轉；開場另有備用句）
    if (kind === 'back') return G.say(TD.back, [{ who: who, text: '以前當過「' + name + '」，免費換回去！' }]).then(function () { return G.doJobChange(place, jobId); });
    if (kind === 'change') return G.say(TD.lv1, [{ who: who, text: '換了職業，等級會從 1 開始，能力有保底，不用擔心。' }]).then(function () { return G.doJobChange(place, jobId); });
    var c = J.JobTrial.canStart(st, jobId, D, Date.now());
    if (!c.ok) {
      if (c.reason === 'today') return G.say(TD.again, [{ who: who, text: '今天已經考過了，明天再來喔！' }]);
      if (c.reason === 'time') return G.say(null, [{ who: 'pet', text: '今天只剩 ' + c.minutes + ' 分鐘，考不完的。明天精神飽滿再來考吧！' }]);
      return Promise.resolve();
    }
    // v2.1（69 號 5.2）中級職業＝2 轉：20 題答對 18 題、時間 50%、2–3 星、三上加三下。宮廟的開場台詞寫的是 1 轉的「16 題」：
    //   劇本組的 2 轉開場（trial_dialogs 的 intro2，G.trial2 已經換進 TD.intro）有就用；沒有（TD.intro＝null）才說下面的備用句（只有華語）
    var TR2 = D.jobs[jobId].tier === 'inter' ? J.JobTrial.rules(D, jobId) : null;
    //   v4.2.5 高級＝3 轉：20 題答對 16 題、時間 25%、3–4 星、全範圍。劇本組還沒寫 3 轉開場（intro3）：先說下面的華語備用句（待老闆試聽清單見變更說明）
    var TR3 = tier === 'adv' ? J.JobTrial.rules(D, jobId) : null;
    //   備用句＝劇本組 D_TRIAL2_INTRO_* 的華語（2026-11-01 dialogs_trial2.js；台詞 id 缺了說的話也一樣）
    var say3 = TR3 ? function () {
      return G.say(TD.intro, [{ who: who, text: '想當高級職業，要通過最難的立志小考喔。' }, { who: who, text: '總共 20 題，五科每科 4 題，答對 ' + TR3.pass + ' 題才過關。' },
        { who: who, text: '題目最難，每題的時間也最短喔。' }, { who: who, text: '題目會念給你聽，念完才開始算時間。' }, { who: who, text: '提示和卡片不能用；中途離開也算考一次。' },
        { who: 'pet', text: '題目有 3 顆星和 4 顆星，三上、三下都有。沒過也沒關係，一起加油！' }]);
    } : null;
    var intro = TR2 ? G.say(TD.intro, [{ who: who, text: '想當中級職業，也要先考立志小考喔。' }, { who: who, text: '總共 20 題，五科每科 4 題，答對 ' + TR2.pass + ' 題才過關。' },
      { who: who, text: '題目比較難，每題的時間也比較短喔。' }, { who: who, text: '題目會念給你聽，念完才開始算時間。' }, { who: who, text: '提示和卡片不能用；中途離開也算考一次。' },
      { who: 'pet', text: '題目有 2 顆星和 3 顆星，三上、三下都有。一起加油！' }])
      : say3 ? say3() : G.say(TD.intro, [{ who: who, text: '立志小考有 20 題，答對 16 題就通過。' }]);
    return intro.then(function () {
      return J.TrialUI.run(G, jobId, place);
    }).then(function (res) {
      G.lastTrial = res;   // 測試用
      if (!res) { J.UI.toast('題目還在準備中，先去冒險吧！'); return; }
      if (res.pass) {
        return G.say(TD.pass, [{ who: who, text: '恭喜你，立志小考過關了！' }])
          .then(function () { return G.say(TD.lv1, [{ who: who, text: '換了職業，等級會從 1 開始，能力有保底，不用擔心。' }]); })
          .then(function () { return G.doJobChange(place, jobId); });
      }
      if (G.testModeOn()) return G.say(null, [{ who: who, text: '這次還沒過。（測試模式：不限次數，可以馬上再考一次。）' }]);   // v4.2.10 T1：測試模式不說「明天再來」
      return G.say(TD.fail, [{ who: who, text: '這次還沒過，沒關係。明天可以再來考。' }])
        .then(function () { return G.say(PET.fail || 'D_TRIAL_FAIL_PET', [{ who: 'pet', text: '我們去做委託、開寶箱多練習，明天再來！' }]); });
    });
  };

  /** 轉職：換職業（自動換裝）→ 換主角圖 → 光芒 → 慈護宮的祝福台詞；回傳 Promise */
  G.doJobChange = function (place, jobId) {
    var st = G.state, D = G.data, R = D.jobRules || {};
    if (J.Character.placeAllows && !J.Character.placeAllows(D, place, jobId, st)) return Promise.resolve({ ok: false, reason: 'place' });   // v4.2.5 高級第一次只在南部 2 間；第 5 輪：當過＋通過過小考＝任何宮廟都能換回去
    var r = J.Character.changeJob(st, jobId, D);
    if (!r.ok) return Promise.resolve(r);
    // v4.2.5 AC 轉職人數：新職業的轉數 r → 1..r 沒送過的都送（非同步、不擋轉職；localStorage 不能用就不送）
    if (J.Counter) { try { J.Counter.reportJobChange(window.localStorage, jobId, D.jobs).then(function (x) { G.tierReport = x; }); } catch (e) { G.tierReport = 'skipped'; } }
    J.Audio.play('levelup');
    J.UI.toast('轉職成「' + D.jobs[jobId].name + '」了！' + (r.back ? '（等級 ' + st.player.level + '）' : '等級從 1 開始。'), 4000);
    if (r.gear && r.gear.on.length) setTimeout(function () { J.UI.toast('換上了' + r.gear.on.map(function (id) { return (D.items[id] || {}).name || id; }).join('、') + '！', 3500); }, 600);
    G.lastJobChange = { job: jobId, back: r.back, gear: r.gear, place: place };   // 測試用
    // v4.2.12 E1：轉職成功就發那個職業的轉職證書（同職業只發一次；換回以前當過的職業不重發）；提示照拿到東西的 toast 寫法
    var cert = !!(J.EndingRules && J.EndingRules.awardJobCert && J.EndingRules.awardJobCert(st, jobId, Date.now()));
    G.lastJobChange.cert = cert;
    if (cert) setTimeout(function () { J.UI.toast('拿到' + D.jobs[jobId].name + '的轉職證書！收進手帳的「證書冊」了', 4000); }, r.gear && r.gear.on.length ? 1500 : 700);
    G.onJobChanged();
    G.save();
    return new Promise(function (resolve) {
      // 轉職會重新開始地圖場景（換主角的走路圖）：等場景好了再放光芒；先讓孩子看到光芒（約 1 秒）再說話
      G.busy = true;
      var tries = 0, ready0 = G.mapReadyCount || 0;
      (function waitScene() {
        var sc = G.mapScene;
        if (((G.mapReadyCount || 0) <= ready0 || !sc || !sc.p) && tries++ < 60) { setTimeout(waitScene, 100); return; }
        if (sc && sc.blessFx && sc.p) sc.blessFx();
        setTimeout(function () {
          G.busy = false;
          var tdBless = ((R.trial_dialogs || {})[place] || {}).bless;   // v1.3 行天宮、指南宮：志工說「這是你自己努力得來的」
          var p = place === 'temple' || tdBless ? G.say(tdBless || R.temple_bless || 'D_TEMPLE_BLESS', [{ who: 'narrator', text: '這是你自己努力得來的！' }])
            .then(function () { return G.say(R.temple_done || 'D_TEMPLE_JOB_DONE', [{ who: 'pet', text: '新職業也要五科一起加油喔！' }]); }) : Promise.resolve();
          p.then(function () { G.save(); resolve(r); });
        }, 1000);
      })();
    });
  };

  /**
   * v1.1 眺望點（59 號 2.9.4 美人山）：上方跳出一張橫幅插圖（assets/ui/<image>.png，640×360，等比例縮到畫面裡），
   * 下方播旁白（dialogs.js 的 dialog）；旁白播完插圖一起收起來。G.viewShown 測試用
   */
  G.viewpoint = function (v) {
    if (G.blocked()) return Promise.resolve();
    var file = J.Assets.art().ui[v.image];
    var h = J.UI.h, panel = h('div.win.view-panel', {}, [
      file ? h('img', { src: J.Assets.resolveUrl(file), alt: (v.label || '風景') + '：遠方山稜像一個人的側臉', width: 640, height: 360 }) : null,
      h('div.view-caption', { text: v.label || '' })
    ]);
    var handle = J.UI.open(panel, { label: (v.label || '風景') + '的插圖', escClose: false });
    G.viewShown = (G.viewShown || 0) + 1;
    if (J.Ambience) J.Ambience.viewInteract(true);   // v3.0.1（86 號 #7）觀景：BGM 壓低 10 dB
    return G.say(v.dialog, [{ who: 'narrator', text: '遠方的山稜，看起來像一個人的側臉。' }]).then(function () { handle.close(true); if (J.Ambience) J.Ambience.viewInteract(false); });
  };

  /** v0.9.5 進廟（有神像的室內地圖）時廟公介紹：D_TEMPLE_INTRO */
  G.templeIntro = function (scene) {
    var R = G.data.jobRules || {};
    G.templeIntroLog = (G.templeIntroLog || 0) + 1;   // 測試用
    return G.say(R.temple_intro || 'D_TEMPLE_INTRO', [{ who: 'narrator', text: '這裡是金包里慈護宮。' }]);
  };

  /**
   * v0.9.6（47 號 B02）旅店、商店老闆也有委託時：可以回報就先回報；其他情形（有新委託、委託進行中）讓孩子選
   * 「住宿／買賣東西」或「委託」。回傳 'service'｜'quest'｜'ask'（純判斷，node 測試用）
   */
  G.serviceChoice = function (role, f, canComplete) { return J.QuestLog.serviceChoice(role, f, canComplete); };

  /** v1.3.1 阿伯說諺語：記成收集到 → 播 D_PV_xx → 提示泡泡（收集進度、可以挑錯）；有委託要處理（f）就接著原本的對話 */
  G.proverbSay = function (pv, npc, scene, f, opts) {
    var st = G.state;
    J.Proverbs.collect(st, pv.id);
    G.save();
    G.lastProverb = pv.id;   // 測試用
    if (scene && scene.refreshMarkers) scene.refreshMarkers();   // 頭上換成藍色「?」（可以挑錯）
    return G.say(pv.dialog, []).then(function () {
      var n = J.Proverbs.progress(st, window.PROVERBS, window.PROVERB_QUIZ);
      J.UI.toast('收集到台語諺語（' + n.got + '／' + n.total + '）：冒險手帳「諺語」可以再看' + (J.Proverbs.quizOf(pv.id, window.PROVERB_QUIZ) ? '；再找阿伯說話可以玩「挑錯」' : ''), 6000);
      if (f) G.talkTo(npc, scene, Object.assign({}, opts, { proverbDone: true }));
    });
  };
  /**
   * v1.3.1 挑錯關卡：阿伯故意說錯（ask）→ 選錯的那一句（選項和一般答題一樣用 JQ.Answer.shuffleOptions 打亂；答錯再選時順序不變）
   * → 答對播 right、記成答對、第一次答對金幣 +20（每關只給一次）；答錯播 wrong（提示）再選一次；按「等一下」先離開
   */
  G.proverbQuiz = function (q, npc, scene) {
    var st = G.state, D = G.data.dialogs || {};
    var sq = J.Proverbs.quizQuestion(q, J.Answer && J.Answer.shuffleOptions, G.proverbRng || Math.random);
    G.lastProverbQuiz = { id: q.id, picks: [], options: sq.options.slice(), answer: sq.answer };   // 測試用
    function pick() {
      return J.UI.choose('阿伯說：「' + J.Proverbs.claim(q, D) + '」哪一句說錯了？', sq.options.map(function (t, i) { return { value: i, text: t }; })).then(function (v) {
        if (v === null || v === undefined) { J.UI.toast('想好了再來找阿伯挑錯吧！', 3500); return false; }
        G.lastProverbQuiz.picks.push(v);
        if (!J.Proverbs.check(sq, v)) return G.say(q.wrong, []).then(pick);
        var got = J.Proverbs.solve(st, q.id);
        G.save(); G.refreshHud();
        if (scene && scene.refreshMarkers) scene.refreshMarkers();
        return G.say(q.right, []).then(function () {
          var n = J.Proverbs.progress(st, window.PROVERBS, window.PROVERB_QUIZ);
          J.UI.banner('挑錯成功！' + (got.first ? '金幣 +' + got.gold : '') + '（' + n.solved + '／' + n.quizzes + '）');
          return true;
        });
      });
    }
    return G.say(q.ask, []).then(pick);
  };

  G.talkTo = function (npc, scene, opts) {
    if (G.blocked()) return;
    // v4.2 破關後的里長伯（大結局腳本 5.5）：沒領過的職業 → 小頒獎；勇者 → 特別版；領過 → D_END_CHIEF_IDLE（＋還沒領完時 D_END_CERT_HINT）
    if (npc.id === 'chief' && J.Ending && J.EndingRules && J.EndingRules.chiefBranch(G.state, G.data.jobs)) return J.Ending.chiefTalk(G, npc, scene);
    if (npc.ferry && npc.ferry.ids && npc.ferry.ids.length > 1 && J.FerryUI && !npc.__ferryPicked) return G.pickFerryRoute(npc, scene);   // v4.0 東部：富岡漁港售票員賣綠島、蘭嶼兩條航線
    if (npc.ferry && J.FerryUI) return J.FerryUI.interact(G, npc, scene);   // v3.0 船班（codex3）：東港碼頭售票員買票、上船
    opts = opts || {};
    var map = scene.map, st = G.state, Q = G.data.quests;
    var r = npcRole(npc, map);
    var ids = questIds(npc);
    var tmFree = G.testModeOn();   // v4.2.10 T1b 測試模式：接委託不看前置（QuestLog free）
    var f = ids.length ? J.QuestLog.forNpc(st, Q, npc.id, ids, tmFree) : null;
    // v1.3.1 台語氣象諺語：第一次和這位阿伯說話，先說諺語（記成收集到；有委託要處理就接著原本的對話）；
    //   收集到以後、他沒有委託要處理時，出挑錯關卡（阿伯故意說錯，孩子挑出錯的那一句）
    if (J.Proverbs && !opts.service && !opts.quest && !opts.proverbDone) {
      var pv = J.Proverbs.pendingFor(st, npc.id, scene.mapId, window.PROVERBS);
      var pq = !pv && r.role === 'quest' && !(f && (f.status === 'available' || f.status === 'active')) && J.Proverbs.quizFor(st, npc.id, scene.mapId, window.PROVERB_QUIZ);
      // 慈護宮廟公（Proverbs.ownFirst）：先播他原本的台詞（慈護宮介紹），同一次說話再接諺語／挑錯（2026-10-26 裁定：介紹一定優先）
      if ((pv || pq) && !f && J.Proverbs.ownFirst(npc.id)) {
        G.say(npc.dialog, [{ who: npc.id, text: '你好呀，' + st.player.name + '！' }]).then(function () { if (pv) G.proverbSay(pv, npc, scene, null, opts); else G.proverbQuiz(pq, npc, scene); });
        return;
      }
      if (pv) { G.proverbSay(pv, npc, scene, f, opts); return; }
      if (pq) { G.proverbQuiz(pq, npc, scene); return; }
    }
    // 旅店、商店老闆如果也有委託：可以回報就先回報，不然讓孩子選（v0.9.6 B02：委託沒做完也能住宿、買東西）
    if (f && r.role !== 'quest' && !opts.service) {
      var how = opts.quest ? 'quest' : G.serviceChoice(r.role, f, f.status === 'active' && J.QuestLog.canComplete(st, Q, f.id, G.data));
      if (how === 'ask') {
        var qq = Q[f.id];
        G.lastChoice = { npc: npc.id, role: r.role, quest: f.id };   // 測試用
        J.UI.choose(G.speaker(npc.id).name + '：要做什麼呢？', [
          { value: 'service', text: r.role === 'inn' ? '🛏️ 住宿' : '🛒 買賣東西', primary: true },
          { value: 'quest', text: (f.status === 'available' ? '📜 聽委託' : '📜 委託「' + qq.title + '」') }
        ]).then(function (v) {
          if (v === 'service') G.talkTo(npc, scene, { service: true });
          else if (v === 'quest') G.talkTo(npc, scene, { quest: true });
        });
        return;
      }
      if (how === 'quest') r = { role: 'quest' };
    }
    if (opts.service) f = null;
    if (r.role === 'inn') {
      // v1.1 試玩建議 S1：金幣不夠、又不能免費住（refuse）→ 不先說「歡迎…好好休息」，直接說 *_NOCOIN（台詞不會前後矛盾）
      var broke = J.Shop.innStay(st, r.info || {}).action === 'refuse';
      G.innWelcomeSkipped = broke;   // 測試用
      (broke ? Promise.resolve() : G.say(J.MapInfo.innDialog(map, npc), [{ who: npc.id, text: '歡迎！休息一下，體力就會全滿喔。' }])).then(function () { J.Menus.inn(G, scene.mapId, r.info, npc.id).then(function (ok) { if (ok === 'bath') G.innRest('♨️ 泡湯中……'); else if (ok) G.innRest().then(function () { G.say('D_INN_REST', []); }); }); });
      return;
    }
    if (r.role === 'shop') { G.say(npc.dialog, []).then(function () { J.Menus.shop(G, r.info.shop_id || 'general'); }); return; }
    if (r.role === 'travel') { G.say(npc.dialog, [{ who: npc.id, text: '要搭車去哪裡呢？' }]).then(function () { G.openWorldMap(); }); return; }
    if (r.role === 'guild') { G.jobPlace('guild'); return; }   // v1.0：和慈護宮同一套（立志小考）
    if (r.role === 'jobplace') { G.templeVolunteer(npc, r.place); return; }   // v1.3 行天宮、指南宮（同一套）
    if (f && f.status === 'active') {
      var q = Q[f.id];
      if (J.QuestLog.canComplete(st, Q, f.id, G.data)) { G.completeQuest(f.id, scene); return; }
      if ((q.kind || 'help') === 'help') {
        var p = J.QuestLog.progress(st, Q, f.id, G.data);
        J.UI.confirm('「' + q.title + '」：' + p.text + '。要繼續幫忙嗎？', '繼續幫忙', '等一下').then(function (y) { if (y) G.runHelp(f.id, npc, scene); });
        return;
      }
      // v4.2.3（老闆選 A）委託人說開始對話裡自己的最後一句台語（有字幕、有語音），下一頁旁白顯示目標與進度；沒有台語句的委託人照舊說目標
      var pg = J.QuestLog.progress(st, Q, f.id, G.data).text;
      var at = J.QuestLog.activeTalk(q, G.data.dialogs, npc.id, (q.goal ? '目標：' + q.goal + '　' : '') + '進度：' + pg);
      G.lastActiveTalk = at ? { quest: f.id, dialog: at.id, index: at.index } : null;   // 測試用
      (at ? G.say(at.id, [], at.lines) : G.say(null, [{ who: npc.id, text: q.goal || q.title }])).then(function () { J.UI.toast('進度：' + pg, 3500); });
      return;
    }
    if (f && f.status === 'available') {
      var q2 = Q[f.id];
      G.say(q2.dialog_start, [{ who: npc.id, text: q2.goal || q2.title }]).then(function () {
        J.QuestLog.accept(st, Q, f.id, tmFree);
        J.Audio.play('select');
        // v1.1 試玩建議 S7：答題委託（help）接下後馬上出題（題目框標題就是委託名稱）；不再跳「接下委託」泡泡——
        // 泡泡會排在答題後面，等委託完成才冒出來，看起來像又接了一次
        if ((q2.kind || 'help') !== 'help') J.UI.toast('接下委託：「' + q2.title + '」', 3500);
        G.lastAccepted = f.id;   // 測試用
        G.save();
        scene.refreshMarkers();
        if ((q2.kind || 'help') === 'help') G.runHelp(f.id, npc, scene);
        else if (q2.kind === 'boss') { J.UI.toast('目標：' + (q2.goal || ''), 5000); G.respawnBosses(); }
        if (q2.kind === 'hunt') G.respawnBosses();   // v3.0：打獵委託的精英（錨錨大副）接下就出現
        else if (J.QuestLog.canComplete(st, Q, f.id, G.data)) G.completeQuest(f.id, scene);
      });
      return;
    }
    var locked = J.QuestLog.firstLocked(st, Q, ids, tmFree);
    var lq = locked && Q[locked];
    G.say(lq && lq.dialog_locked ? lq.dialog_locked : npc.dialog, [{ who: npc.id, text: '你好呀，' + st.player.name + '！' }]);
  };

  /** 接到頭目委託後，讓頭目出現在地圖上（同一張圖時立刻出現） */
  G.respawnBosses = function () {
    var sc = G.mapScene;
    if (!sc || !sc.p) return;   // 地圖還在載入（create 之前）：建好時 buildMonsters 會自己放頭目
    (sc.map.spawns || []).forEach(function (s) {
      if (!((s.boss || s.elite) && s.quest)) return;   // v3.0：精英（錨錨大副）也在接委託後馬上出現
      if (sc.monsters.some(function (m) { return m.spawn === s; })) return;
      if (J.QuestLog.status(G.state, G.data.quests, s.quest) !== 'active' || (s.boss && G.state.bosses[s.monster])) return;
      var m = G.data.monsters[s.monster];
      if (!m || !sc.textures.exists(J.Assets.texKey(m.sprite))) { sc.scene.restart({ mapId: sc.mapId, x: sc.p.tx, y: sc.p.ty, facing: sc.p.facing }); return; }
      var mob = { spawn: s, mon: m, id: s.monster, idx: 99, active: false, sprite: null, tx: 0, ty: 0, moving: false, nextMove: 0, respawnAt: 0, boss: !!s.boss };
      sc.placeMonster(mob, false);
      sc.monsters.push(mob);
    });
  };

  G.completeQuest = function (id, scene) {
    var st = G.state, Q = G.data.quests, q = Q[id];
    var lvl = st.player.level;
    var r = J.QuestLog.complete(st, Q, id, G.data);
    if (!r.ok) return Promise.resolve();
    return G.questDone(id, r, scene, st.player.level - lvl);
  };

  /**
   * v1.1（59 號 4.6 ①）委託完成時要點哪幾盞燈：Q_LAMPS 五盞全點；其他多科委託（第一章章末 Q_LAMPS_3：國語、英語）
   * 只點 q.subjects 裡、這張地圖有燈的科目。修正前：任何多科委託在有燈的地圖完成，都會把五盞燈全部點亮。
   */
  G.lampsFor = function (id, q, scene) {
    if (id === 'Q_LAMPS') return ['國語', '英語', '數學', '自然', '社會'];
    if (!q || !Array.isArray(q.subjects) || !scene || !scene.map || !Array.isArray(scene.map.lamps)) return [];
    return q.subjects.filter(function (s) { return scene.map.lamps.some(function (l) { return l.subject === s; }); });
  };
  var CHAPTER_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  /** v1.1（59 號 4.6 ②）章末委託（chapter_end）完成：橫幅「第一章 完成！」＋旁白 D_CH1_END */
  G.chapterEnd = function (n) {
    J.UI.banner('第' + (CHAPTER_NUM[n] || n) + '章 完成！');
    return G.say('D_CH' + n + '_END', [{ who: 'narrator', text: '第' + (CHAPTER_NUM[n] || n) + '章完成！' }]).then(function () {
      // v1.2（61 號 4.4）還沒轉職、見習已到出師等級：章末旁白多一句「要轉職的話，可以搭車回金包里的慈護宮」（D_CH2_JOB_HINT）
      var hint = 'D_CH' + n + '_JOB_HINT';
      if ((G.data.dialogs || {})[hint] && J.Character.needsJobHint(G.state, G.data)) { G.jobHintShown = hint; return G.say(hint, []); }
    });
  };

  /** 委託完成後的共同處理：結束對話、獎勵提示、光、點燈、章末、每日任務、結局 */
  G.questDone = function (id, r, scene, levels) {
    var st = G.state, q = G.data.quests[id];
    J.Daily.record(st.daily, 'quest').forEach(function (t) { st.player.coins += t.reward; J.UI.toast('每日小任務完成：「' + t.text + '」金幣 +' + t.reward); });
    var lit = G.lampsFor(id, q, scene);
    if (lit.length) {
      lit.forEach(function (s) { st.lamps[s] = true; });
      if (scene && scene.updateLamps) scene.updateLamps();
    }
    // 章末：先記在存檔裡（看橫幅、旁白看到一半關掉也算完成這一章）
    if (q.chapter_end && !(st.chapter >= q.chapter_end)) st.chapter = q.chapter_end;
    G.save();
    return G.say(q.dialog_end, []).then(function () {
      var parts = [];
      if (r.reward.gold) parts.push('金幣 +' + r.reward.gold);
      if (r.reward.exp) parts.push('經驗值 +' + r.reward.exp);
      if (r.reward.item) parts.push('得到「' + ((G.data.items[r.reward.item] || {}).name || r.reward.item) + '」');
      G.jingle('quest_clear', null, 'chest');
      J.UI.banner('委託完成：「' + q.title + '」' + (parts.length ? '\n' + parts.join('、') : ''));
      G.afterReward(levels || 0);
      if (r.reward.light) {
        G.jingle('rare_item', null, 'lamp');
        return G.say('D_LIGHT_GET', [{ who: 'pet', text: '拿回了' + r.reward.light + '之光！' }]).then(function () { J.UI.banner('拿回了「' + r.reward.light + '之光」！'); });
      }
    }).then(function () {
      // v3.0（70 號 4.4）拿到自然、社會之光：遠方的金包里自動點燈（QuestLog.complete 已點）；Q_LE_3 霧帆號逃走的過場（q.cutscene）
      if (q.lamp_auto && r.reward.light) { if (scene && scene.updateLamps) scene.updateLamps(); return G.say('D_LAMP_AUTO', [{ who: 'narrator', text: '遠方的金包里，一盞燈亮了。' }]); }
    }).then(function () {
      if (q.cutscene && Array.isArray(q.cutscene_when) && !q.cutscene_when.every(function (k) { var rr = G.state.quests[k]; return rr && rr.status === 'done'; })) return;   // v4.0 東部：兩座島都做完才播 D_ISLANDS_DONE
      if (q.cutscene) { G.cutsceneLog = (G.cutsceneLog || []).concat([q.cutscene]); return G.say(q.cutscene, []); }   // 測試用 cutsceneLog
    }).then(function () {
      if (q.chapter_end) return G.chapterEnd(q.chapter_end);
    }).then(function () {
      if (q.log_next) J.UI.toast('下一步：' + q.log_next, 6000);
      if (scene && scene.refreshMarkers) scene.refreshMarkers();
      if (q.dialog_ending) return G.ending(q);   // v3.0（70 號 4.2）南霧將不再播結局（結局移到終章；要播的委託寫 dialog_ending）
    });
  };

  G.ending = function (q) {
    G.state.ending = true;
    G.save();
    if (G.mapScene && G.mapScene.fireworks) G.mapScene.fireworks();
    G.jingle('ending', null, 'win', 20000);
    J.UI.banner('遺忘霧散了！五盞知識燈把大家的知識都照亮了！');
    return G.say(q.dialog_ending || 'D_ENDING', []).then(function () { J.UI.toast('冒險可以繼續：解委託、開寶箱、練習五科！', 6000); });
  };

  /** 答題委託（help）：一題一題問，答完 count 題就完成。v4.2：事件委託（event）也走這裡；fixed_questions＝照順序出固定題；done(完成了沒) 可省略 */
  G.runHelp = function (id, npc, scene, done) {
    var st = G.state, Q = G.data.quests, q = Q[id];
    var fixed = Array.isArray(q.fixed_questions) && q.fixed_questions.length ? q.fixed_questions : null;
    done = done || function () {};
    var lr = q.level_range || [1, 4];
    var units = q.units || [];
    // v1.4.1（v14_畫面審查 缺陷 7）：委託可以列 skip_scene（字詞）——情境或題目裡有這些字的題不抽（例：豆干店的帳不抽「地精拿走寶石」、新竹解說員不抽「金山的圖書館」；題庫不改）
    var skip = q.skip_scene || [];
    // v2.2.1b（v20_畫面審查 缺陷 9；情境會議決議第 3 步）：J.SceneFit.helpFilter 兩層篩題——第一層＝上面的單元、難度、skip_scene＋不是寶箱題＋
    // generic／本地圖／家鄉（外地、不在奇幻地圖的奇幻題不抽）；某一科第一層少於要答的題數才退回第二層（舊規則＋不是寶箱題）。noFallback：不再落到「整科都抽」
    var helpMap = q.map || (scene && scene.mapId), fit = J.SceneFit.helpFilter(G.questions, q, helpMap);
    if (fit.fallback.length && !fixed && typeof console !== 'undefined') console.warn('[委託情境] ' + id + '：' + fit.fallback.map(function (s) { return s + ' 嚴格題池 ' + fit.pools[s].strict.length + ' 題'; }).join('、') + '，比要答的題數少，退回寬鬆（照樣不抽寶箱題）');
    var homeMemo = { q: null };   // v4.0（夜班 v3.0.1 建議②）：這一次幫忙講過家鄉題過場句的題目
    var sess = J.Session.create(st, fixed || G.questions, fixed ? q.subject : J.QuestLog.helpSubject(q, 0), fixed ? { mode: 'free', noPay: true, noFallback: true, noRecord: true, fixed: fixed } : {   // v4.2 黑熊固定題：照順序、不從題庫抽、不進報表
      mode: 'free', noPay: true,   // v2.0 新經濟（67 號第二節第 5 項）：答題不給經驗值和金幣，完成委託時一次給
      filter: fit.filter, noFallback: true   // v2.2.1b：scenefit.js（單元、難度、skip_scene 的舊規則也在裡面：SceneFit.baseFits）；noFallback＝篩完沒題不退回整科
    });
    function nextQ() {
      if (J.QuestLog.canComplete(st, Q, id, G.data)) { G.completeQuest(id, scene).then(function () { done(true); }); return; }
      var prog = (st.quests[id] || {}).progress || 0;
      var subj = J.QuestLog.helpSubject(q, prog);
      var qq = J.Session.next(sess, Date.now(), fixed ? { fixedIndex: prog } : { subject: subj });
      if (!qq) { J.UI.toast('「' + subj + '」的題目還在準備中。'); done(false); return; }
      J.Quiz.ask({
        session: sess, mode: 'help', state: st, title: q.title, subtitle: '幫忙 ' + (prog + 1) + '/' + J.QuestLog.helpCount(q) + '・' + G.speaker(npc.id).name,
        speaker: G.speaker(npc.id).name,   // 題目情境的說話者換成委託人（不改題庫）
        optionWhy: !!fixed,   // v4.2：固定題答錯時說明選的那一項為什麼不對
        sceneView: function (x) { return J.SceneFit.sceneView(x, helpMap, G.speaker(npc.id).name, q, J.DialogText); },   // v2.2.1b：generic 才換說話者；家鄉題在金包里以外先說過場句
        sceneOnce: homeMemo,   // v4.0（夜班 v3.0.1 建議②）：家鄉題過場句同一次幫忙只講一次（quiz.js 套 SceneFit.introOnce）
        onSave: function () { G.save(); },
        onRewards: function (res) { G.refreshHud(); if (res) G.afterReward(res.levelsGained); },
        onDone: function (r) {
          if (r.left) { G.save(); J.UI.toast('先休息一下，隨時可以回來繼續幫忙！'); scene.refreshMarkers(); done(false); return; }
          if (!r.correct) return;
          J.QuestLog.recordHelp(st, Q, id);
          if (Array.isArray(q.subjects) && scene.map.lamps && scene.map.lamps.some(function (l) { return l.subject === subj; })) {
            st.lamps[subj] = true;
            scene.updateLamps();
            G.jingle('lamp_lit', null, 'lamp');
            J.UI.banner(subj + '燈亮了！');
          }
          G.save();
          nextQ();
        }
      });
    }
    nextQ();
  };

  /**
   * v4.2 事件委託（kind:'event'；定案 #7、#42）：踩到觸發格、碰到回音謎門或第一件遺失物時開始。
   * 可接 → 接下；播 dialog_start；答題（固定題或題庫，同 runHelp）；答完當場完成（沒有回報委託人）。
   * opts.noQuiz：只接下＋播開場（Q_CV_2 送回遺失物不抽題，件數由 east_fx 記）。回傳 Promise<完成了沒>
   */
  G.runEvent = function (id, scene, opts) {
    var st = G.state, Q = G.data.quests, q = Q[id];
    var tmFree = G.testModeOn();   // v4.2.10 T1b 測試模式：事件點（觸發格、回音謎門、遺失物、星星）接委託不看前置；進地圖自動開始的（enterEvents）只在照常可接時才會呼叫到這裡
    var s0 = q ? J.QuestLog.status(st, Q, id, tmFree) : 'locked';
    if (s0 !== 'available' && s0 !== 'active') return Promise.resolve(false);
    if (s0 === 'available') { J.QuestLog.accept(st, Q, id, tmFree); G.lastAccepted = id; G.save(); if (scene && scene.refreshMarkers) scene.refreshMarkers(); }
    G.eventLog = (G.eventLog || []).concat([id]);   // 測試用
    if (opts && opts.noQuiz && s0 === 'active') return Promise.resolve(true);
    return G.say(q.dialog_start, [{ who: q.giver, text: q.goal || q.title }]).then(function () {
      if (opts && opts.noQuiz) return true;
      return new Promise(function (resolve) { G.runHelp(id, { id: q.giver }, scene, resolve); });
    });
  };
  /** v4.2 事件委託的觸發格（quests.js trigger.cells；trigger.requires 例如 item:dawn_compass）：踩到就停下來開始。回傳 true＝接手了 */
  G.eventAt = function (scene, x, y) {
    if (!G.state || !G.data || G.blocked()) return false;
    var st = G.state, Q = G.data.quests || {};
    var id = Object.keys(Q).filter(function (k) {
      var q = Q[k], t = q.trigger;
      if (q.kind !== 'event' || !t || t.map !== scene.mapId || !Array.isArray(t.cells)) return false;
      if (!t.cells.some(function (c) { return c[0] === x && c[1] === y; })) return false;
      var s = J.QuestLog.status(st, Q, k, G.testModeOn());   // v4.2.10 T1b 測試模式：前置委託、trigger.requires（例如 item:dawn_compass）都不擋
      if (s !== 'available' && s !== 'active') return false;
      return !t.requires || G.testModeOn() || !J.EastFields || J.EastFields.requirementMet(t.requires, st, {});
    })[0];
    if (!id) return false;
    G.runEvent(id, scene);
    return true;
  };
  /**
   * v4.2 第 4c 批：trigger.enter 的事件委託（Q_POST_1 進 M42、Q_POST_2 進 M43）：可接時走進那張地圖就接下、播 dialog_start（不答題）。
   * 回傳 Promise（播完）；沒有要開始的 → null。0.7 秒後才開始（地名橫幅先出來）；那時已經離開這張圖就不接，下次走進來再接
   */
  G.enterEvents = function (scene) {
    var st = G.state, Q = G.data.quests || {};
    var ids = Object.keys(Q).filter(function (k) { var q = Q[k], t = q.trigger; return q.kind === 'event' && t && t.enter === true && t.map === scene.mapId && J.QuestLog.status(st, Q, k) === 'available'; });
    if (!ids.length) return null;
    return new Promise(function (res) {
      setTimeout(function () {
        if (G.mapScene !== scene || scene.mapId !== Q[ids[0]].trigger.map || scene.transitioning) { res(false); return; }
        G.runEvent(ids[0], scene, { noQuiz: true }).then(res, res);
      }, 700);
    });
  };
  /**
   * v4.2 第 4c 批：事件委託的完成格（quests.js finish.cells）。Q_POST_1＝走到 M42 北口 (28–29,0)：記 1 題進度 → 完成（播 dialog_end D_POST_1B、
   * 發獎勵）→ 播完再換地圖。由 MapScene.arrive 在走上出口時呼叫；回傳 true＝接手了（出口等完成畫面結束才走）
   */
  G.finishAt = function (scene, ex) {
    var st = G.state, Q = G.data.quests || {};
    var id = Object.keys(Q).filter(function (k) {
      var q = Q[k], f = q.finish;
      return q.kind === 'event' && f && f.map === scene.mapId && Array.isArray(f.cells) && f.cells.some(function (c) { return c[0] === ex.x && c[1] === ex.y; }) && ['available', 'active'].indexOf(J.QuestLog.status(st, Q, k)) >= 0;
    })[0];
    if (!id) return false;
    if (J.QuestLog.status(st, Q, id) === 'available') J.QuestLog.accept(st, Q, id);   // 開場那次剛好被別的對話擋掉：走到終點照樣算完成
    J.QuestLog.recordHelp(st, Q, id);
    G.finishLog = (G.finishLog || []).concat([id]);   // 測試用
    if (scene.player && scene.player.anims) scene.player.anims.stop();
    G.completeQuest(id, scene).then(function () { if (G.mapScene === scene && !scene.transitioning) scene.goExit(ex); });
    return true;
  };
  /**
   * v4.2 4c 夜班（執行長裁定）：出口的 first_dialog（M40 最後的門 → M41：D_SUMMIT_GATE）＝門可以開、第一次走上去時播一次，播完才換地圖。
   * 記在 flags['seen_' + 對白 id]（同怪物 dialog_after_once 的慣例；先記再播，播到一半關網頁也不重播）。回傳 true＝接手了
   */
  G.firstExitDialog = function (scene, ex) {
    var id = ex && ex.first_dialog, st = G.state;
    if (!id || !(G.data.dialogs || {})[id]) return false;
    if (!st.flags || typeof st.flags !== 'object') st.flags = {};
    if (st.flags['seen_' + id]) return false;
    st.flags['seen_' + id] = true;
    G.save();
    G.firstExitLog = (G.firstExitLog || []).concat([id]);   // 測試用
    if (scene.player && scene.player.anims) scene.player.anims.stop();
    G.say(id, []).then(function () { if (G.mapScene === scene && !scene.transitioning) scene.goExit(ex); });
    return true;
  };
  /** v4.2（K7）auto_accept 的委託（五燈試煉 Q_CV_3A–E）：走進那張地圖就一起接下，頭目馬上出現；開場台詞（同一句）播一次 */
  G.autoAccept = function (scene) {
    var st = G.state, Q = G.data.quests || {};
    var ids = Object.keys(Q).filter(function (k) { return Q[k].auto_accept && Q[k].map === scene.mapId && J.QuestLog.status(st, Q, k) === 'available'; });
    if (!ids.length) return [];
    ids.forEach(function (k) { J.QuestLog.accept(st, Q, k); });
    G.save();
    G.respawnBosses();
    if (scene.refreshMarkers) scene.refreshMarkers();
    var dlg = Q[ids[0]].dialog_start;
    setTimeout(function () { if (G.mapScene === scene && !scene.transitioning && !G.blocked()) G.say(dlg, []); }, 700);
    return ids;
  };

  /**
   * v3.0.1 ④錯題回顧（競品吸收清單第 4 項）：冒險手帳「學習紀錄 → 🔁 再挑戰一次」。題目＝J.Review.wrongList（存檔的 qhist＋answered；寶箱題不算），
   * 出題順序交給 Session（適性難度），一次最多 J.Review.ROUND 題；答對一題給 J.Review.rewardExp 經驗值（不給金幣），答對就離開清單。可以先離開。
   */
  G.reviewWrong = function (subject) {
    if (G.blocked()) return false;
    var st = G.state, list = J.Review.wrongList(st, G.questions || []).filter(function (x) { return x.subject === subject; });
    if (!list.length) { J.UI.toast('「' + subject + '」沒有要再挑戰的題目，好厲害！'); return false; }
    var ids = {}; list.forEach(function (x) { ids[x.id] = true; });
    var total = Math.min(J.Review.ROUND, list.length), n = 0, right = 0;
    var sess = J.Session.create(st, G.questions, subject, { mode: 'free', noPay: true, noFallback: true, noRepeat: true, filter: function (x) { return !!ids[x.id]; } });
    G.reviewLog = { subject: subject, total: total, asked: [], right: 0 };   // 測試用
    function finish() { G.save(); G.refreshHud(); if (n) J.UI.banner('再挑戰完成：答對 ' + right + '／' + n + ' 題'); }
    function nextQ() {
      if (n >= total) { finish(); return; }
      var qq = J.Session.next(sess, Date.now(), { subject: subject });
      if (!qq) { finish(); return; }
      n++; G.reviewLog.asked.push(qq.id);
      J.Quiz.ask({
        session: sess, mode: 'review', state: st, title: '🔁 再挑戰一次', subtitle: subject + '　' + n + '／' + total,
        onSave: function () { G.save(); },
        onRewards: function () { G.refreshHud(); },
        onDone: function (r) {
          if (r.left) { G.save(); J.UI.toast('先休息一下，隨時可以回來再挑戰！'); return; }
          if (r.correct) {
            right++; G.reviewLog.right = right;
            var gain = J.Review.rewardExp(qq), lv = J.Exp.addExp(st.player, gain, G.data);
            J.UI.toast('答對了！經驗值 +' + gain); G.refreshHud(); if (lv > 0) G.afterReward(lv);
          }
          G.save(); nextQ();
        }
      });
    }
    nextQ();
    return true;
  };

  // ---------------------------------------------------------------- 寶箱與燈
  G.openChest = function (chest, scene) {
    if (G.blocked()) return;
    var st = G.state;
    if (J.Chests.isOpened(st, chest.id)) { G.say('D_CHEST_DONE', [{ who: 'pet', text: '這個寶箱已經打開過了。' }]); return; }
    var spec = J.Chests.questionSpec(chest);
    // v4.2 洞窟機關寶箱（no_question）：解開機關才出現，不再上數字鎖
    if (chest.no_question) { G.chestOpened(chest, scene); return; }
    G.say('D_CHEST_LOCKED', [{ who: 'pet', text: '寶箱上有數字鎖！答對就能打開。' }]).then(function () {
      var sess = J.Session.create(st, G.questions, spec.subject, { mode: 'free', noPay: true, filter: J.Chests.isChestQuestion });
      var q = J.Session.next(sess, Date.now(), { forceLevel: spec.level, preferType: spec.preferType });
      if (!q) { J.UI.toast('題目還在準備中。'); return; }
      J.Quiz.ask({
        session: sess, mode: 'chest', state: st, title: '寶箱的數字鎖', subtitle: '答對就能打開（可以一直重試）',
        onSave: function () { G.save(); },
        onRewards: function (res) { G.refreshHud(); if (res) G.afterReward(res.levelsGained); },
        onDone: function (r) {
          if (!r.correct) { G.save(); return; }
          G.chestOpened(chest, scene);
        }
      });
    });
  };
  /** 寶箱打開後：發獎勵、畫面、寶箱委託（v4.2 從 openChest 拆出來，機關寶箱也用） */
  G.chestOpened = function (chest, scene) {
    var st = G.state, lvl = st.player.level;
    var o = J.Chests.open(st, chest, G.data.quests, G.data);
    if (!o.ok) return;
    scene.setChestOpen(chest.id);
    G.jingle('chest', null, 'chest');
    var parts = [];
    if (o.gold) parts.push('金幣 +' + o.gold);
    if (o.exp) parts.push('經驗值 +' + o.exp);   // v2.0 新經濟：寶箱也給經驗值
    if (o.levels && !o.quests.length) setTimeout(function () { G.afterReward(o.levels); }, 300);
    if (o.item) parts.push('得到「' + ((G.data.items[o.item] || {}).name || o.item) + '」');
    J.UI.banner('寶箱打開了！' + (parts.length ? parts.join('、') : ''));
    G.refreshHud();
    G.save();
    o.quests.forEach(function (qr) { G.questDone(qr.id, qr, scene, st.player.level - lvl); });
  };

  /** 車站（maps.js 的 station）：打開世界地圖 */
  G.useStation = function (station) {
    if (G.blocked()) return;
    J.Audio.play('select');
    J.UI.toast('🚉 ' + (station.name || '車站') + '：要搭車去哪裡呢？');
    G.openWorldMap();
  };

  /**
   * v3.0（70 號第七節）碼頭的船（maps.js boat_dock）：有票就上船（codex3 的過場、扣票、換圖）；東港這一端沒票 → 請孩子先找售票員；
   * 小琉球這一端沒票（不應該發生，例如舊資料）→ 免費載回東港，不會被困在島上。G.boatLog 測試用
   */
  /**
   * v4.0 東部（71 號 4.2）：富岡漁港一個碼頭兩條航線（往綠島、往蘭嶼）。
   *   售票員：先選「往綠島／往蘭嶼／不用了」，再照 v3.0 的流程買票或上船。碼頭的船：只列有票的目的地（一條就直接上船；都沒有票＝請孩子先找售票員）。G.ferryPickLog 測試用
   */
  G.ferryRouteName = function (id) { var r = J.Ferry.routes(G.data).filter(function (x) { return x.id === id; })[0]; return r ? r.name : id; };
  G.pickFerryRoute = function (npc, scene) {
    var opts = npc.ferry.ids.map(function (id) { var r = J.Ferry.routes(G.data).filter(function (x) { return x.id === id; })[0]; return r ? { value: id, text: '⛴️ 往' + r.to.dockLabel } : null; }).filter(Boolean);
    return J.UI.choose('要搭哪一班船？', opts.concat([{ value: '', text: '不用了' }])).then(function (v) {
      G.ferryPickLog = (G.ferryPickLog || []).concat([v]);
      if (!v) return false;
      return J.FerryUI.interact(G, Object.assign({}, npc, { ferry: { id: v, side: npc.ferry.side }, __ferryPicked: true }), scene);
    });
  };
  /** v4.2.2 測試模式（大人試玩，只存在這台裝置）：碼頭的船不用票、不看前置委託 */
  G.testModeOn = function () { return !!(J.TestMode && J.TestMode.on()); };
  /**
   * v4.2.10 T1：這隻頭目是不是「測試模式特別放出來的」（地圖上寫了 quest、那個委託現在沒在進行）。
   * 沒開測試模式時頭目只在委託進行中出現（buildMonsters、respawnBosses），所以一律是 false＝行為和以前一樣。
   * 是的話打贏照樣拿經驗、金幣、掉寶，但不記 state.bosses、不推委託：之後真的接到委託時頭目還會出現（auto_accept 的五燈霧影、佛格不會因為「已打倒」卡住）
   */
  G.testOnlyBoss = function (mob) {
    var s = mob && mob.spawn;
    return !!(s && s.quest && G.state && G.data && J.QuestLog.status(G.state, G.data.quests, s.quest) !== 'active');
  };
  G.pickBoatRoute = function (dock, scene) {
    J.Ferry.ensure(G.state);
    var tm = G.testModeOn();
    var have = dock.routes.filter(function (r) { return tm || G.state.ferry.tickets[r.route] > 0; });
    G.ferryPickLog = (G.ferryPickLog || []).concat([have.map(function (r) { return r.route; }).join('+') || '-']);
    if (!have.length) return G.say('D_FERRY_PICK_NONE', [{ who: 'pet', text: '要先跟售票員買船票，才能上船喔。' }]);
    var go = function (r) { return r ? G.boardBoat(Object.assign({}, dock, { route: r.route, to: r.to, routes: null }), scene) : false; };
    if (have.length === 1) return go(have[0]);
    return J.UI.choose('要搭哪一班船？', have.map(function (r) { return { value: r.route, text: '⛴️ ' + G.ferryRouteName(r.route) }; }).concat([{ value: '', text: '不搭了' }])).then(function (v) { return go(have.filter(function (r) { return r.route === v; })[0]); });
  };
  G.boardBoat = function (dock, scene) {
    if (G.blocked() || !J.Ferry || !J.FerryUI || !dock) return Promise.resolve();
    if (Array.isArray(dock.routes) && dock.routes.length > 1) return G.pickBoatRoute(dock, scene);   // v4.0 東部：富岡漁港兩條航線
    var route = J.Ferry.routes(G.data).filter(function (r) { return r.id === dock.route; })[0];
    if (!route) return Promise.resolve();
    var side = route.from.map === scene.mapId ? 'from' : route.to.map === scene.mapId ? 'to' : null;
    if (!side) return Promise.resolve();
    J.Ferry.ensure(G.state);
    var has = G.state.ferry.tickets[route.id] > 0;
    G.boatLog = (G.boatLog || []).concat([{ map: scene.mapId, side: side, ticket: has }]);
    // v4.2.2 測試模式：沒票、或有票但前置委託還沒完成（船「還不開」）時也直接開船（不動票、不寫委託）；有票而且能搭就照一般流程
    if (G.testModeOn() && (!has || !J.Ferry.canBoard(G.state, route, side, G).ok)) return J.FerryUI.testRide(G, route, side, scene);
    if (!has && side === 'from') return G.say('D_FERRY_NEED_TICKET', [{ who: 'pet', text: '要先跟售票員買船票，才能上船喔。' }]);
    if (!has) return G.say('D_FERRY_FREE_RETURN', [{ who: 'pet', text: '船長說：這班回程船讓你免費搭！' }]).then(function () { var d = route.from; G.changeMap(d.map, d.x, d.y, 'down'); });
    return J.FerryUI.interact(G, { id: 'pet', ferry: { id: route.id, side: side } }, scene);
  };

  /** v0.9.3 面對動物按 A：「哞～」跳出一句話（不能戰鬥） */
  G.animalTalk = function (spec) {
    G.animalSprite = spec.sprite;
    J.Audio.play('select');
    return G.say(spec.dialog, [{ who: 'animal:' + spec.name, text: spec.say }]);   // v0.9.4 台詞在 dialogs.js（水牛：D_ANIMAL_BUFFALO）
  };

  G.inspectLamp = function (lamp, scene) {
    var st = G.state;
    if (G.testModeOn()) { G.say('D_LAMP_LIT', [{ who: 'pet', text: lamp.subject + '燈亮亮的，好溫暖！' }]); return; }   // v4.2.10 T1：測試模式燈都是亮的（只是畫面，不寫存檔）
    // v4.2 第六座燈座：還沒亮 → D_LAMP_DAWN_DARK（K12）；不說「要找回『曙光之光』」
    var dawn = J.EndingRules ? J.EndingRules.lampDialog(st, lamp.subject) : null;
    if (dawn === 'D_LAMP_DAWN_DARK') { G.lastLampDialog = dawn; G.say(dawn, [{ who: 'pet', text: '這座燈還暗暗的，好像在等天亮。' }]); return; }
    if (st.lamps[lamp.subject]) { G.say('D_LAMP_LIT', [{ who: 'pet', text: lamp.subject + '燈亮亮的，好溫暖！' }]); return; }
    var text = st.lights[lamp.subject] ? '已經拿回' + lamp.subject + '之光了！去找村長點燈吧。' : '這是' + lamp.subject + '燈。要找回「' + lamp.subject + '之光」才能點亮。';
    G.say(null, [{ who: 'pet', text: text }]);
  };

  G.feedPet = function () {
    var r = J.Shop.feedPet(G.state);
    if (!r.ok) { J.UI.toast('沒有番薯仔點心了，可以到商店買。'); return; }
    J.Daily.record(G.state.daily, 'feed').forEach(function (t) { G.state.player.coins += t.reward; J.UI.toast('每日小任務完成：「' + t.text + '」金幣 +' + t.reward); });
    J.Audio.play('correct');
    J.UI.toast('番薯仔好開心！愛心 ' + r.hearts + ' 顆');
    var sc = G.mapScene;
    if (sc && sc.pet) {
      sc.tweens.add({ targets: sc.pet, y: sc.pet.y - 10, duration: 160, yoyo: true, repeat: 1 });
      sc.sparkle(sc.pet.x, sc.pet.y - 12, 0xf0705a);
    }
    G.save(); G.refreshHud();
  };

  G.onJobChanged = function () {
    J.Character.clampVitals(G.state, G.data);
    G.refreshHud();
    var sc = G.mapScene;
    if (sc) sc.scene.restart({ mapId: sc.mapId, x: sc.p.tx, y: sc.p.ty, facing: sc.p.facing });
  };

  // ---------------------------------------------------------------- 戰鬥
  /** 最終頭目：五科輪流出題、或在最高等級地圖的頭目（和最終頭目 BGM 同一個判斷） */
  G.isFinalBoss = function (mon, map) { return !!(mon && mon.boss && J.MapInfo.battleBgm(mon, map) === 'final'); };
  // v4.2.13 EB：time_gate: true 的頭目（風魔王：不是最終頭目、不接結局、戰鬥曲也不是「最終戰」，但一場約 12–15 分鐘）也跑每日時間檢查（技術長裁定 v4213 第 5 點）。
  //   上面原本的判斷（佛格、五科輪流的最終頭目）一行不動，這裡包一層加上 time_gate
  (function (base) { G.isFinalBoss = function (mon, map) { return !!(mon && mon.boss && mon.time_gate === true) || base(mon, map); }; })(G.isFinalBoss);

  /**
   * v0.9.3（老闆核准）最終頭目和每日時間上限：進場前看今天還剩多少時間。
   * 剩 25 分鐘以上（或家長設定不限時）直接進場；剩 10～25 分鐘提醒可能打不完，讓孩子選；不到 10 分鐘不讓進場。
   * 最終頭目重新挑戰時從頭開始（每次進場都是新的一場）。回傳 Promise<boolean>（true＝進場）
   */
  G.finalBossGate = function () {
    var st = G.state, gate = J.Playtime.finalBossGate(st.playtime, st.settings, Date.now());
    G.lastFinalGate = gate;   // 測試用
    if (gate.action === 'go') return Promise.resolve(true);
    if (gate.action === 'ask') {
      return J.UI.confirm('今天剩 ' + gate.minutes + ' 分鐘，可能打不完，要現在挑戰還是明天再來？（沒打完的話，下次要從頭開始喔）', '現在挑戰', '明天再來')
        .then(function (yes) {
          if (!yes) return G.say(null, [{ who: 'pet', text: '好！明天精神飽滿再來挑戰！' }]).then(function () { return false; });
          return true;
        });
    }
    return G.say(null, [{ who: 'pet', text: '今天只剩 ' + gate.minutes + ' 分鐘，打不完的。明天再來挑戰吧！' }]).then(function () { return false; });
  };

  /** v3.0.1 ③戰鬥加速（競品吸收清單第 3 項）：家長設定「戰鬥動畫速度：快」→ 動畫（BattleScene）兩倍速、戰鬥流程的等待減半；答題時間（quiz.js 計時條）不看這個 */
  G.battleSpeedMult = function () { return G.state && G.state.settings && G.state.settings.battleSpeed === 'fast' ? 0.5 : 1; };
  G.bwait = function (ms) { return Math.round(ms * G.battleSpeedMult()); };

  G.startBattle = function (mob, scene) {
    var map = scene.map, mon = J.Ch3Migrate ? J.Ch3Migrate.battleMonster(G.state, mob.mon, scene.mapId) : mob.mon;   // v1.3（62 號 5.4）舊紅樹林旗標
    if (J.SouthMigrate) mon = J.SouthMigrate.battleMonster(G.state, mon, scene.mapId);   // v3.0（70 號 5.1）舊南部旗標
    // v4.2.11 舊數值（legacy／legacy_s 換掉了 hp）的頭目：照舊總血量、按三條血的比例重分，一樣是三條血
    if (mon !== mob.mon && mon && mon.boss && Array.isArray(mon.bars) && mob.mon && mon.hp !== mob.mon.hp) mon = Object.assign({}, mon, { bars: J.Battle.splitBars(mon.hp, mob.mon.bars) });
    J.UI.closePassMove();   // v0.9.3 開著放大地圖走路時遇到怪物：先把地圖關掉
    G.battleCtx = { mob: mob, mon: mon, mapId: scene.mapId, over: false };
    var bg = G.battleBgFor(mon, scene.mapId);
    J.Bestiary.seen(G.state, mon.id);   // 怪物名冊：遇見
    G.bgm(J.MapInfo.battleTrack ? J.MapInfo.battleTrack(mon, map) : J.MapInfo.battleBgm(mon, map));   // v4.2.12 E1：頭目專屬曲（佛格 final_king）
    if (J.Ambience) J.Ambience.battle(true);   // v3.0.1（86 號 #7）環境音 0.3 秒淡出
    scene.scene.sleep();
    J.HUD.show(false);
    G.applyView();   // v1.4 戰鬥畫面維持 640×360（直放變高只用在地圖）
    Array.prototype.forEach.call(document.querySelectorAll('.map-banner'), function (n) { n.parentNode.removeChild(n); });
    G.phaser.scene.start('Battle', { mon: mon, bg: bg });
  };

  /** 戰鬥背景：怪物或 maps.js 指定的名稱有對應的 bb_ 圖就用；否則用 config.js 的地圖對照表；再不行用別名 */
  G.battleBgFor = function (mon, mapId) {
    var have = J.Assets.art().battle, map = G.data.maps[mapId] || {};
    var cands = [mon.battle_bg, map.battle_bg, C.BATTLE_BG_BY_MAP[mapId], C.BATTLE_BG_ALIAS[map.battle_bg], 'grass'];
    for (var i = 0; i < cands.length; i++) if (cands[i] && have[cands[i]]) return cands[i];
    return C.BATTLE_BG_BY_MAP[mapId] || 'grass';
  };

  G.battleSceneReady = function (bscene) {
    var ctx = G.battleCtx, st = G.state, mon = ctx.mon;
    ctx.scene = bscene;
    ctx.b = J.Battle.create(mon);
    var lv = mon.q_levels;
    ctx.sess = J.Session.create(st, G.questions, mon.subjects ? mon.subjects[0] : mon.subject, {
      mode: 'free', noRepeat: true, expMult: G.coef(ctx.mapId), deferExp: true,   // 經驗值到戰鬥結束才結算
      filter: function (x) { return !J.Chests.isChestQuestion(x) && (!lv || (x.level >= lv[0] && x.level <= lv[1])); }
    });
    ctx.qn = 0;
    G.battleUI(ctx);
    var intro = (mon.boss || mon.elite) && mon.dialog_before ? G.say(mon.dialog_before, []) : Promise.resolve();   // v3.0：精英也播
    intro.then(function () {
      G.bmsg((mon.boss ? '頭目「' : '') + mon.name + (mon.boss ? '」' : '') + '出現了！' + (mon.boss ? '（不能逃跑）' : ''));
      G.bcommands(true);
    });
  };

  /** 戰鬥的 DOM 介面 */
  G.battleUI = function (ctx) {
    var h = J.UI.h, mon = ctx.mon;
    var top = h('div.win.battle-top');
    var status = h('div.win.status');
    var msg = h('div.win.msg', { 'aria-live': 'polite' });
    var cmds = h('div.win.cmds', { role: 'group', 'aria-label': '戰鬥指令' });
    var ui = h('div.battle-ui', {}, [status, msg, cmds]);
    var wrap = h('div', {}, [top, ui]);
    ctx.ui = J.UI.open(wrap, { modal: false, escClose: false, label: '戰鬥' });
    ctx.el = { top: top, status: status, msg: msg, cmds: cmds };
    G.brender();
    setTimeout(G.onResize, 0);   // v1.1 畫面品管 4：直放戰鬥換了版面（body.in-battle），畫面重新對齊
  };

  /**
   * v4.2.11 C2 頭目框要畫的「第幾條、這一條體力、是不是最後一題、打倒了沒」。hold＝打破一條血的那一下、打中特效還沒播完：
   * 照舊畫上一條（體力 0、不是最後一題），finish 時才換成新的一條（變身演出和血條補滿同時發生）
   */
  G.barView = function (b, hold) {
    if (!b || !b.bars) return { bar: 0, hp: b ? b.hp : 0, finalQ: false };
    if (hold) return { bar: b.finalQ ? b.bar : Math.max(1, b.bar - 1), hp: 0, finalQ: false };
    return { bar: b.bar, hp: b.hp, finalQ: !!b.finalQ, over: !!b.over };
  };
  /** v4.2.11 C2 三條血的小圓點：marks＝每一條 'done'（打掉了，✓）／'now'（現在這一條，●）／'next'（還沒到，○）；最後一題、打倒（over）＝全部 done。label＝讀屏念的字 */
  G.barDots = function (n, bar, finalQ, over) {
    var all = finalQ || over, marks = [], done = all ? n : Math.max(0, bar - 1);
    for (var i = 1; i <= n; i++) marks.push(i <= done ? 'done' : i === bar ? 'now' : 'next');
    var label = over ? n + ' 條血都打掉了' : finalQ ? n + ' 條血都打掉了，只剩最後一題' : '第 ' + bar + '／' + n + ' 條血：已打掉 ' + done + ' 條，還剩 ' + (n - done) + ' 條';
    return { marks: marks, label: label };
  };
  /** v4.2.11 C2 減少動態效果（家長設定 settings.reduceMotion；auto＝跟系統） */
  G.reduceMotionNow = function () {
    return J.Motion ? !!J.Motion.reduceMotion(G.state && G.state.settings, typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null) : false;
  };

  G.brender = function () {
    var ctx = G.battleCtx, st = G.state, s = G.stats(), b = ctx.b, mon = ctx.mon, h = J.UI.h;
    var pct = function (a, m) { return Math.max(0, Math.min(100, Math.round(a / m * 100))); };
    ctx.el.top.innerHTML = '';
    // v0.9.3 頭目：寫出第幾階段、還剩幾個階段、這一階段還要答對幾題；體力條上畫出階段的分隔線
    var ph = Math.min(b.phase, b.phases), left = b.phases - ph;
    // v4.2.11 三條血（b.bars）：「第 2／3 條血（還剩 1 條）」，最後一條寫「（最後一條）」；佛格最後一題寫「最後一題！」；體力條是「這一條」，不畫階段分隔線
    // v4.2.11 C2：打破一條血的那一下，打中特效播完（finish）之前，框照舊顯示「上一條、體力 0」（ctx.holdBar，G.battack 設）；finish 才換成新的一條、從 0 補滿
    var view = G.barView(b, ctx.holdBar);
    var phaseText = !b.boss ? '' : b.bars ? (view.finalQ ? '　最後一題！' : '　第 ' + view.bar + '／' + b.bars.length + ' 條血' + (b.bars.length - view.bar ? '（還剩 ' + (b.bars.length - view.bar) + ' 條）' : '（最後一條）')) :
      '　第 ' + ph + '/' + b.phases + ' 階段' + (left ? '（還剩 ' + left + ' 個階段）' : '（最後階段）');
    ctx.el.top.appendChild(h('div.boss-phase', { text: mon.name + phaseText }));
    var marks = [];
    if (b.boss && !b.bars) for (var k = 1; k < b.phases; k++) marks.push(h('b.phase-mark', { style: { left: Math.round((1 - k / b.phases) * 100) + '%' } }));
    var hpPct = view.hp > 0 ? Math.max(1, pct(view.hp, b.maxHp)) : 0;   // 還有體力時至少畫 1%，不會看起來是空的
    // v4.2.11 C2 變身：新的一條血從 0 補滿（約 0.4 秒，style.css .bar.boss > i.refill）；減少動態效果時直接滿
    var refill = !!(b.bars && ctx.refillBar && !G.reduceMotionNow());
    ctx.refillBar = false;
    var fill = h(refill ? 'i.refill' : 'i', { style: { width: (refill ? 0 : hpPct) + '%' } });
    ctx.el.top.appendChild(h('span.bar.boss', { role: 'progressbar', 'aria-label': mon.name + ' 的體力', 'aria-valuenow': String(hpPct), style: { width: '220px' } }, [fill].concat(marks)));
    if (refill) setTimeout(function () { fill.style.width = hpPct + '%'; }, 30);
    // v4.2.11 C2 三條血的小圓點（體力條右邊）：打掉的＝✓、現在這一條＝●、還沒到的＝○（形狀不同，不只靠顏色）；讀屏念 aria-label
    if (b.bars) {
      var dots = G.barDots(b.bars.length, view.bar, view.finalQ, view.over);   // 打倒後三個都打勾
      ctx.el.top.appendChild(h('span.boss-bars', { role: 'img', 'aria-label': dots.label }, dots.marks.map(function (m) {
        return h('i.bb-dot.bb-' + m, { 'aria-hidden': 'true', text: m === 'done' ? '✓' : m === 'now' ? '●' : '○' });
      })));
    }
    var need = J.Battle.needCorrect(b);
    if (b.boss && !b.over && need > 0 && b.held) ctx.el.top.appendChild(h('div.small.boss-need', { text: '再答對 ' + need + ' 題' + (left ? '進入下一階段' : '就能打倒') }));
    // v1.0（48 號 2.7）回復、增益技能答對也算一題，但體力沒變不會換階段 → 題數夠了，要再打中一下
    else if (b.boss && !b.over && need === 0 && b.held) ctx.el.top.appendChild(h('div.small.boss-need', { text: '題數夠了！再打中一下' + (left ? '就進入下一階段' : '就能打倒') }));
    ctx.el.status.innerHTML = '';
    ctx.el.status.appendChild(h('div', { html: '<b style="color:#ffd34d">' + J.UI.esc(st.player.name) + '</b>　等級 ' + st.player.level }));
    ctx.el.status.appendChild(h('div', {}, ['體力 ', h('span.bar.hp', { role: 'progressbar', 'aria-label': '體力' }, [h('i', { style: { width: pct(st.player.hp, s.maxHp) + '%' } })]), ' ' + st.player.hp + '/' + s.maxHp]));
    ctx.el.status.appendChild(h('div', {}, ['魔力 ', h('span.bar.mp', { role: 'progressbar', 'aria-label': '魔力' }, [h('i', { style: { width: pct(st.player.mp, s.maxMp) + '%' } })]), ' ' + st.player.mp + '/' + s.maxMp]));
  };

  G.bmsg = function (text) { var c = G.battleCtx; if (c && c.el) { c.el.msg.textContent = text; } };

  G.bcommands = function (on) {
    var ctx = G.battleCtx, h = J.UI.h, s = G.stats(), b = ctx.b;
    ctx.el.cmds.innerHTML = '';
    if (!on) return;
    // v1.0（48 號 2.6、F6）：技能欄 4 格 → 按「技能」打開清單再選
    var has = s.skills && s.skills.length;
    var atk = h('button.primary', { onclick: function () { G.battack('attack'); } }, ['⚔️ 攻擊']);
    ctx.el.cmds.appendChild(atk);
    ctx.el.cmds.appendChild(h('button.skill-open', { disabled: !has, title: has ? '選一個技能，答對才會發動' : '見習冒險者 Lv4 會學到第一個技能', onclick: G.bskills }, ['✨ 技能']));
    ctx.el.cmds.appendChild(h('button', { onclick: G.bitems }, ['🎒 道具']));
    ctx.el.cmds.appendChild(h('button', { disabled: b.boss, onclick: G.bflee }, ['🏃 逃跑']));
    setTimeout(function () { atk.focus(); }, 30);
  };

  /** 技能的小圖示（48 號 2.6：用特效類型的小圖示，不另外畫） */
  G.skillIcon = function (sk) { return J.SkillFx && J.SkillFx.icon ? J.SkillFx.icon(sk) : '✨'; };
  var SKILL_WHY = { mp: '魔力不夠', stun: '這場已經停過一次', armed: '已經在身上了' };

  /** 技能清單（技能欄裡的 4 個）：魔力不夠變灰；答錯不扣魔力 */
  G.bskills = function () {
    var ctx = G.battleCtx, h = J.UI.h, s = G.stats(), b = ctx.b, st = G.state;
    ctx.el.cmds.innerHTML = '';
    var first = null;
    (s.skills || []).forEach(function (sk) {
      var c = J.Battle.canUseSkill(b, sk, st.player.mp), why = c.ok ? '' : (SKILL_WHY[c.reason] || '');
      var btn = h('button.skill-btn', { disabled: !c.ok, 'data-skill': sk.id, title: (sk.desc || '') + (why ? '（' + why + '）' : ''),
        onclick: function () { G.battack('skill', sk); } },
        [h('span.skill-icon', { 'aria-hidden': 'true', text: G.skillIcon(sk) }), ' ' + sk.name + '（魔力 ' + sk.mp + '）' + (why ? '・' + why : '')]);
      if (c.ok && !first) first = btn;
      ctx.el.cmds.appendChild(btn);
    });
    var back = h('button.ghost', { onclick: function () { G.bcommands(true); } }, ['返回']);
    ctx.el.cmds.appendChild(back);
    G.bmsg('選一個技能。答對才會發動，答錯不扣魔力。');
    setTimeout(function () { (first || back).focus(); }, 30);
  };

  G.bsubject = function () {
    var ctx = G.battleCtx, mon = ctx.mon;
    if (mon.subjects && mon.subjects.length) return mon.subjects[ctx.qn % mon.subjects.length];
    return mon.subject;
  };

  G.battack = function (kind, sk) {
    var ctx = G.battleCtx, st = G.state, s = G.stats(), b = ctx.b;
    var skill = kind === 'skill' ? (sk || s.skill) : null;
    if (skill && !J.Battle.canUseSkill(b, skill, st.player.mp).ok) return;
    // 職業技能出拿手科目的題目、一律算拿手 ×1.5（CTO Q12，和模擬一致）；見習的技能出怪物的科目
    var subject = skill && skill.subjects && skill.subjects.length ? skill.subjects[ctx.qn % skill.subjects.length] : (skill && skill.subject ? skill.subject : G.bsubject());
    var favored = skill && skill.subject ? true : J.Battle.isFavored(subject, s.favored);
    var bossMult = b.boss ? C.BOSS_DAMAGE_MULT : 1;
    var estL4 = Math.round(J.Battle.damage({ atk: s.atk, level: 4, elapsedMs: 0, limitMs: 90000, favored: favored, favoredMult: s.favoredMult, bossMult: bossMult }).damage * ((s.trait && s.trait.power) || 1) * (s.dmgMult || 1));
    var force = J.Battle.needsFinalL4(b, estL4) ? 4 : undefined;
    var q = J.Session.next(ctx.sess, Date.now(), { subject: subject, forceLevel: force });
    if (!q) { G.bmsg('「' + subject + '」的題目還在準備中……'); return; }
    ctx.qn++;
    G.bcommands(false);
    // 每題只消耗一次增益；刪除索引給既有選項介面，讀屏標記留給 UI 接線。
    // v2.1 修正（wip_v20/v21_apply.js）：先打亂選項並存回 ctx.sess.q，再挑要刪的選項（以前先刪、quiz.js 才打亂，智慧之光會刪到正確答案）
    if (J.Answer && J.Answer.shuffleOptions) q = ctx.sess.q = J.Answer.shuffleOptions(q, Math.random);
    var untimed = J.Battle.untimedPhase ? J.Battle.untimedPhase(b) : false;   // v4.2（裁定 K8）佛格第 3 階段不計時（fob_king untimed_phases:[3]）
    var questionFx = J.Battle.prepareQuestion(b, q, { timerOff: J.Battle.timerOff(st.settings.answerTime) || untimed, erased: ctx.sess.erased });
    ctx.sess.erased = questionFx.erased;
    ctx.sess.optionLabels = questionFx.optionLabels;
    var timerMs = untimed ? 0 : J.Battle.timeLimitMs(q.level, st.settings.answerTime, s.timeMult * (b.timeBuff || 1) * questionFx.timeMult);
    ctx.lastTimerMs = timerMs;   // 測試用
    b.timeBuff = 1;
    J.Quiz.ask({
      session: ctx.sess, mode: 'battle', state: st, timerMs: timerMs,
      title: skill ? '技能「' + skill.name + '」' : '攻擊！', subtitle: ctx.mon.name + (force ? '・最後一擊！' : ''),
      onSave: function () { G.save(); },
      onRewards: function (res) { G.refreshHud(); if (res) G.afterReward(res.levelsGained); },
      onDone: function (r) { G.bresolve(kind, skill, q, r); }
    });
  };

  G.bresolve = function (kind, skill, q, r) {
    var ctx = G.battleCtx, st = G.state, s = G.stats(), b = ctx.b, sc = ctx.scene;
    G.brender();
    if (!r.correct) {
      J.Session.abandon(ctx.sess);
      // v0.9.6（45 號 F5）答題時間「關閉」時，弓箭手的特色改成：每場戰鬥可以閃過一次答錯後的攻擊
      if (!(b.fx && b.fx.shield > 0) && J.Battle.dodgeOnWrong(b, st.settings.answerTime, s.timeMult)) {
        ctx.dodged = (ctx.dodged || 0) + 1;   // 測試用
        G.bmsg('沒打中……但是' + s.jobName + '身手敏捷，閃過了這次攻擊！（每場戰鬥一次）');   // v4.2.5 第 5 輪：勇者（時間特性）也會用到，改說職業名
        setTimeout(function () { G.bcommands(true); }, G.bwait(700));
        return;
      }
      G.bmsg(r.timeout ? '時間到！這一擊沒打出去……' : '沒打中……');
      setTimeout(function () { G.bmonsterTurn(true); }, G.bwait(700));
      return;
    }
    // 技能效果由規則系統結算；多段攻擊只呼叫一次 Battle.hit，回復與增益答對也算頭目的一題。
    var favored = skill && skill.subject ? true : J.Battle.isFavored(q.subject, s.favored);
    var use = null, opt = { hits: 1, mult: 1, noCrit: false, sureCrit: false }, pre = [];
    if (skill) {
      st.player.mp = Math.max(0, st.player.mp - (skill.mp || 0));   // 答對才扣魔力
      use = J.Battle.useSkill(b, skill, { maxHp: s.maxHp, maxMp: s.maxMp, timerOff: J.Battle.timerOff(st.settings.answerTime) || !!(J.Battle.untimedPhase && J.Battle.untimedPhase(b)), trait: s.trait });   // v4.2 佛格第 3 階段：鼓舞之歌改走不計時分支
      ctx.lastSkill = { id: skill.id, eff: use.eff, attack: use.attack, counted: !!use.counted, heal: use.heal || 0 };   // 測試用
      ctx.skillLog = (ctx.skillLog || []).concat([skill.id]);
      G.bmsg(G.skillIcon(skill) + ' ' + skill.name + '！');
      if (!use.attack) {
        J.Battle.recoverSkill(st, use, s.maxHp, s.maxMp);
        G.skillFx(skill, use, function () {
          G.brender(); G.refreshHud();
          G.bmsg(G.skillText(skill, use));
          setTimeout(function () { G.bcommands(true); }, G.bwait(500));
        });
        return;
      }
      opt = { hits: use.hits, mult: use.mult, noCrit: use.noCrit, sureCrit: use.sureCrit };
      if (use.stunned) pre.push(ctx.mon.name + '麻麻的，下一次不能攻擊！');
      if (use.picked) pre.push('表演抽到：' + (use.picked[0] === 'heal' ? '回復' : '大攻擊') + '！');
    }
    var at = J.Battle.attack(b, { atk: s.atk, level: q.level, elapsedMs: r.elapsedMs, limitMs: r.limitMs, favored: favored, favoredMult: s.favoredMult,
      bossMult: b.boss ? C.BOSS_DAMAGE_MULT : 1, hits: opt.hits, mult: opt.mult, noCrit: opt.noCrit, sureCrit: opt.sureCrit, trait: s.trait, dmgMult: s.dmgMult });
    if (at.buffs.indexOf('power') >= 0) { ctx.powerUsed = (b.fx && b.fx.powerM) || J.Battle.OFF_SONG_POWER; pre.push('鼓舞的力量！'); }
    if (at.buffs.indexOf('charge') >= 0) pre.push('蓄滿力氣的一擊！');
    if (at.buffs.indexOf('up') >= 0) pre.push('力量湧上來了！');
    var hr = J.Battle.hit(b, at.total);
    // 聖光拳先結算攻擊，再回復體力；即使這一擊打倒怪物也照常回復。
    J.Battle.recoverSkill(st, use, s.maxHp, s.maxMp);
    ctx.lastAttack = { total: at.total, parts: at.parts, dealt: hr.dealt, hits: opt.hits, crit: at.crit, skill: skill ? skill.id : null };   // 測試用
    // 畫面一下一下播：被頭目門檻吃掉時，照比例縮小每一下
    var shown = at.parts.slice();
    if (hr.dealt < at.total) {
      var k = hr.dealt / at.total, acc = 0;
      shown = at.parts.map(function (p, j) { if (j === at.parts.length - 1) return Math.max(0, hr.dealt - acc); var v = Math.round(p * k); acc += v; return v; });
    }
    var left = b.phases - Math.min(b.phase, b.phases), mon = ctx.mon;
    // v4.2.11 三條血：變身時主角魔力回復最大魔力 × BOSS_TRANSFORM_MP_REGEN（不超過上限）
    var mpGain = 0;
    if (b.bars && hr.transformed) { mpGain = J.Battle.transformMp(st.player.mp, s.maxMp, C.BOSS_TRANSFORM_MP_REGEN); st.player.mp += mpGain; ctx.transformMp = (ctx.transformMp || []).concat([mpGain]); }   // 測試用 transformMp
    var hitText = J.Battle.hitMessage({ crit: at.crit, favored: favored, first: true, dealt: hr.dealt, damage: at.total, phaseUp: hr.phaseUp, held: hr.held, over: b.over, hits: opt.hits, pet: at.pet, brokeBar: b.bars ? hr.brokeBar : 0 });
    var msg = b.bars ? pre.concat([hitText +
      (hr.transformed ? mon.name + '變身了！體力回滿，攻擊變強了！（第 ' + b.bar + '／' + b.bars.length + ' 條血）' + (mpGain > 0 ? '番薯仔幫你打氣，魔力回復了 ' + mpGain + ' 點！' : '') : '') +
      (hr.finalQ ? mon.name + '只剩最後一題了！' : '')]).join(' ') :
      pre.concat([hitText +
      (hr.phaseUp ? mon.name + '生氣了！攻擊變強了！（第 ' + Math.min(b.phase, b.phases) + '/' + b.phases + ' 階段' + (left ? '，還剩 ' + left + ' 個階段' : '，最後一個階段') + '）' : '') +
      (hr.held && !b.over ? mon.name + '撐住了！再答對 ' + J.Battle.needCorrect(b) + ' 題' + (b.phase >= b.phases ? '就能打倒它！' : '就會進入下一個階段！') : '')]).join(' ');
    var play = function (done) {
      var i = 0;
      (function next() {
        if (i >= shown.length) { done(); return; }
        sc.hitEffect(shown[i], at.crit && i === 0);
        i++;
        setTimeout(next, shown.length > 1 ? G.bwait(260) : 0);
      })();
    };
    var finish = function () {
      var phDlg = null;
      if (b.bars) {
        ctx.holdBar = false; ctx.refillBar = !!hr.transformed;   // v4.2.11 C2：框換成新的一條、血條從 0 補滿（brender）
        // v4.2.11 三條血：變身＝phaseEffect（生氣演出）＋橫幅「X 變身了！」；換圖讀 bar_sprites、台詞讀 bar_dialogs（佛格第 2 條 P2、第 3 條 P3）；
        //   佛格第 3 條打完（finalQ）不變身，只播 bar_dialogs.final（D_FOG_KING_P4「最後一題……」）
        if (hr.transformed) { sc.phaseEffect(); J.UI.banner(mon.name + '變身了！', 'rage-banner'); }
        G.brender(); G.bmsg(msg);
        if (hr.transformed) phDlg = mon.bar_dialogs && mon.bar_dialogs[b.bar];
        else if (hr.finalQ) phDlg = mon.bar_dialogs && mon.bar_dialogs.final;
        if (hr.transformed && mon.bar_sprites && mon.bar_sprites[b.bar] && sc.setPhaseSprite) sc.setPhaseSprite(mon.bar_sprites[b.bar]);
      } else {
      if (hr.phaseUp) { sc.phaseEffect(); J.UI.banner(mon.name + '生氣了！攻擊變強了！', 'rage-banner'); }   // v0.9.3 生氣了 = 進入下一階段、攻擊 +20%
      G.brender(); G.bmsg(msg);
      // v4.2 佛格：進入新階段時換階段圖（phase_sprites）、播那一階段的台詞（phase_dialogs；第 3 階段那段說「這一段不計時。」）
      phDlg = hr.phaseUp && mon.phase_dialogs && mon.phase_dialogs[b.phase];
      if (hr.phaseUp && mon.phase_sprites && mon.phase_sprites[b.phase] && sc.setPhaseSprite) sc.setPhaseSprite(mon.phase_sprites[b.phase]);
      else if (hr.phaseUp && mon.phase_sprites && sc.stopPhaseAnim) sc.stopPhaseAnim();   // v4.2.8 沒有階段圖的階段（佛格第 3 階段）：多幀圖停在上一張單張圖（和改版前一樣）
      }
      if (b.over) setTimeout(G.bvictory, G.bwait(700));
      else if (phDlg && (G.data.dialogs || {})[phDlg]) { ctx.phaseDialogs = (ctx.phaseDialogs || []).concat([phDlg]); setTimeout(function () { G.say(phDlg, []).then(function () { G.bcommands(true); }); }, G.bwait(900)); }   // 測試用 phaseDialogs
      else setTimeout(function () { G.bcommands(true); }, G.bwait(500));
    };
    ctx.holdBar = !!(b.bars && (hr.transformed || hr.finalQ));   // v4.2.11 C2：打中特效播完前，框照舊是上一條（體力 0）
    G.brender();
    if (skill) G.skillFx(skill, use, function () { play(finish); }); else play(finish);
  };

  /** 技能特效（M3：JQ.SkillFx 程式畫；可跳過、減少動態效果）。沒有特效模組時直接往下 */
  G.skillFx = function (skill, use, done) {
    var sc = G.battleCtx && G.battleCtx.scene;
    if (J.SkillFx && sc && J.SkillFx.play) { J.SkillFx.play(sc, skill, use, done); return; }
    if (sc && use && (use.heal || use.eff === 'revive' || use.eff === 'guard')) sc.healEffect();
    done();
  };

  /** 不造成傷害的技能答對後的訊息 */
  G.skillText = function (skill, use) {
    var mon = G.battleCtx.mon, a = skill.arg || {}, n = skill.name + '！';
    switch (use.eff) {
      case 'heal': return n + '體力回復了 ' + use.heal + ' 點。';
      case 'heal_mp': return n + '回復體力和魔力了！';
      case 'heal_guard': {   // v4.2.5 第 2 輪：照 arg（全能祈福 r1／3 次／減半＝原句；希望之光 80%／2 次；金剛護體 30%／4 次／四成）
        // 第 4 輪（審查 L2）：防護會疊加（battle.js guard 取最多次數、最小倍率），次數與倍率讀戰鬥裡實際生效的值；沒有戰鬥狀態才照 arg
        //   （審查 L1）m＝0 說「都不會受傷」；不是整成的倍率說「傷害變成 X 倍」
        var CN = ['零', '一', '兩', '三', '四', '五', '六', '七', '八', '九', '十'], fx = (G.battleCtx.b && G.battleCtx.b.fx) || {};
        var gt = fx.guard > 0 ? fx.guard : (a.t || 3), gm = fx.guard > 0 ? fx.guardM : (a.m === undefined ? 0.5 : a.m), g10 = Math.round(gm * 10);
        return n + (a.r === undefined || a.r >= 1 ? '體力全滿！' : '體力回復了 ' + use.heal + ' 點。') +
          '接下來' + (CN[gt] || gt) + '次被打' + (gm === 0.5 ? '都減半。' : gm === 0 ? '都不會受傷。' :
          Math.abs(gm * 10 - g10) < 1e-9 && g10 >= 1 && g10 <= 9 ? '，傷害都只剩' + CN[g10] + '成。' : '，傷害變成 ' + gm + ' 倍。');
      }
      case 'shield': return n + '接下來答錯兩次，都不會受傷。';
      case 'assist': return n + '下一題會幫你刪掉一個錯選項。有計時的題目，時間也會變長！';
      case 'revive': return n + '這場累倒時，會馬上站起來。';
      case 'guard': return n + '接下來被打 ' + (a.t || 1) + ' 次，傷害變成一半。';
      case 'weaken': return n + mon.name + '變沒力氣了（' + (a.t || 1) + ' 次）。';
      case 'stun': return use.stunned ? n + mon.name + '下一次不能攻擊！' : n + mon.name + '這場已經停過一次，沒有效果。';
      case 'atk_up': return n + '接下來 ' + (a.t || 1) + ' 次攻擊變強了！';
      case 'charge': return n + '下一次攻擊會變超強！';
      case 'time_up': return use.offPower ? n + '接下來答對 ' + (a.t || 1) + ' 次，傷害變成 ' + use.offPower + ' 倍。' : n + '接下來 ' + (a.t || 1) + ' 題的時間變長了' + (a.atk ? '，也打得比較痛' : '') + '。';
      default: return n;
    }
  };

  G.bmonsterTurn = function (wrong) {
    var ctx = G.battleCtx, mon = ctx.mon, s = G.stats(), st = G.state;
    // v1.0：停止、閃過、逗笑、減弱、防護、劍士被打 ×0.9（48 號 2.5、F5）；頭目每進一個階段傷害 +20%（v0.9.3）
    var t = J.Battle.monsterTurn(ctx.b, mon, { def: s.def, trait: s.trait, wrong: wrong === true });
    ctx.lastHit = { dmg: t.damage, mult: t.mult, skipped: t.skipped };   // 測試用
    if (t.skipped) {
      G.bmsg(t.skipped === 'shield' ? '守護之盾擋住了，這次沒有受傷！' : t.skipped === 'stun' ? mon.name + '麻麻的，動不了！' : t.skipped === 'evade' ? '輕巧一轉，閃過了' + mon.name + '的攻擊！' : mon.name + '笑到忘了攻擊！');
      setTimeout(function () { G.bcommands(true); }, G.bwait(700));
      return;
    }
    var h = J.Battle.heroHurt(st, t.damage);
    var revived = h.ko ? J.Battle.tryRevive(ctx.b, st, s.maxHp) : 0;
    ctx.scene.hurtEffect();
    G.brender(); G.refreshHud();
    G.bmsg(mon.name + (t.mult > 1 ? '（生氣中）' : '') + '撞了過來！受到 ' + t.damage + ' 點傷害。' + (t.guarded ? '（擋住了一半）' : '') +
      (revived ? '　不倒祈願！又站起來了（體力 ' + revived + '）！' : ''));
    if (revived) ctx.scene.healEffect();
    G.save();
    if (h.ko && !revived) setTimeout(G.bko, G.bwait(900));
    else setTimeout(function () { G.bcommands(true); }, G.bwait(700));
  };

  G.bitems = function () {
    var ctx = G.battleCtx, st = G.state, D = G.data, h = J.UI.h;
    var usable = Object.keys(st.inventory).filter(function (id) { var it = D.items[id]; return it && st.inventory[id] > 0 && it.type === 'consumable' && (it.heal > 0 || it.mp > 0); });
    ctx.el.cmds.innerHTML = '';
    if (!usable.length) { G.bmsg('沒有可以用的道具。'); }
    usable.forEach(function (id) {
      var it = D.items[id];
      ctx.el.cmds.appendChild(h('button', { onclick: function () {
        var r = J.Character.useItem(st, id, D);
        if (!r.ok) { G.bmsg(r.reason === 'full' ? '體力是滿的，不用吃喔。' : '現在不能用。'); return; }
        if (id === 'snack' || it.pet) { st.pet.hearts += 1; }
        ctx.scene.healEffect();
        G.brender(); G.refreshHud();
        G.bmsg('用了' + it.name + '，體力回復 ' + r.healed + ' 點！');
        G.bcommands(false);
        setTimeout(G.bmonsterTurn, G.bwait(800));
      } }, [it.name + ' ×' + st.inventory[id]]));
    });
    ctx.el.cmds.appendChild(h('button.ghost', { onclick: function () { G.bcommands(true); } }, ['返回']));
    var f = ctx.el.cmds.querySelector('button'); if (f) f.focus();
  };

  G.bflee = function () {
    var ctx = G.battleCtx;
    G.bcommands(false);
    var tr = G.stats().trait || {};
    if (J.Battle.tryFlee(ctx.b.boss, null, !!tr.fleeSure)) {   // v1.0 船員：逃跑一定成功
      G.state.stats.battles.fled = (G.state.stats.battles.fled || 0) + 1;
      G.bmsg('順利逃開了！');
      setTimeout(function () { G.bend('fled'); }, G.bwait(700));
    } else {
      G.bmsg('逃不掉！');
      setTimeout(G.bmonsterTurn, G.bwait(700));
    }
  };

  G.bvictory = function () {
    var ctx = G.battleCtx, st = G.state, mon = ctx.mon;
    ctx.scene.wakeEffect();
    var lvl = st.player.level;
    var bond = J.Battle.bond(st);   // v0.9.3 親密度（番薯仔的愛心，隱藏屬性）：掉寶率、經驗值 +N%（不加金幣、畫面不說明）
    var s0 = G.stats(), vt = J.Battle.victoryTraits(ctx.b, s0.trait || {}, s0.maxMp);   // v1.0 吟遊詩人回魔、商人／生意興隆金幣、魔物大師朋友卡
    var vr = J.Battle.victoryReward(mon, G.coef(ctx.mapId), bond, vt.goldMult);
    // v0.9.3 C1：經驗值和金幣只在打倒怪物時給（怪物的 exp×地圖係數×親密度、gold）；戰鬥中答對不給
    var ans = J.Session.settleBattle(ctx.sess);   // 只有這場完成的每日小任務金幣、舊存檔的暫存經驗值
    J.Exp.addExp(st.player, vr.exp, G.data);
    st.player.coins += vr.gold;
    ctx.reward = { exp: vr.exp, coins: vr.gold + ans.daily, monsterGold: vr.gold, daily: ans.daily, bond: bond };   // 測試用
    var drops = J.Battle.rollDrops(mon, null, bond, (s0.trait && s0.trait.drop) || 1);   // v1.0 弓箭手掉寶率 ×1.5
    for (var si = 0; si < ((ctx.b.fx && ctx.b.fx.steal) || 0); si++) { var got = J.Battle.stealItem(mon); if (got) drops.push(got); }   // 神奇口袋
    // v1.1 試玩建議 S8：收集委託的掉落保底（連續 4 場沒掉，第 5 場一定掉；規則在 QuestLog.huntPity）
    var pity = J.QuestLog.huntPity(st, G.data.quests, mon, drops);
    pity.forEach(function (it) { drops.push(it); });
    ctx.pity = pity;   // 測試用
    if (vt.mp > 0) st.player.mp = Math.min(s0.maxMp, st.player.mp + vt.mp);
    if (vt.friend) { st.bestiary[mon.id] = st.bestiary[mon.id] || {}; st.bestiary[mon.id].friend = true; }   // 怪物朋友卡（魔物大師，第一批只記資料）
    ctx.traits = vt;   // 測試用
    drops.forEach(function (it) { J.Character.addItem(st, it, 1); });
    st.stats.battles.won = (st.stats.battles.won || 0) + 1;
    J.Bestiary.defeated(st, mon.id);   // 怪物名冊：打倒
    // v4.2 最終頭目（fob_king，ending＝Q_END_1）：不跳勝利結算畫面（經驗、金幣照算、直接入帳）→ D_FOG_KING_ASK → 選項 → D_FOG_KING_END → 結局 F1（大結局腳本 2.1 F0、〇節）
    var tmOnly = G.testOnlyBoss(ctx.mob);   // v4.2.10 T1：測試模式特別放出來的頭目（委託沒在進行）→ 打贏後拿掉「已打倒」（它的委託沒在進行，onBossDefeated 不會完成它；免得之後委託卡住）
    ctx.testOnly = tmOnly;   // 測試用
    if (mon.ending && J.Ending && J.EndingRules) {
      var hadKing = !!st.bosses[mon.id], endDone = J.QuestLog.onBossDefeated(st, G.data.quests, mon.id, G.data);
      if (tmOnly && !hadKing) delete st.bosses[mon.id];   // v4.2.10 T1
      J.EndingRules.afterFinalBoss(st, G.data.quests);   // 第九章、接下 Q_END_2
      ctx.won = true; ctx.endingQuests = endDone.map(function (r) { return r.id; });   // 測試用
      // 4b 夜班建議 5：結局分支照一般勝利補上升級提示（afterReward：onLevelUp＋橫幅）與回滿（打完佛格不帶著殘血進結局、回金包里）
      var endLevels = st.player.level - lvl;
      ctx.endingLevels = endLevels;   // 測試用
      if (endLevels > 0) G.afterReward(endLevels);
      J.Character.restoreFull(st, G.data);
      G.save();   // F0 結束先存一次（中途關網頁 → 下次從 F1 接）
      G.refreshHud();
      G.bmsg(mon.wake || '');
      ctx.el.cmds.innerHTML = '';
      J.Ending.finalBoss(G, ctx);
      return;
    }
    G.stopBgm(200);
    G.jingle(mon.boss && drops.length ? 'rare_item' : 'victory', null, null, 7000);
    var lines = [mon.wake, '經驗值 +' + ctx.reward.exp + '　金幣 +' + ctx.reward.coins];
    if (drops.length) lines.push('得到：' + drops.map(function (d) { return (G.data.items[d] || {}).name || d; }).join('、'));
    if (vt.mp > 0) lines.push('琴聲讓魔力回復 ' + vt.mp + ' 點');
    if (vt.friend) lines.push('拿到「' + mon.name + '」的怪物朋友卡！');
    G.bmsg(lines.join('　'));
    G.refreshHud();
    // v4.2.13 EB 風魔王（first_rewards）：第一次（onBossDefeated 之前看 bosses）另外給稱號、清風獎狀、風車徽章；每次都給當下職業的勳章（裁定第 7 點）。
    //   經驗、金幣上面已經照一般流程全額給了（重打也一樣）。存檔在下面的 G.save()：畢業收集冊多了東西 → G.albumNotice 跳「收進畢業收集冊了！」
    var firstWin = !st.bosses[mon.id], windR = null;
    if (mon.first_rewards && J.EndingRules && J.EndingRules.windVictory) {
      windR = J.EndingRules.windVictory(st, mon, firstWin, Date.now());
      var wl = [];
      if (windR.title) wl.push('稱號「' + windR.title + '」');
      if (windR.award || windR.medal) wl.push('「清風獎狀」「風車徽章」收進畢業收集冊了');
      if (windR.badge.got) wl.push('拿到' + ((G.data.jobs[windR.badge.job] || {}).name || windR.badge.job) + '的冒險者勳章');
      if (windR.legend) wl.push('稱號「傳說中的勇者」');
      if (wl.length) G.bmsg(lines.concat(wl).join('　'));
    }
    ctx.wind = windR;   // 測試用
    var done = [];
    var hadBoss = !!st.bosses[mon.id];   // v4.2.10 T1：測試模式放出來的頭目（tmOnly）打贏後把「已打倒」拿掉（它的委託沒在進行，onBossDefeated 不會完成它）
    if (mon.boss || mon.trial) done = J.QuestLog.onBossDefeated(st, G.data.quests, mon.id, G.data);   // v4.2（K7）五燈霧影 trial：也寫進 bosses、完成 Q_CV_3x（Q_POST_WIND＝kind boss、boss wind_king 也在這裡完成）
    if (tmOnly && !hadBoss) delete st.bosses[mon.id];   // 之後真的接到委託時頭目還會出現（auto_accept 的五燈霧影不會因為「已打倒」卡住）
    // 打贏了：獎勵、頭目委託馬上寫入存檔（頭目戰後的對話很長，這段時間關掉分頁也不會白打）。
    // ctx.won 之後不會再有答題或攻擊，所以不會重複領獎；按「繼續」時 G.bend 再存一次。
    ctx.won = true;
    G.save();
    var levels = st.player.level - lvl;
    // v4.1：一般怪也可指定每場勝利後的提醒（白鼻心沿用劇本組現有句子）。
    var after = mon.dialog_after ? function () { return G.say(mon.dialog_after, []); } : function () { return Promise.resolve(); };
    // v4.2.13 EB 風魔王：第一次＝dialog_after（D_WIND_LAST）→ dialog_after_first（D_WIND_END）→ 稱號 banner；重打＝dialog_after_again（D_WIND_AGAIN_WIN）取代
    if (mon.dialog_after_first || mon.dialog_after_again) {
      after = function () {
        if (!firstWin) return G.say(mon.dialog_after_again || mon.dialog_after, []);
        return G.say(mon.dialog_after, []).then(function () { return mon.dialog_after_first ? G.say(mon.dialog_after_first, []) : null; })
          .then(function () { if (windR && windR.title) J.UI.banner('稱號「' + windR.title + '」！'); });
      };
    }
    if (!(mon.boss || mon.elite) && mon.dialog_after_once && (G.data.dialogs || {})[mon.dialog_after_once] && !(st.flags && st.flags['seen_' + mon.dialog_after_once])) {   // v4.0 東部（71 號 4.11）：第一次清醒後播一次
      after = function () { if (!st.flags || typeof st.flags !== 'object') st.flags = {}; st.flags['seen_' + mon.dialog_after_once] = true; G.save(); return G.say(mon.dialog_after_once, []); };
    }
    var h = J.UI.h;
    ctx.el.cmds.innerHTML = '';
    var btn = h('button.primary', { onclick: function () {
      btn.disabled = true;
      after().then(function () {
        G.bend('win');
        G.afterReward(levels);
        var chain = Promise.resolve();
        done.forEach(function (qr) { chain = chain.then(function () { return G.questDone(qr.id, qr, G.mapScene, 0); }); });
      });
    } }, ['繼續 ▶']);
    ctx.el.cmds.appendChild(btn);
    setTimeout(function () { btn.focus(); }, 30);
  };

  G.bko = function () {
    var ctx = G.battleCtx;
    G.bmsg('累倒了……');
    G.stopBgm(200);
    G.jingle('faint', null, 'hurt', 7000);
    G.say('D_FAINT', [{ who: 'pet', text: '我們累倒了……先回旅店休息一下吧。' }, { who: 'pet', text: '沒關係！金幣和道具都還在喔。' }]).then(function () { G.bend('ko'); });
  };

  G.bend = function (result) {
    var ctx = G.battleCtx;
    if (!ctx || ctx.over) return;
    ctx.over = true;
    // v0.9.3 逃跑、累倒：不給經驗值和金幣（只給這場完成的每日小任務金幣；打贏時 bvictory 已經給過，這裡是 0）
    var late = J.Session.settleBattle(ctx.sess);
    ctx.lateDaily = late.daily;   // 測試用
    if (late.levels > 0) setTimeout(function () { G.afterReward(late.levels); }, 900);
    if (ctx.ui) ctx.ui.close(true);
    J.TTS.stop();
    G.phaser.scene.stop('Battle');
    J.HUD.show(true);
    G.refreshHud();
    setTimeout(G.onResize, 50);   // v1.1 畫面品管 4：離開直放戰鬥的版面，HUD 出現後重新量高度
    if (result === 'ko') {
      var to = J.Character.knockout(G.state, G.data, { map: 'M01', x: undefined, y: undefined });
      G.save();
      G.phaser.scene.wake('Map', { result: 'ko', mob: ctx.mob });
      G.refreshHud();
      if (to) G.mapScene.scene.restart({ mapId: to.map, x: to.x, y: to.y, facing: 'down' });
      return;
    }
    G.save();
    G.phaser.scene.wake('Map', { result: result, mob: ctx.mob });
    if (G.mapScene) G.bgm(J.MapInfo.bgmFor(G.mapScene.map));   // 回到地圖音樂
  };

  /** 旅店休息：畫面慢慢變暗，播旅店短曲，播完才亮回來（沒有音樂時約 1.5 秒） */
  G.innRest = function (label) {   // v1.2：泡溫泉時 label＝「♨️ 泡湯中……」
    return new Promise(function (resolve) {
      G.busy = true;
      var veil = J.UI.h('div.inn-veil', { 'aria-hidden': 'true' }, [J.UI.h('div', { text: label || '💤 休息中……' })]);
      document.getElementById('ui').appendChild(veil);
      setTimeout(function () { veil.classList.add('on'); }, 20);
      G.stopBgm(400);
      if (J.Ambience) J.Ambience.innRest(true);   // v3.0.1（86 號 #7）休息時夜晚蟲鳴
      G.jingle('inn_rest', function () {
        if (J.Ambience) J.Ambience.innRest(false);
        veil.classList.remove('on');
        setTimeout(function () {
          if (veil.parentNode) veil.parentNode.removeChild(veil);
          G.busy = false;
          if (G.mapScene) G.bgm(J.MapInfo.bgmFor(G.mapScene.map));
          resolve();
        }, 450);
      }, 'levelup', 8000);
    });
  };

  /** 拿到珍貴道具（職業武器、頭目掉落、名冊獎勵）時的短曲 */
  G.rareItem = function () { G.jingle('rare_item', null, 'chest'); };

  /**
   * v0.7：資料與圖檔不是同一版（瀏覽器快取到舊檔：背景尺寸≠格子數×32，或背景圖已經換掉讀不到）。
   * 顯示「遊戲剛更新，請重新整理」並提供重新整理按鈕；同一次開遊戲只問一次。
   */
  G.versionIssues = [];
  G.versionMismatch = function (info) {
    G.versionIssues.push(info);
    console.warn('[版本] 地圖資料和圖檔不是同一版：', info);
    if (G.versionAsked) return;
    G.versionAsked = true;
    setTimeout(function () {
      J.UI.confirm('遊戲剛更新了！請按「重新整理」，載入最新的地圖。（進度已經自動存好，不會不見。）', '重新整理', '等一下').then(function (yes) {
        if (!yes) return;
        Promise.resolve(G.state ? G.save(true) : null).then(function () { location.reload(); }, function () { location.reload(); });
      });
    }, 300);
  };

  // ---------------------------------------------------------------- 台灣世界地圖
  G.openWorldMap = function () {
    if (!G.state) return;
    J.WorldMapUI.open(G, function (region) {
      var e = J.WorldMap.entry(region, G.data.maps);
      if (!e || !G.data.maps[e.map]) { J.UI.toast('這個地區還在準備中。'); return; }
      J.Audio.play('warp');
      G.changeMap(e.map, e.x, e.y, 'down');
    });
  };

  // ---------------------------------------------------------------- 存檔碼、刪檔
  G.importCode = function (code) {
    J.SaveCode.importAny(code).then(function (r) {
    if (!r.ok) { J.UI.toast('讀取失敗：' + r.error, 4000); return; }
    J.UI.confirm('確定要用這個存檔碼（' + r.state.player.name + '・等級 ' + r.state.player.level + '）覆蓋目前的進度嗎？', '覆蓋', '取消').then(function (y) {
      if (!y) return;
      G.state = r.state;
      G.save(true).then(function () { location.reload(); });
    });
    });
  };

  /** v1.0.1 家長設定：還原升級前（v0.9）的存檔 → 重新整理（讀檔時照常再升級一次）。重新整理前不能再存檔，不然會蓋掉剛還原的 */
  G.restoreBackup = function () {
    clearInterval(G.tickTimer);
    G.restoring = true;
    return G.provider.restoreBackup(SLOT).then(function (r) {
      if (!r.ok) { G.restoring = false; G.tickTimer = setInterval(G.tick, 1000); J.UI.toast('還原失敗，原本的存檔沒有變動。'); return r; }
      G.state = null;
      setTimeout(function () { location.reload(); }, 200);
      return r;
    });
  };

  G.deleteSave = function () {
    clearInterval(G.tickTimer);
    G.provider['delete'](SLOT).then(function () { G.state = null; location.reload(); });
  };

  // ---------------------------------------------------------------- 遊玩時間
  G.tick = function () {
    var st = G.state;
    if (!st) return;
    if (document.visibilityState === 'hidden') { J.Playtime.pause(st.playtime); return; }
    // v4.2 大結局（約 4 分鐘）不算每日遊玩時間、不會被「時間到」打斷（大結局腳本 G3，老闆同意）：計時停在這裡，結束後從 0 接著算
    if (G.inEnding) { J.Playtime.pause(st.playtime); G.endingTicks = (G.endingTicks || 0) + 1; return; }
    var now = Date.now();
    if (J.Daily.ensure(st.daily, now)) J.UI.toast('新的一天！每日小任務換新了。', null, { defer: true });   // v1.4.1：題目、戰鬥、對話開著時先等，關掉才出現（不蓋題目）
    var ev = J.Playtime.tick(st.playtime, st.settings, now);
    // 今日上限：不在冒險途中硬擋——戰鬥、對話、題目或其他視窗開著時先記著，結束後才顯示（上限本身不變）
    if ((ev.indexOf('limit') >= 0 || G.limitPending) && !G.limitHandle) {
      // 打贏後（勝利畫面、戰後對話）inBattle() 已是 false，但戰鬥還沒結束：一樣等到按「繼續」之後
      // v0.9.3：放大地圖（passMove 視窗）開著時還能走，不能拿來延後上限 → 用 blocksMove()，顯示上限前先關掉放大地圖
      // v1.0 立志小考（G.inTrial）考試中不會被每日上限打斷，考完才顯示
      if (G.inTrial || G.inBattle() || (G.battleCtx && !G.battleCtx.over) || G.busy || J.UI.blocksMove() || (G.mapScene && G.mapScene.transitioning)) { G.limitPending = true; }
      else if (J.Playtime.isOverLimit(st.playtime, st.settings, now)) { G.limitPending = false; G.save(); J.UI.closeLoadBars && J.UI.closeLoadBars(); J.UI.closePassMove(); J.Settings.limitScreen(G); return; }
      else G.limitPending = false;
    }
    if (ev.indexOf('rest') >= 0) { if (G.inTrial) G.restPending = true; else J.Settings.restReminder(); }
    else if (G.restPending && !G.inTrial) { G.restPending = false; J.Settings.restReminder(); }
    if (now - G.lastSave > 30000) G.save();
  };
  document.addEventListener('visibilitychange', function () { if (G.state) { J.Playtime.pause(G.state.playtime); if (document.visibilityState === 'hidden') G.save(); } });

  // ---------------------------------------------------------------- 測試用（自動化測試會呼叫；一般遊玩用不到）
  G.debug = {
    state: function () { return G.state; },
    mapId: function () { return G.mapScene && G.mapScene.mapId; },
    player: function () { var p = G.mapScene && G.mapScene.p; return p ? { x: p.tx, y: p.ty, moving: p.moving } : null; },
    walkTo: function (x, y) { return G.mapScene.walkTo(x, y, G.mapScene.interactableAt(x, y)); },
    exits: function () { return (G.mapScene.map.exits || []).slice(); },
    chests: function () { return (G.mapScene.map.chests || []).map(function (c) { return { id: c.id, x: c.x, y: c.y, opened: !!G.state.chests[c.id] }; }); },
    npcs: function () { return G.mapScene.npcs.map(function (n) { return { id: n.data.id, x: n.data.x, y: n.data.y }; }); },
    animals: function () { return (G.mapScene.animals || []).map(function (a) { return { id: a.spec.id, x: a.tx, y: a.ty, area: a.spec.area, moving: a.moving }; }); },
    monsters: function () { return G.mapScene.monsters.filter(function (m) { return m.active; }).map(function (m) { return { id: m.id, x: m.tx, y: m.ty }; }); },
    /** 讓最近的怪物走到主角面前（觸發和真的碰到一樣的戰鬥流程） */
    encounter: function () {
      var sc = G.mapScene, act = sc.monsters.filter(function (m) { return m.active && !m.boss; });
      if (!act.length) return false;
      var m = act[0];
      sc.tweens.killTweensOf(m.sprite);
      m.bob = null;
      m.moving = false; m.nextMove = sc.time.now + 60000;
      m.tx = sc.p.tx; m.ty = sc.p.ty;
      m.sprite.setPosition(sc.player.x, sc.player.y);
      sc.encounterCooldown = 0;
      return true;
    },
    inBattle: function () { return !!(G.battleCtx && !G.battleCtx.over && G.battleCtx.b); },
    currentQuestion: function () {
      if (G.inTrial && G.inTrial.cur) { var tq = G.inTrial.cur; return { id: tq.id, type: tq.type, answer: tq.answer, options: tq.options, subject: tq.subject, trial: true }; }   // v1.0 立志小考（選項打亂後的答案）
      var s = (G.battleCtx && !G.battleCtx.over && G.battleCtx.sess) || G._lastSess;
      return s && s.q ? { id: s.q.id, type: s.q.type, answer: s.q.answer, options: s.q.options, subject: s.q.subject } : null;
    },
    teleport: function (mapId, x, y) { G.changeMap(mapId, x, y, 'down'); },
    /** 讓頭目移到主角旁邊（頭目要在委託進行中才會出現） */
    encounterBoss: function () {
      var sc = G.mapScene, b = sc.monsters.filter(function (m) { return m.active && m.boss; })[0];
      if (!b) return false;
      sc.tweens.killTweensOf(b.sprite);
      b.sprite.setPosition(sc.player.x, sc.player.y);
      sc.encounterCooldown = 0;
      return true;
    },
    setQuest: function (id, status) { G.state.quests[id] = { status: status, progress: 0 }; G.save(); },
    setHp: function (hp) { G.state.player.hp = hp; G.refreshHud(); },
    battle: function () { var c = G.battleCtx; return c && c.b ? { hp: c.b.hp, maxHp: c.b.maxHp, phase: c.b.phase, boss: c.b.boss, over: c.over, bar: c.b.bar || 0, bars: c.b.bars ? c.b.bars.slice() : null, finalQ: !!c.b.finalQ } : null; },   // v4.2.11 三條血：bar＝第幾條、bars＝每條上限、finalQ＝佛格最後一題
    heroTexture: function () { return G.mapScene && G.mapScene.player.texture.key; },
    openWorldMap: function () { G.openWorldMap(); },
    /** 前景（上層格 'U'）示範：把主角所在格與上面兩格改成上層格，重新載入地圖，主角就會被前景擋住並顯示剪影 */
    fgDemo: function () {
      var sc = G.mapScene, m = sc.map, x = sc.p.tx, y = sc.p.ty;
      m.grid = m.grid.map(function (row, ry) {
        if (ry < y - 2 || ry > y) return row;
        var a = row.split('');
        for (var rx = x - 1; rx <= x + 1; rx++) if (a[rx] && sc.walkable(rx, ry) && !J.World.exitAt(m, rx, ry)) a[rx] = 'U';
        return a.join('');
      });
      sc.scene.restart({ mapId: sc.mapId, x: x, y: y, facing: 'down' });
      return true;
    },
    ghostVisible: function () { return !!(G.mapScene && G.mapScene.ghost && G.mapScene.ghost.visible); },
    seeMonsters: function (n, defeatedTimes) {
      J.Bestiary.split(G.data.monsters, G.data.maps).all.slice(0, n).forEach(function (id) { var r = J.Bestiary.rec(G.state, id); r.seen = Math.max(r.seen, 1); if (defeatedTimes) r.defeated = Math.max(r.defeated, defeatedTimes); });
      G.save();
    },
    musicLog: function () { return G.musicLog.slice(); },
    mapLoadLog: function () { return G.mapLoadLog.slice(); },
    /** 效能：目前 FPS（Phaser 量測）、畫面物件數、鏡頭附近的怪物數、背景分塊數 */
    perf: function () { var p = G.mapScene ? G.mapScene.perfInfo() : {}; p.fps = G.phaser ? Math.round(G.phaser.loop.actualFps * 10) / 10 : 0; return p; },
    camera: function () { var c = G.mapScene.cameras.main, v = c.worldView; return { x: v.x, y: v.y, w: v.width, h: v.height, mapW: G.mapScene.size.w * C.TILE, mapH: G.mapScene.size.h * C.TILE }; },
    bigPilot: function () { return G.bigPilot || null; },
    gateAsks: function () { return G.gateAsks || 0; },
    monsterTiles: function () { return G.mapScene.monsters.filter(function (m) { return m.active; }).map(function (m) { return { id: m.id, idx: m.idx, x: m.tx, y: m.ty, visited: m.visited || 0, area: m.spawn.area }; }); },
    setLevel: function (lv) { G.state.player.level = lv; J.Character.restoreFull(G.state, G.data); G.refreshHud(); }
  };

  // 讓 debug.currentQuestion 在委託／寶箱時也找得到題目
  var origAsk = J.Quiz.ask;
  J.Quiz.ask = function (o) { G._lastSess = o.session; return origAsk(o); };

  window.JQ = window.JQ || {};
  window.JQ.Game = G;
})();
