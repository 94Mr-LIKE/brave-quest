/*
 * 遊戲設定常數（可調參數集中在這裡）
 * 改這裡的數字不需要動其他程式；node 測試也讀這份。
 */
(function () {
  'use strict';
  var CONFIG = {
    GAME_TITLE: '勇者大冒險',
    VERSION_LABEL: 'v4.2.14',   // v4.2.14 光柱裡的風之傳送陣改成貼在地上的橢圓光環（對準地上的符文圈）   // v4.2.13 最終隱藏頭目風魔王與風魔王殿、光柱傳送陣、專屬戰鬥曲、打敗風魔王拿當下職業的勳章、清風獎狀與風車徽章   // v4.2.12 畢業收集冊（破關的勇者之證和勳章都收在這裡）、轉職就有證書（證書冊）、玉山之巔的王座與巨大佛格（佛格戰播專屬曲）   // v4.2.11 頭目三條血與變身（打完一條變身、體力回滿，佛格保留最後一題）、戰鬥畫面怪物會動（多幀圖逐格播）   // v4.2.10 測試模式全面解鎖（燈亮、看得到打得到最後頭目、轉職小考不限次數、接委託不看前置）、星光雲庭北口出口光圈對齊拱門、光柱下沒有落葉與方塊、星光雲庭野怪 6→17 隻   // v4.2.9 野怪閃得過（窄路畫寬到 3 格）、手機出口不被按鈕蓋住、站名不疊候車亭、轉職清單露出神像、寶箱與 NPC 位置、洞窟小地圖   // v4.2.8 舊地圖全面清查：主角不可以走到物件上、通道至少 2 格寬、看起來能走的地方要能通過（美術重畫一格寬的必經路）   // v4.2.7 燈座火盆、樹幹、提燈、石頭不可走（老闆截圖：主角站在火盆裡）   // v4.2.6 地圖修正（老闆退回：新地圖逐張重查；門檻出口、路加寬、燈換美術圖、站名清楚、背景重畫）   // v4.2.5 3 轉高級職業（神之手、天地雷鳴士、勇者）   // v4.2.4 小洞窟補怪、中橫雪鏈告示牌擋路、手機對話框字幕條、測試模式雲階與黑熊保護區   // v4.2.3 雪山洞窟、峭壁谷、補回野怪、警車   // v4.2.2 雲之深層丁案、轉職成長甲案   // v4.2.1 南部台語與老闆錄音換入、用詞統一   // v4.2 玉山・霧之洞窟・終章（之前是 VERSION_LABEL: 'v4.0'；v4.0.1、v4.1 漏改）   // v4.0 東部（之前是 VERSION_LABEL: 'v3.0'）   // v3.0 南部（之前是 VERSION_LABEL: 'v2.2'）   // v2.2 題庫擴充（之前是 VERSION_LABEL: 'v2.1', 中級職業）   // v2.1 中級職業（之前是 VERSION_LABEL: 'v2.0', 中部）   // v2.0 中部（之前是 v1.4）   // v1.4 桃竹章（之前是 v1.3.1）   // v1.3.1 台語氣象諺語（之前是 'v1.3'）   // v1.3 台北章（之前是 VERSION_LABEL: 'v1.2', 第二章）   // 給人看的版本（設定頁「關於本遊戲」）；網址快取用的版本號是 data/version.js 的 JQ_VERSION（內容雜湊）

    // 畫面：邏輯格子 32px、內部解析度 640×360（16:9）
    TILE: 32,
    VIEW_W: 640,
    VIEW_H: 360,

    // 地圖上角色的顯示高度（sprites.js 有 mapH 時以 sprites.js 為準）
    MAP_MONSTER_H: 40,     // 一般怪物在地圖上的高度（戰鬥圖約 96px，地圖上縮到約 40px）
    MAP_BOSS_H: 64,        // 頭目在地圖上的高度（戰鬥圖約 160px）
    STEP_MS: 210,          // 走一格的時間（毫秒）

    // 戰鬥
    BOSS_DAMAGE_MULT: 1.3,
    // v4.2.11 頭目三條血：每次變身（第 1→2 條、第 2→3 條）主角魔力回復「最大魔力 × 這個比例」（不超過上限；技術長定案 0.5）
    BOSS_TRANSFORM_MP_REGEN: 0.5,
    // 戰鬥背景：maps.js 的 battle_bg 若對得到 assets/battle/bb_<名稱>.png 就用它；否則用這張「地圖 ID → 戰鬥背景」對照表
    BATTLE_BG_BY_MAP: { M17: 'railway', M18: 'rushfield', M19: 'lanternlane', M20: 'levee', M21: 'anping', M22: 'taijiang', M23: 'pineapple', M24: 'anping', M25: 'pacific', M26: 'grass', M27: 'grass', M28: 'grass', M29: "pacific_east", M30: "alpine", M31: "grass", M32: "forest", M33: "alpine", M34: "alpine", M35: "alpine", M36: "alpine", M37: "fogcave", M38: "fogcave", M39: "fogcave", M40: "fogcave", M41: "summit", M42: "cloudsea", M43: "cloudsea", M44: "cloudsea", M45: "fogcave", M15: 'reservoir', M16: 'windcity', M52: 'tea', M13: 'tea', M12: 'city', M53: 'hotspring', M54: 'city', M01: 'harbor', M02: 'grass', M03: 'volcano', M04: 'forest', M05: 'swamp', M06: 'cave', M07: 'cave', M08: 'badlands', M09: 'town', M10: 'castle', M11: 'castle', MT1: 'town', M46: 'grass', M47: 'harbor', M48: 'mine', M49: 'coast', M14: 'coast', M50: 'paddy', M51: 'coldspring', M55: "qbgorge", M56: "cloudsea" },   // v0.9.5 MT1 慈護宮正殿：沒有怪物、不會遇敵（地圖組建議 town）；v1.1 第一章（59 號 4.6 ④）竹子湖 grass、基隆港 harbor、金瓜石 mine（2026-10-24 美術交 bb_mine 礦坑，原本暫用 cave）；v1.2 第二章戰鬥背景（美術 2026-10-24 交件）：草嶺古道、頭城礁溪 coast，三星 paddy，蘇澳南方澳 coldspring；v1.3 台北章戰鬥背景（美術 2026-10-24 交 bb_tea、bb_hotspring、bb_city）：坪林、貓空 tea，台北城、信義 city，北投 hotspring
    // 注意：maps.js 的 battle_bg 比這張表優先（G.battleBgFor：怪物 battle_bg → 地圖 battle_bg → 這張表）。M01 地圖是 grass，所以迷霧章魚在 monsters.js 指定 battle_bg: "harbor"
    // 舊名稱 → 現有的戰鬥背景
    BATTLE_BG_ALIAS: { rock: 'badlands', castle_top: 'castle', field: 'grass', village: 'harbor', hill: 'badlands' }, // 頭目戰時主角傷害倍率（頭目戰後段偏長，用這個縮短；1 = 不加成）
    MONSTER_RESPAWN_MS: 30000,

    // 虛擬搖桿
    JOYSTICK_SIZE: 150,    // 搖桿底座直徑（px，CSS 像素）
    JOYSTICK_DEADZONE: 0.25, // 拖不到這個比例不會走
    TOUCH_BUTTON_SIZE: 76  // A/B 鍵直徑（至少 64px）
  };
  if (typeof window !== 'undefined') { window.JQ = window.JQ || {}; window.JQ.CONFIG = CONFIG; }
  if (typeof module !== 'undefined') module.exports = CONFIG;
})();
