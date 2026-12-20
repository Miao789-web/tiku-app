/* =========================================================
 * app.js — 页面渲染与交互
 * ---------------------------------------------------------
 * 页面：home 首页 / capture 拍照 / crop 裁剪 / confirm 确认
 *      bank 题库 / point 考点详情 / review 复习 / settings 设置
 * ========================================================= */
(function () {
  const view = document.getElementById('view');
  const topbar = document.getElementById('topbar');
  const sheetRoot = document.getElementById('sheet-root');
  const esc = Util.esc;

  /* =========================================================
   * 全局状态
   * ======================================================= */
  const S = {
    page: 'home',
    params: {},
    stack: [],
    session: null,        // { images:[], subject, grade, stage }
    drafts: [],
    aiFallback: '',
    defaults: { subject: '数学', grade: '五年级', term: '上册', version: '苏教版' },
    imgUrls: {},          // assetId -> objectURL
    open: {},             // questionId -> 思路/原图是否展开
    openImg: {},          // questionId -> 配图区是否展开（undefined 时有配图的题默认展开）
    openSol: {},          // questionId -> 入库题的解题思路是否展开（默认折叠）
    solEditQ: null,       // 题库卡片里正在原地编辑思路的题目 id
    solEdit: null,        // 确认页正在原地编辑思路的题下标
    cache: { same: {} },  // same: questionId -> 同考点历史题缓存
    dcalc: { showAns: false, t0: null, acc: 0, tick: null, base: '00:00', paused: false, overtime: false, left: 0, end: 0, total: 0, ot0: 0, otPause: 0 },  // 每日计算 UI 状态
    dcalcPick: '',        // 每日计算设置里临时选的年级
    dcalcDirty: false,
    bank: { subject: '全部', grade: '全部', keyword: '', status: '全部', type: '全部', difficulty: '', unit: '', point: '', lesson: '', practice: '', ptype: '', page: '', multiUnit: [], multiPoint: [] },
    imgSel: {},          // 配图弹层里已勾选的图下标
    _bf: null,           // 筛选弹层的草稿状态
    _lassMode: 'q',      // 改课时弹层：q=按题目、point=按考点
    _lassSel: {},        // 改课时弹层里已勾选的题目 id
    batch: { on: false, set: {} },   // 题库批量选择模式：set 为题目 id 集合
    jpSel: { on: false, set: {} },   // 讲评页批量选择（标为已讲评）
    jpLast: null,                    // 上一次「标为已讲评」的一批（供撤回）
    jpTags: false,                   // 讲评页是否显示题卡标签（默认不显示，观课时页面更干净）
    reviewCfg: { subject: '全部', scope: 'due', limit: 10 },
    review: null,
    dcExpand: false,                 // 每日计算设置：是否展开（设置过之后默认折叠）
    kb: { open: false, target: null, more: false, upper: true },  // 数学键盘状态
    room: { msgs: [], open: false, err: '', view: 'main', recordLimit: 3, replyingTo: '', replyDraft: '', desktop: false, gdel: [] },   // v1.56/57 教室消息
    // v1.61.0：确认页通用撤销/恢复栈。undo/redo 每一项 = 一份操作前草稿快照；
    // qid/doc 仅「保存并入库」有值，撤销时删题库题、恢复时按 doc 重建（保留 id）。
    hist: { undo: [], redo: [], docs: {} }
  };

  (function loadDefaults() {
    try {
      const d = JSON.parse(localStorage.getItem('tiku.defaults') || 'null');
      if (d && d.subject) S.defaults = Object.assign(S.defaults, d);
      const r = JSON.parse(localStorage.getItem('tiku.reviewCfg') || 'null');
      if (r) S.reviewCfg = Object.assign(S.reviewCfg, r);
      S.jpTags = localStorage.getItem('tiku.jp.tags') === '1';
    } catch (e) {}
  })();

  function saveDefaults() {
    localStorage.setItem('tiku.defaults', JSON.stringify(S.defaults));
    localStorage.setItem('tiku.reviewCfg', JSON.stringify(S.reviewCfg));
  }

  /* =========================================================
   * 导入草稿（确认页未入库时的自动保存 / 恢复）
   * ======================================================= */
  const DRAFT_KEY = 'tiku.draft';
  const DRAFT_BAK_KEY = 'tiku.draft.bak';   // v1.44.0：草稿历史备份（最近 3 份，防导入覆盖丢题）

  function readDraftStore() {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); }
    catch (e) { return null; }
  }

  function clearDraftStore() {
    try { localStorage.removeItem(DRAFT_KEY); } catch (e) {}
  }

  /** 草稿内容指纹：题数＋每题文本/答案/配图数，用来判断「这次保存是不是换了内容」 */
  function draftSig(d) {
    return (d && d.drafts ? d.drafts : []).map(function (x) {
      return (x.text || '').slice(0, 40) + '|' + (x.answer || '') + '|' + (x.images || []).length;
    }).join('#');
  }

  function readDraftBaks() {
    try { return JSON.parse(localStorage.getItem(DRAFT_BAK_KEY) || '[]') || []; } catch (e) { return []; }
  }

  /** 覆盖前把上一份草稿存进历史（最多 3 份；存不下时去掉配图再存） */
  function pushDraftBak(prev) {
    if (!prev || !(prev.drafts || []).length) return;
    let list = readDraftBaks();
    const sig = draftSig(prev);
    if (list.some(function (x) { return x.sig === sig; })) return;   // 同样内容不重复存
    list.unshift({ at: prev.savedAt || Date.now(), n: prev.drafts.length, sig: sig, withImg: true, data: prev });
    list = list.slice(0, 3);
    for (let t = 0; t < 3; t++) {
      try { localStorage.setItem(DRAFT_BAK_KEY, JSON.stringify(list)); return; }
      catch (e) {   // 存不下：去掉备份里的配图/图形池再试
        list.forEach(function (x) {
          if (!x.withImg) return;
          x.withImg = false;
          x.data.drafts.forEach(function (d) { d.images = []; });
          x.data.pool = [];
        });
      }
    }
  }

  /* ---------- v1.45.0：每批导入各带一份练习信息（章节/课时/练习名/类型/页码），互不干扰 ---------- */
  function newBatchId() {
    return 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }
  /** 会话当前的「本批练习信息」快照 */
  function sessionMeta(s) {
    s = s || S.session || {};
    return {
      subject: s.subject || S.defaults.subject,
      grade: s.grade || S.defaults.grade,
      unit: s.unit || '',
      lesson: s.lesson || '',
      batchName: s.batchName || '',
      batchDate: s.batchDate || '',
      practiceType: s.practiceType || '',
      pageNo: s.pageNo || ''
    };
  }
  /** 给草稿盖上本批信息（之后改表单也只作用于本批，不回头改老草稿） */
  function stampDraftMeta(d, s) {
    s = s || S.session || {};
    if (!s.batchId) s.batchId = newBatchId();
    d.meta = sessionMeta(s);
    d.batchId = s.batchId;
    return d;
  }
  /** 这道题入库该用哪套练习信息：自己有就用自己那套，老草稿才回退到当前会话 */
  function draftMetaOf(d) {
    if (d && d.meta && typeof d.meta === 'object') {
      const m = Object.assign({}, d.meta);
      if (!m.subject) m.subject = (S.session && S.session.subject) || S.defaults.subject;
      if (!m.grade) m.grade = (S.session && S.session.grade) || S.defaults.grade;
      return m;
    }
    return sessionMeta(S.session);
  }

  /** 本批（新导入的）草稿统一用表单里最新的练习信息；老草稿不动 */
  function syncCurBatchMeta(s) {
    s = s || S.session;
    if (!s) return;
    const m = sessionMeta(s);
    (S.drafts || []).forEach(function (d) {
      if (d.batchId && d.batchId === s.batchId) d.meta = Object.assign({}, m);
    });
  }

  function storeDraft() {
    if (!S.session || !S.drafts.length) return;
    const s = S.session;
    syncCurBatchMeta(s);
    const plain = S.drafts.map(function (d) {
      return {
        no: d.no, text: d.text, subs: d.subs || [], options: d.options || [],
        answer: d.answer || '', solution: d.solution || '',
        meta: d.meta || null, batchId: d.batchId || '',
        type: d.type, difficulty: d.difficulty,
        images: d.images || [], point: d.point || '', pointId: d.pointId || '',
        pointUnit: d.pointUnit || '', points: d.points || [],
        lesson: d.lesson || '',
        reviewUnits: draftReviewUnits(d),
        confidence: d.confidence || 0, needsConfirm: !!d.needsConfirm,
        pointUser: !!d.pointUser
      };
    });
    const data = {
      subject: s.subject, grade: s.grade, unit: s.unit || '',
      reviewOf: '',
      batchName: s.batchName || '', batchDate: s.batchDate || '',
      practiceType: s.practiceType || '', pageNo: s.pageNo || '',
      pool: (s.imgPool || []).slice(),
      savedAt: Date.now(), drafts: plain
    };
    /* v1.44.0：内容变了就先备份上一份（导入覆盖、手滑丢弃都能找回） */
    const prev = readDraftStore();
    if (prev && (prev.drafts || []).length && draftSig(prev) !== draftSig(data)) pushDraftBak(prev);
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(data));
    } catch (e) {
      // 图形太多存不下：先只去掉图形池再存一次
      try {
        data.pool = [];
        localStorage.setItem(DRAFT_KEY, JSON.stringify(data));
      } catch (e2) {
        // 还不行：题目配图也去掉（文字和考点不丢）
        try {
          data.drafts.forEach(function (d) { d.images = []; });
          localStorage.setItem(DRAFT_KEY, JSON.stringify(data));
          if (!S._draftImgWarn) {
            S._draftImgWarn = true;
            UI.toast('草稿过大，配图未存入草稿', 2600);
          }
        } catch (e3) { /* 存不下就算了 */ }
      }
    }
  }

  /** 草稿快照 → 内存草稿数组（恢复、导入前带上旧草稿都用它） */
  function draftsFromStoreData(d) {
    const legacyMeta = {
      subject: (d && d.subject) || '', grade: (d && d.grade) || '',
      unit: (d && d.unit) || '', lesson: (d && d.lesson) || '',
      batchName: (d && d.batchName) || '', batchDate: (d && d.batchDate) || '',
      practiceType: (d && d.practiceType) || '', pageNo: (d && d.pageNo) || ''
    };
    const legacyBid = 'b' + ((d && d.savedAt) || 0);
    return ((d && d.drafts) || []).map(function (x) {
      const dd = Object.assign({
        key: Util.uid('d'), imgIndex: 0, subs: [], options: [],
        images: [], aiPending: false, pointUser: false
      }, x);
      // 老草稿：整批只有一个 reviewOf → 迁到每道题上（之后可逐题改）
      if (!Array.isArray(dd.reviewUnits)) dd.reviewUnits = (x.reviewOf || d.reviewOf) ? [x.reviewOf || d.reviewOf] : [];
      // v1.45.0：没有分批判信息的旧草稿，用快照里那套整批信息补上，之后新导入不覆盖它
      if (!dd.meta) dd.meta = Object.assign({}, legacyMeta);
      if (!dd.batchId) dd.batchId = legacyBid;
      return dd;
    });
  }

  /** 离开确认页前询问：保存草稿 / 不保存 / 取消 */
  function askDraftChoice() {
    return new Promise(function (resolve) {
      UI._resolve = resolve;
      UI.sheet({
        title: '还没入库',
        body: '<p style="font-size:14px;line-height:1.7;color:var(--ink-2);margin-bottom:14px">' +
          '当前编辑的 ' + S.drafts.length + ' 道题还没入库，要保存成草稿吗？保存后可在首页恢复继续入库。</p>' +
          '<button class="btn primary block" data-act="draft:keep">保存草稿并返回</button>' +
          '<button class="btn ghost block mt8" data-act="draft:drop">不保存，直接返回</button>' +
          '<button class="btn soft block mt8" data-act="draft:stay">取消，继续编辑</button>'
      });
    });
  }

  /* =========================================================
   * 每日计算（首页）：按学期设置的年级 + 教材进度（周次）+ 工作日自动刷新 5 道计算题
   * ======================================================= */
  const DCALC_KEY = 'tiku.dcalcCfg';

  function readDcalcCfg() {
    try { return JSON.parse(localStorage.getItem(DCALC_KEY) || 'null'); } catch (e) { return null; }
  }
  function saveDcalcCfg(cfg) {
    try { localStorage.setItem(DCALC_KEY, JSON.stringify(cfg)); } catch (e) {}
    /* v1.28.0：每日计算配置也进云同步（教室浏览器拉取后能直接看到当天的题） */
    try { Catalog.bumpStamp('dcalc'); scheduleSyncPush(); } catch (e) {}
  }

  /* ---- v1.47.0：一周预览的审阅进度（生成/编辑/标记审完都自动存，下次接着审） ---- */
  const DCALC_PLAN_KEY = 'tiku.dcalc.planDraft';

  function saveDcalcPlanDraft() {
    const plan = S.dcalcPlan, draft = S.dcalcDraft;
    if (!plan || !plan.days || !plan.days.length) return;
    try {
      localStorage.setItem(DCALC_PLAN_KEY, JSON.stringify({
        savedAt: Date.now(),
        draft: draft || null,
        plan: {
          monday: plan.monday, mondayMd: plan.mondayMd,
          days: plan.days, edits: plan.edits || {},
          reviewed: plan.reviewed || {}, _openDays: plan._openDays || []
        }
      }));
      /* v1.54.0：草稿进云同步——预览里改过的题，教室电脑/备用手机也能自动采用 */
      try { Catalog.bumpStamp('dcalcPlan'); scheduleSyncPush(); } catch (e) {}
    } catch (e) { /* 存不下就算了，内存里还在 */ }
  }
  function readDcalcPlanDraft() {
    try { return JSON.parse(localStorage.getItem(DCALC_PLAN_KEY) || 'null'); } catch (e) { return null; }
  }
  function clearDcalcPlanDraft() {
    try { localStorage.removeItem(DCALC_PLAN_KEY); } catch (e) {}
    /* v1.54.0：确认计划/重排后草稿作废，也要让云端和另一台设备同步清掉（否则旧草稿会被拉回来盖掉新计划） */
    try { Catalog.bumpStamp('dcalcPlan'); scheduleSyncPush(); } catch (e) {}
  }
  function dcalcReviewedN(plan) {
    const r = (plan && plan.reviewed) || {};
    return Object.keys(r).filter(function (k) { return r[k]; }).length;
  }
  /** 学期标识：8 月起算秋季学期，2–7 月算春季学期 */
  function semKeyOf(dt) {
    const y = dt.getFullYear();
    return dt.getMonth() >= 7 ? y + '秋' : y + '春';
  }
  function defaultStartOf(semKey) {
    const m = String(semKey || '').match(/^(\d{4})(秋|春)$/);
    if (!m) return '';
    return m[2] === '秋' ? m[1] + '-09-01' : m[1] + '-02-16';
  }
  function dcDateKey(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  /** 周末自动回退到周五：每个工作日刷新一组，双休日沿用周五的 */
  function dcalcWorkday(now) {
    const d = new Date(now);
    const wd = d.getDay();
    if (wd === 0) d.setDate(d.getDate() - 2);
    else if (wd === 6) d.setDate(d.getDate() - 1);
    d.setHours(0, 0, 0, 0);
    return d;
  }
  /** 按学期周次推算当前教学单元（教材日历） */
  function dcalcUnit(cfg, day) {
    const startStr = cfg.startDate || defaultStartOf(cfg.semKey) || defaultStartOf(semKeyOf(new Date()));
    const start = startStr ? new Date(startStr + 'T00:00:00') : new Date(day);
    if (isNaN(start)) return { week: 1, unit: '' };
    let week = Math.floor((day - start) / 6048e5) + 1;
    if (!(week >= 1)) week = 1;
    const cat = Catalog.get('数学', cfg.grade, S.defaults.term, S.defaults.version);
    if (week > cat.length) week = cat.length;
    return { week: week, unit: cat[week - 1] || '' };
  }

  /* ---- 种子随机：同一天同年级同单元 → 同一组题（换工作日自动换题） ---- */
  function dcHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function dcRi(rnd, a, b) { return a + Math.floor(rnd() * (b - a + 1)); }
  function dcPick(rnd, arr) { return arr[Math.floor(rnd() * arr.length)]; }
  function dcGcd(a, b) { return b ? dcGcd(b, a % b) : a; }
  function dcFrac(n, d) {
    if (d < 0) { n = -n; d = -d; }
    const g = dcGcd(Math.abs(n), d) || 1;
    n /= g; d /= g;
    return d === 1 ? String(n) : n + '/' + d;
  }
  function dcRound(v) { return Math.round(v * 100) / 100; }
  function dcFmt(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }
  function dcFmtSec(totalSec) {
    const s = Math.max(0, totalSec | 0);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    const mm = String(m).padStart(2, '0'), ss2 = String(ss).padStart(2, '0');
    return h > 0 ? h + ':' + mm + ':' + ss2 : m + ':' + ss2;
  }

  /* v1.38.0：倒计时时长支持 时/分/秒（cfg.timerH/M/S；老配置只有 timerMin，按分钟换算） */
  function dcTimerSecs() {
    const cfg = readDcalcCfg() || {};
    let s;
    if (cfg.timerH !== undefined || cfg.timerM !== undefined || cfg.timerS !== undefined) {
      s = (cfg.timerH || 0) * 3600 + (cfg.timerM || 0) * 60 + (cfg.timerS || 0);
    } else {
      s = Math.max(1, Math.min(60, cfg.timerMin || 5)) * 60;
    }
    return Math.max(1, Math.min(3600 * 5, s));
  }
  function dcTimerDesc(sec) {
    const s = sec === undefined ? dcTimerSecs() : sec;
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    let out = '';
    if (h) out += h + ' 时 ';
    if (m || (h && ss)) out += m + ' 分 ';
    if (ss || (!h && !m)) out += ss + ' 秒';
    return out.replace(/\s+$/, '') || (s / 60) + ' 分钟';
  }
  /* 空闲时主按钮显示的时长：重置面板选过的优先，否则用设置的默认值 */
  function dcTimerIdleSecs() {
    return S.dcalc.customSecs || dcTimerSecs();
  }
  /* 倒计时主按钮文案（学生投屏页不带「· 暂停」这类操作词，只留大数字） */
  function dcTimerMainHtml(sec, label, overtime) {
    const suf = (!S.studentMode && label) ? ' · ' + label : '';
    return '<span id="dcTime" class="dc-time">' + (overtime ? '超时：' + dcFmtSec(sec) : dcFmtSec(sec)) + '</span>' + suf;
  }
  /* 主按钮按状态刷新：空闲=倒计时开始 / 计时中=暂停 / 暂停中=继续（v1.38.0 点主按钮=暂停/继续） */
  function dcTimerMainRefresh() {
    const st = S.dcalc;
    const btn = document.querySelector('[data-act="dcalc:timer"]');
    if (!btn) return;
    const now = Date.now();
    if (st.tick) {
      if (st.overtime) btn.innerHTML = dcTimerMainHtml(Math.floor((now - st.ot0) / 1000), '暂停', true);
      else btn.innerHTML = dcTimerMainHtml(Math.max(0, Math.round((st.end - now) / 1000)), '暂停');
    } else if (st.paused) {
      if (st.overtime) btn.innerHTML = dcTimerMainHtml(Math.floor(st.otPause || 0), '继续', true);
      else btn.innerHTML = dcTimerMainHtml(st.left || 0, '继续');
    } else {
      btn.innerHTML = dcTimerMainHtml(dcTimerIdleSecs(), '倒计时开始');
    }
  }
  /* 暂停 / 继续：主按钮和暂停按钮共用 */
  function dcTimerDoPause() {
    const st = S.dcalc;
    if (!st.tick) return false;
    const now = Date.now();
    clearInterval(st.tick); st.tick = null;
    st.paused = true;
    if (st.overtime) st.otPause = (now - st.ot0) / 1000;
    else st.left = Math.max(0, Math.round((st.end - now) / 1000));
    dcTimerMainRefresh();
    UI.toast(st.overtime ? '超时计时已暂停' : '已暂停，还剩 ' + dcFmtSec(st.left));
    return true;
  }
  function dcTimerDoResume() {
    const st = S.dcalc;
    const now = Date.now();
    if (st.overtime) st.ot0 = now - (st.otPause || 0) * 1000;
    else st.end = now + (st.left || 0) * 1000;
    st.paused = false;
    dcTickLoop();
    dcTimerMainRefresh();
    UI.toast('继续');
  }
  /* 倒计时心跳：先倒数，到 0 转「超时：」正计时（从 0 秒往上数），直到重置 */
  function dcTickLoop() {
    const st = S.dcalc;
    st.tick = setInterval(function () {
      const el = document.getElementById('dcTime');
      const now = Date.now();
      if (!st.overtime) {
        const left = Math.round((st.end - now) / 1000);
        if (left <= 0) {
          st.overtime = true;
          st.ot0 = now; st.otPause = 0;
          if (el) el.textContent = '超时：00:00';
          UI.toast('⏰ 倒计时结束！开始超时计时');
          return;
        }
        if (el) el.textContent = dcFmtSec(left);
        return;
      }
      const ot = Math.floor((now - st.ot0) / 1000);
      if (el) el.textContent = '超时：' + dcFmtSec(ot);
    }, 300);
  }
  /* v1.38.0：重置面板 —— v1.40.0 改为「＋/－」步进数字布局（分十位 0-9 / 分个位 0-9 / 秒十位 0-5 / 秒个位 0-9） */
  function dcResetSheetBody() {
    const st = S.dcalc;
    if (!st.rsel) st.rsel = { m1: 0, m2: 0, s1: 0, s2: 0 };
    const sel = st.rsel;
    const m = (sel.m1 || 0) * 10 + (sel.m2 || 0);
    const s = (sel.s1 || 0) * 10 + (sel.s2 || 0);
    const col = function (p) {
      return '<div class="dc-rst-col">' +
        '<button class="dc-rst-btn" data-act="dcalc:rd" data-p="' + p + '" data-d="1">＋</button>' +
        '<div class="dc-rst-num">' + (sel[p] || 0) + '</div>' +
        '<button class="dc-rst-btn" data-act="dcalc:rd" data-p="' + p + '" data-d="-1">－</button>' +
      '</div>';
    };
    return '<div class="row" style="justify-content:center;align-items:center;gap:8px;margin:6px 0 2px">' +
        col('m1') + col('m2') +
        '<span class="dc-rst-lbl">分</span>' +
        '<span class="dc-rst-colon">:</span>' +
        col('s1') + col('s2') +
        '<span class="dc-rst-lbl">秒</span>' +
      '</div>' +
      '<p class="dc-rst-prev muted" style="text-align:center;font-size:14px;margin:4px 0 0">＝ ' + m + ' 分 ' + s + ' 秒</p>' +
      '<p class="muted" style="font-size:12px;margin:8px 0 0">＋/－ 调每一位数字；确认后倒计时回到这个时长（只影响本次，不影响设置里的默认值）。</p>' +
      '<button class="btn primary block mt12" data-act="dcalc:rconfirm">✓ 确认重置</button>';
  }

  /* ---- 计算题型目录（div=true 的题型出现频次自动加倍，默认除法题更多） ---- */
  const DCALC_KINDS = [
    { k: 'addSub20',  l: '20以内加减法',   div: false },
    { k: 'addSub100', l: '100以内加减法',  div: false },
    { k: 'addSub3',   l: '三位数加减法',   div: false },
    { k: 'tableMul',  l: '表内乘法',       div: false },
    { k: 'tableDiv',  l: '表内除法',       div: true },
    { k: 'mul1',      l: '多位数乘一位数', div: false },
    { k: 'div1',      l: '除数是一位数',   div: true },
    { k: 'mul2',      l: '两位数乘两位数', div: false },
    { k: 'div2',      l: '除数是两位数',   div: true },
    { k: 'decAddSub', l: '小数加减法',     div: false },
    { k: 'decMulInt', l: '小数乘整数',     div: false },
    { k: 'decMulDec', l: '小数乘小数',     div: false },
    { k: 'decDivInt', l: '小数除以整数',   div: true },
    { k: 'fracAddSub', l: '分数加减法',    div: false },
    { k: 'fracMul',   l: '分数乘法',       div: false },
    { k: 'fracDiv',   l: '分数除法',       div: true },
    { k: 'equation',  l: '解方程',         div: false },
    { k: 'jianBian',  l: '简便运算',       div: false },
    { k: 'areaCalc',  l: '面积公式计算',   div: false }
  ];

  /* ---- 计算题生成器（kind → f(rnd, lv)；lv: 1 简单 / 2 中等 / 3 挑战，默认 2） ---- */
  const DCALC_GEN = {
    addSub20: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) {
        const a = dcRi(r, 2, 8);
        if (r() < 0.5) { const b = dcRi(r, 1, 10 - a); return { q: a + ' + ' + b + ' =', a: String(a + b) }; }
        const b = dcRi(r, 1, a - 1); return { q: a + ' − ' + b + ' =', a: String(a - b) };
      }
      if (lv === 3) {
        const a = dcRi(r, 2, 12), b = dcRi(r, 2, 9);
        if (r() < 0.5) { const c = dcRi(r, 1, 9); return { q: a + ' + ' + b + ' + ' + c + ' =', a: String(a + b + c) }; }
        const t = a + b, c = dcRi(r, 1, t - 1); return { q: a + ' + ' + b + ' − ' + c + ' =', a: String(t - c) };
      }
      const plus = r() < 0.5, a = dcRi(r, 2, 18);
      if (plus) { const b = dcRi(r, 1, 20 - a); return { q: a + ' + ' + b + ' =', a: String(a + b) }; }
      const b = dcRi(r, 1, a - 1); return { q: a + ' − ' + b + ' =', a: String(a - b) };
    },
    addSub100: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) {
        const plus = r() < 0.5, a = dcRi(r, 11, 45);
        if (plus) { const b = dcRi(r, 3, 50 - a); return { q: a + ' + ' + b + ' =', a: String(a + b) }; }
        const b = dcRi(r, 4, a - 3); return { q: a + ' − ' + b + ' =', a: String(a - b) };
      }
      if (lv === 3) {
        const a = dcRi(r, 23, 78), b = dcRi(r, 6, 21), t = a + b;
        const c = dcRi(r, 4, t - 5); return { q: a + ' + ' + b + ' − ' + c + ' =', a: String(t - c) };
      }
      const plus = r() < 0.5, a = dcRi(r, 12, 95);
      if (plus) { const b = dcRi(r, 5, 99 - a); return { q: a + ' + ' + b + ' =', a: String(a + b) }; }
      const b = dcRi(r, 6, a - 5); return { q: a + ' − ' + b + ' =', a: String(a - b) };
    },
    addSub3: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) {
        const plus = r() < 0.5, a = dcRi(r, 60, 400);
        if (plus) { const b = dcRi(r, 20, 500 - a); return { q: a + ' + ' + b + ' =', a: String(a + b) }; }
        const b = dcRi(r, 30, a - 25); return { q: a + ' − ' + b + ' =', a: String(a - b) };
      }
      if (lv === 3) {
        const plus = r() < 0.5, a = dcRi(r, 650, 1850);
        if (plus) { const b = dcRi(r, 60, 1950 - a); return { q: a + ' + ' + b + ' =', a: String(a + b) }; }
        const b = dcRi(r, 80, a - 60); return { q: a + ' − ' + b + ' =', a: String(a - b) };
      }
      const plus = r() < 0.5, a = dcRi(r, 150, 950);
      if (plus) { const b = dcRi(r, 15, 999 - a); return { q: a + ' + ' + b + ' =', a: String(a + b) }; }
      const b = dcRi(r, 25, a - 20); return { q: a + ' − ' + b + ' =', a: String(a - b) };
    },
    tableMul: function (r, lv) {
      lv = lv || 2;
      const hi = lv === 1 ? 5 : 9, lo = lv === 3 ? 3 : 2;
      const a = dcRi(r, lo, hi), b = dcRi(r, lv === 3 ? 4 : lo, hi);
      return { q: a + ' × ' + b + ' =', a: String(a * b) };
    },
    tableDiv: function (r, lv) {
      lv = lv || 2;
      const hi = lv === 1 ? 5 : 9, lo = lv === 3 ? 3 : 2;
      const b = dcRi(r, lo, hi), c = dcRi(r, lv === 3 ? 4 : lo, hi);
      return { q: (b * c) + ' ÷ ' + b + ' =', a: String(c) };
    },
    mul1: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) { const a = dcRi(r, 12, 98), b = dcRi(r, 2, 6); return { q: a + ' × ' + b + ' =', a: String(a * b) }; }
      if (lv === 3) { const a = dcRi(r, 1002, 2998), b = dcRi(r, 3, 9); return { q: a + ' × ' + b + ' =', a: String(a * b) }; }
      const a = dcRi(r, 102, 498), b = dcRi(r, 3, 9); return { q: a + ' × ' + b + ' =', a: String(a * b) };
    },
    div1: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) { const b = dcRi(r, 2, 5), c = dcRi(r, 6, 29); return { q: (b * c) + ' ÷ ' + b + ' =', a: String(c) }; }
      if (lv === 3) { const b = dcRi(r, 3, 9), c = dcRi(r, 25, 198); return { q: (b * c) + ' ÷ ' + b + ' =', a: String(c) }; }
      const b = dcRi(r, 3, 9), c = dcRi(r, 12, 98); return { q: (b * c) + ' ÷ ' + b + ' =', a: String(c) };
    },
    mul2: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) { const a = dcRi(r, 11, 29), b = dcRi(r, 11, 19); return { q: a + ' × ' + b + ' =', a: String(a * b) }; }
      if (lv === 3) { const a = dcRi(r, 13, 79), b = dcRi(r, 12, 39); return { q: a + ' × ' + b + ' =', a: String(a * b) }; }
      const a = dcRi(r, 12, 49), b = dcRi(r, 11, 29); return { q: a + ' × ' + b + ' =', a: String(a * b) };
    },
    div2: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) { const b = dcRi(r, 11, 19), c = dcRi(r, 3, 9); return { q: (b * c) + ' ÷ ' + b + ' =', a: String(c) }; }
      if (lv === 3) { const b = dcRi(r, 12, 49), c = dcRi(r, 12, 48); return { q: (b * c) + ' ÷ ' + b + ' =', a: String(c) }; }
      const b = dcRi(r, 11, 32), c = dcRi(r, 6, 24); return { q: (b * c) + ' ÷ ' + b + ' =', a: String(c) };
    },
    decAddSub: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) {
        const a = dcRi(r, 12, 45) / 10;
        if (r() < 0.5) { const b = dcRi(r, 12, Math.max(13, 48 - a * 10)) / 10; return { q: a + ' + ' + b + ' =', a: String(dcRound(a + b)) }; }
        const b = dcRi(r, 8, Math.max(9, a * 10 - 4)) / 10; return { q: a + ' − ' + b + ' =', a: String(dcRound(a - b)) };
      }
      if (lv === 3) {
        const a = dcRi(r, 115, 985) / 100;
        if (r() < 0.5) { const b = dcRi(r, 105, Math.max(115, 995 - a * 100)) / 100; return { q: a + ' + ' + b + ' =', a: String(dcRound(a + b)) }; }
        const b = dcRi(r, 60, Math.max(65, a * 100 - 50)) / 100; return { q: a + ' − ' + b + ' =', a: String(dcRound(a - b)) };
      }
      const plus = r() < 0.5, a = dcRi(r, 15, 96) / 10;
      if (plus) { const b = dcRi(r, 12, 90) / 10; return { q: a + ' + ' + b + ' =', a: String(dcRound(a + b)) }; }
      const b = dcRi(r, 8, Math.max(9, a * 10 - 6)) / 10; return { q: a + ' − ' + b + ' =', a: String(dcRound(a - b)) };
    },
    decMulInt: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) { const a = dcRi(r, 12, 45) / 10, b = dcRi(r, 2, 6); return { q: a + ' × ' + b + ' =', a: String(dcRound(a * b)) }; }
      if (lv === 3) { const a = dcRi(r, 105, 985) / 100, b = dcRi(r, 3, 29); return { q: a + ' × ' + b + ' =', a: String(dcRound(a * b)) }; }
      const a = dcRi(r, 12, 98) / 10, b = dcRi(r, 3, 24); return { q: a + ' × ' + b + ' =', a: String(dcRound(a * b)) };
    },
    decMulDec: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) { const a = dcRi(r, 12, 45) / 10, b = dcRi(r, 12, 45) / 10; return { q: a + ' × ' + b + ' =', a: String(dcRound(a * b)) }; }
      if (lv === 3) { const a = dcRi(r, 105, 985) / 100, b = dcRi(r, 105, 985) / 100; return { q: a + ' × ' + b + ' =', a: String(dcRound(a * b)) }; }
      const a = dcRi(r, 12, 98) / 10, b = dcRi(r, 12, 98) / 10; return { q: a + ' × ' + b + ' =', a: String(dcRound(a * b)) };
    },
    decDivInt: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) { const c = dcRi(r, 12, 45) / 10, b = dcRi(r, 2, 5); return { q: (dcRound(c * b)) + ' ÷ ' + b + ' =', a: String(c) }; }
      if (lv === 3) { const c = dcRi(r, 105, 985) / 100, b = dcRi(r, 3, 9); return { q: (dcRound(c * b)) + ' ÷ ' + b + ' =', a: String(c) }; }
      const c = dcRi(r, 12, 98) / 10, b = dcRi(r, 2, 8); return { q: (dcRound(c * b)) + ' ÷ ' + b + ' =', a: String(c) };
    },
    fracAdd: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) {
        const d = dcPick(r, [2, 3, 4, 5, 6, 8, 10]);
        const a = dcRi(r, 1, d - 1), b = dcRi(r, 1, d - a);
        return { q: a + '/' + d + ' + ' + b + '/' + d + ' =', a: dcFrac(a + b, d) };
      }
      const pool = lv === 3 ? [4, 6, 8, 9, 10, 12, 15] : [2, 3, 4, 5, 6, 8, 10, 12];
      const d1 = dcPick(r, pool), d2 = dcPick(r, pool);
      const L = (d1 * d2) / dcGcd(d1, d2);
      const a = dcRi(r, 1, d1 - 1), b = dcRi(r, 1, d2 - 1);
      const n = a * (L / d1) + b * (L / d2);
      return { q: a + '/' + d1 + ' + ' + b + '/' + d2 + ' =', a: dcFrac(n, L) };
    },
    fracSub: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) {
        const d = dcPick(r, [2, 3, 4, 5, 6, 8, 10]);
        const a = dcRi(r, 2, d - 1), b = dcRi(r, 1, a - 1);
        return { q: a + '/' + d + ' − ' + b + '/' + d + ' =', a: dcFrac(a - b, d) };
      }
      const pool = lv === 3 ? [4, 6, 8, 9, 10, 12, 15] : [2, 3, 4, 5, 6, 8, 10];
      let d1 = dcPick(r, pool), d2 = dcPick(r, pool);   // 交换分母要用 let（原来 const 会抛错）
      const L = (d1 * d2) / dcGcd(d1, d2);
      let a = dcRi(r, 1, d1 - 1), b = dcRi(r, 1, d2 - 1);
      if (a * (L / d1) < b * (L / d2)) { const t = a; a = b; b = t; const td = d1; d1 = d2; d2 = td; }
      if (a * (L / d1) < b * (L / d2)) return DCALC_GEN.fracAdd(r, lv);
      return { q: a + '/' + d1 + ' − ' + b + '/' + d2 + ' =', a: dcFrac(a * (L / d1) - b * (L / d2), L) };
    },
    fracMul: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) { const a = dcRi(r, 1, 9), b = dcRi(r, 2, 12), c = dcRi(r, 2, 5); return { q: a + '/' + b + ' × ' + c + ' =', a: dcFrac(a * c, b) }; }
      const hi = lv === 3 ? 14 : 12;
      const a = dcRi(r, lv === 3 ? 2 : 1, lv === 3 ? 11 : 9), b = dcRi(r, 2, hi), c = dcRi(r, lv === 3 ? 2 : 1, lv === 3 ? 11 : 9), d = dcRi(r, 2, hi);
      return { q: a + '/' + b + ' × ' + c + '/' + d + ' =', a: dcFrac(a * c, b * d) };
    },
    fracDiv: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) { const a = dcRi(r, 1, 9), b = dcRi(r, 2, 12), c = dcRi(r, 2, 5); return { q: a + '/' + b + ' ÷ ' + c + ' =', a: dcFrac(a, b * c) }; }
      const hi = lv === 3 ? 14 : 12;
      const a = dcRi(r, lv === 3 ? 2 : 1, lv === 3 ? 11 : 9), b = dcRi(r, 2, hi), c = dcRi(r, lv === 3 ? 2 : 1, lv === 3 ? 11 : 9), d = dcRi(r, 2, hi);
      return { q: a + '/' + b + ' ÷ ' + c + '/' + d + ' =', a: dcFrac(a * d, b * c) };
    },
    equation: function (r, lv) {
      lv = lv || 2;
      if (lv === 1) {
        const x = dcRi(r, 2, 20), a = dcRi(r, 1, 9);
        if (r() < 0.5) return { q: '解方程：x + ' + a + ' = ' + (x + a) + '，x =', a: String(x) };
        const b = x - a >= 1 ? x - a : x + a;
        return { q: x - a >= 1 ? ('解方程：x − ' + a + ' = ' + b + '，x =') : ('解方程：x + ' + a + ' = ' + b + '，x ='), a: String(x) };
      }
      if (lv === 3) {
        const a = dcRi(r, 3, 9), bb = dcRi(r, 2, a - 1), x = dcRi(r, 2, 12);
        const c = (a - bb) * x;
        return { q: '解方程：' + a + 'x − ' + bb + 'x = ' + c + '，x =', a: String(x) };
      }
      const x = dcRi(r, 2, 12), a = dcRi(r, 2, 9), b = dcRi(r, 1, 20);
      const plus = r() < 0.5, y = plus ? a * x + b : a * x - b;
      return { q: '解方程：' + a + 'x ' + (plus ? '+' : '−') + ' ' + b + ' = ' + y + '，x =', a: String(x) };
    },
    jianBian: function (r, lv) {
      lv = lv || 2;
      if (lv === 1 || (lv === 2 && r() < 0.5)) { const a = dcRi(r, 3, 30); return { q: '25 × ' + a + ' × 4 =', a: String(100 * a) }; }
      const b = dcRi(r, 12, 60), a = dcRi(r, 3, 19), c = dcRi(r, 2, 20);
      if (lv === 3 && r() < 0.5) { const mx = Math.max(a, c), mn = Math.min(a, c); return { q: b + ' × ' + mx + ' − ' + b + ' × ' + mn + ' =', a: String(b * (mx - mn)) }; }
      return { q: b + ' × ' + a + ' + ' + b + ' × ' + c + ' =', a: String(b * (a + c)) };
    },
    areaCalc: function (r, lv) {
      lv = lv || 2;
      const lu = dcPick(r, ['厘米', '分米', '米']);
      if (lv === 1) {
        if (r() < 0.5) { const w = dcRi(r, 3, 12), h = dcRi(r, 2, 9); return { q: '长方形长 ' + w + lu + '、宽 ' + h + lu + '，面积 =（　）平方' + lu, a: String(w * h) }; }
        const a = dcRi(r, 3, 12); return { q: '正方形边长 ' + a + lu + '，面积 =（　）平方' + lu, a: String(a * a) };
      }
      if (lv === 3) {
        const kind = dcPick(r, ['p', 't', 'tr']);
        if (kind === 'p') { const a = dcRi(r, 12, 48) / 10, h = dcRi(r, 12, 35) / 10; return { q: '平行四边形底 ' + a + lu + '、高 ' + h + lu + '，面积 =（　）平方' + lu, a: String(dcRound(a * h)) }; }
        if (kind === 't') { const a = dcRi(r, 12, 40) / 10, h = dcRi(r, 12, 30) / 10; return { q: '三角形底 ' + a + lu + '、高 ' + h + lu + '，面积 =（　）平方' + lu, a: String(dcRound(a * h / 2)) }; }
        const a = dcRi(r, 8, 30) / 10, b = dcRi(r, 12, 40) / 10, h = dcRi(r, 8, 24) / 10;
        return { q: '梯形上底 ' + a + lu + '、下底 ' + b + lu + '、高 ' + h + lu + '，面积 =（　）平方' + lu, a: String(dcRound((a + b) * h / 2)) };
      }
      const kind = dcPick(r, ['p', 't', 'c']);
      if (kind === 'p') { const a = dcRi(r, 6, 24), h = dcRi(r, 3, 15); return { q: '平行四边形底 ' + a + lu + '、高 ' + h + lu + '，面积 =（　）平方' + lu, a: String(a * h) }; }
      if (kind === 't') { let a, h; do { a = dcRi(r, 3, 20); h = dcRi(r, 3, 20); } while ((a * h) % 2); return { q: '三角形底 ' + a + lu + '、高 ' + h + lu + '，面积 =（　）平方' + lu, a: String(a * h / 2) }; }
      const w = dcRi(r, 4, 18), h = dcRi(r, 3, 15); return { q: '长方形长 ' + w + lu + '、宽 ' + h + lu + '，面积 =（　）平方' + lu, a: String(w * h) };
    }
  };
  DCALC_GEN.fracAddSub = function (r, lv) { return r() < 0.5 ? DCALC_GEN.fracAdd(r, lv) : DCALC_GEN.fracSub(r, lv); };

  /* ---- 难度档位 ----
   * v1.26.0 起：难度不再靠「把数字变大」，而是靠**这组里有几道易错题**。
   * 生成题的数字量级固定（lv 恒为 2），难度只决定把几道题换成 DCALC_TRAPS 里的易错样式。 */
  const DCALC_DIFFS = [{ v: 1, l: '简单' }, { v: 2, l: '中等' }, { v: 3, l: '挑战' }];
  function dcDiffLabel(v) { return (DCALC_DIFFS.find(function (x) { return x.v === (v || 2); }) || DCALC_DIFFS[1]).l; }

  /** 难度 = 每天几道易错题（数字量级不变）：简单 0~1、中等约 1/3、挑战一半以上 */
  function dcTrapCount(diff, perDay) {
    const n = Math.max(1, Math.min(30, perDay || 5));
    const d = diff || 2;
    if (d <= 1) return n >= 8 ? 1 : 0;
    if (d === 2) return Math.max(1, Math.round(n / 3));
    return Math.min(n, Math.max(2, Math.round(n * 3 / 5)));
  }

  /** 给界面看的难度说明（带上每天几道易错题） */
  function dcDiffDesc(diff, perDay) {
    const n = dcTrapCount(diff, perDay || 5);
    const d = diff || 2;
    if (d <= 1) return '简单 · 每天 ' + n + ' 道易错题';
    if (d === 2) return '中等 · 每天约 ' + n + ' 道易错题';
    return '挑战 · 每天约 ' + n + ' 道易错题（一半是易错样式）';
  }

  /** 年级题量上限：
   *  五/六年级 ① 不出「表内乘除法」（四六二十四是二三年级内容，浪费学生时间，也不配当易错题）
   *  五年级 ② 除法只出「三位数 ÷ 整数」（不出现四位被除数 / 小数除数） */
  function dcFitGrade(g, grade) {
    if (!g) return false;
    const kind = calcKindOf(g.q);
    if (/五|六/.test(grade || '') && (kind === 'tableMul' || kind === 'tableDiv')) return false;
    if (/五/.test(grade || '')) {
      const m = String(g.q || '').match(/^\s*(\d+(?:\.\d+)?)\s*÷\s*(\d+(?:\.\d+)?)/);
      if (m) {
        if (parseFloat(m[1]) > 999) return false;
        if (m[2].indexOf('.') >= 0) return false;
      }
    }
    return true;
  }

  /* ---- 易错题生成器：每种题型里学生最容易错的样式（数字和平时一样大） ---- */
  const DCALC_TRAPS = {
    addSub20: function (r) {                       // 进位加 / 退位减（跨十）
      if (r() < 0.5) { const a = dcRi(r, 7, 9), b = dcRi(r, 4, 9); return { q: a + ' + ' + b + ' =', a: String(a + b) }; }
      const s = dcRi(r, 12, 18), b = dcRi(r, 5, 9); return { q: s + ' − ' + b + ' =', a: String(s - b) };
    },
    addSub100: function (r) {                      // 退位减（个位不够减）
      for (let t = 0; t < 30; t++) {
        const a = dcRi(r, 31, 92), b = dcRi(r, 13, a - 5);
        if (a % 10 < b % 10) return { q: a + ' − ' + b + ' =', a: String(a - b) };
      }
      return { q: '72 − 38 =', a: '34' };
    },
    addSub3: function (r) {                        // 隔位退位减（十位是 0，如 503 − 178）
      for (let t = 0; t < 30; t++) {
        const h = dcRi(r, 3, 9), u = dcRi(r, 2, 9), a = h * 100 + u;
        const bt = dcRi(r, 1, Math.max(1, h - 1));
        const b = bt * 100 + dcRi(r, 1, 9) * 10 + dcRi(r, u + 1, 9);
        if (b < a) return { q: a + ' − ' + b + ' =', a: String(a - b) };
      }
      return { q: '503 − 178 =', a: '325' };
    },
    tableMul: function (r) {                       // 最容易记错的口诀
      const p = dcPick(r, [[6, 7], [7, 8], [6, 8], [7, 9], [8, 9], [9, 9], [6, 9], [7, 7]]);
      return { q: p[0] + ' × ' + p[1] + ' =', a: String(p[0] * p[1]) };
    },
    tableDiv: function (r) {                       // 口诀倒着用
      const p = dcPick(r, [[6, 7], [7, 8], [6, 8], [7, 9], [8, 9], [9, 9], [6, 9]]);
      return { q: (p[0] * p[1]) + ' ÷ ' + p[0] + ' =', a: String(p[1]) };
    },
    mul1: function (r) {                           // 中间有 0 / 末尾有 0
      if (r() < 0.5) { const a = dcRi(r, 2, 8) * 100 + dcRi(r, 1, 9), b = dcRi(r, 3, 9); return { q: a + ' × ' + b + ' =', a: String(a * b) }; }
      const a = dcRi(r, 12, 98) * 10, b = dcRi(r, 3, 9);
      return { q: a + ' × ' + b + ' =', a: String(a * b) };
    },
    div1: function (r) {                           // 商中间有 0 / 商末尾有 0（三位数 ÷ 一位数）
      for (let t = 0; t < 40; t++) {
        const c = r() < 0.5
          ? dcRi(r, 1, 4) * 100 + dcRi(r, 1, 9)            // 1 0 u → 商中间是 0
          : dcRi(r, 12, 99) * 10;                           // 商末尾是 0
        const b = dcRi(r, 2, 9), d = b * c;
        if (d <= 999) return { q: d + ' ÷ ' + b + ' =', a: String(c) };
      }
      return { q: '618 ÷ 6 =', a: '103' };
    },
    div2: function (r) {                           // 商末尾有 0（除数是两位数）
      for (let t = 0; t < 40; t++) {
        const b = dcRi(r, 11, 29), c = dcRi(r, 1, 4) * 10, d = b * c;
        if (c >= 10 && d <= 999) return { q: d + ' ÷ ' + b + ' =', a: String(c) };
      }
      return { q: '420 ÷ 14 =', a: '30' };
    },
    decAddSub: function (r) {                      // 位数不同的小数加减（小数点没对齐）
      if (r() < 0.5) {
        const a = dcRi(r, 15, 95) / 10, b = dcRi(r, 105, 995) / 100;
        return { q: a + ' + ' + b + ' =', a: String(dcRound(a + b)) };
      }
      const a = dcRi(r, 15, 95) / 10, b = dcRi(r, 105, Math.max(115, a * 100 - 20)) / 100;
      return { q: a + ' − ' + b + ' =', a: String(dcRound(a - b)) };
    },
    decMulInt: function (r) {                      // 积末尾的 0 / 小数位数
      if (r() < 0.5) { const a = dcRi(r, 15, 95) / 10, b = dcPick(r, [2, 4, 5, 8]); return { q: a + ' × ' + b + ' =', a: String(dcRound(a * b)) }; }
      const a = dcRi(r, 15, 95) / 100, b = dcRi(r, 3, 9);
      return { q: a + ' × ' + b + ' =', a: String(dcRound(a * b)) };
    },
    decMulDec: function (r) {                      // 两位小数 × 一位小数（数小数位）
      const a = dcRi(r, 15, 95) / 100, b = dcRi(r, 2, 9) / 10;
      return { q: a + ' × ' + b + ' =', a: String(dcRound(a * b)) };
    },
    decDivInt: function (r) {                      // 商比被除数小，整数部分要写 0
      const c = dcRi(r, 1, 9) / 100, b = dcRi(r, 2, 9);
      return { q: String(dcRound(c * b)) + ' ÷ ' + b + ' =', a: String(c) };
    },
    fracAddSub: function (r) { return r() < 0.5 ? DCALC_GEN.fracAdd(r, 3) : DCALC_GEN.fracSub(r, 3); },  // 要通分/约分
    fracMul: function (r) { return DCALC_GEN.fracMul(r, 3); },          // 先约分再乘
    fracDiv: function (r) { return DCALC_GEN.fracDiv(r, 3); },          // 除以分数要变乘倒数
    equation: function (r) {                        // 减法方程（未知数在减数上最容易错）
      if (r() < 0.5) { const x = dcRi(r, 12, 40), a = dcRi(r, 2, x - 1); return { q: '解方程：x − ' + a + ' = ' + (x - a) + '，x =', a: String(x) }; }
      const a = dcRi(r, 25, 60), x = dcRi(r, 3, 18);
      return { q: '解方程：' + a + ' − x = ' + (a - x) + '，x =', a: String(x) };
    },
    jianBian: function (r) {                        // 凑整（25×4、125×8、99 变 100）
      const k = dcRi(r, 0, 2);
      if (k === 0) { const a = dcRi(r, 3, 30); return { q: '25 × ' + a + ' × 4 =', a: String(100 * a) }; }
      if (k === 1) { const b = dcRi(r, 12, 60); return { q: b + ' × 99 + ' + b + ' =', a: String(b * 100) }; }
      const c = dcRi(r, 3, 20);
      return { q: '125 × ' + c + ' × 8 =', a: String(1000 * c) };
    },
    areaCalc: function (r) {                        // 三角形/梯形 忘了 ÷2
      const lu = dcPick(r, ['厘米', '分米', '米']);
      if (r() < 0.5) {
        let a, h;
        do { a = dcRi(r, 3, 18); h = dcRi(r, 4, 20); } while ((a * h) % 2);
        return { q: '三角形底 ' + a + lu + '、高 ' + h + lu + '，面积 =（　）平方' + lu, a: String(a * h / 2) };
      }
      const a = dcRi(r, 3, 12), b = dcRi(r, 4, 18), h = dcRi(r, 2, 10);
      return { q: '梯形上底 ' + a + lu + '、下底 ' + b + lu + '、高 ' + h + lu + '，面积 =（　）平方' + lu, a: String(dcRound((a + b) * h / 2)) };
    }
  };

  /** 按题型取一道易错题（题型没有易错样式则返回 null） */
  function dcTrapGen(kind, rnd) {
    const f = DCALC_TRAPS[kind];
    if (!f) return null;
    const g = f(rnd);
    if (!g) return null;
    g.k = kind; g.trap = 1;
    return g;
  }

  /* ---- 自定义题型备注 → 自动出题规则（如「商中间有0的除法」） ----
   * v1.28.0：「商中间有0」按五上进度出 **小数 ÷ 整数**（商中间有 0，如 6.15 ÷ 3 = 2.05、61.2 ÷ 6 = 10.2）；
   * 其余除法备注仍是整数除法，但被除数封顶三位数（≤ 999），不出四位数 */
  /** 按备注文本生成一道匹配题；暂无规则的备注返回 null */
  function dcNoteGen(text, rnd) {
    const t = String(text || '');
    // 整数除法工厂：三位数被除数（b*c ≤ 999）÷ 一位数，商满足 pred
    const gen = function (pred) {
      for (let k = 0; k < 40; k++) {
        const b = dcRi(rnd, 2, 9), c = dcRi(rnd, 100, Math.max(100, Math.floor(999 / b))), s = String(c);
        if (!pred(s)) continue;
        return { q: (b * c) + ' ÷ ' + b + ' =', a: String(c) };
      }
      return null;
    };
    if (/两个0|两个零|2个0/.test(t)) {
      // 小数 ÷ 整数，商中间有两个 0：商「x0.0y」型（20.1 ÷ 2 = 10.05）
      for (let k = 0; k < 40; k++) {
        const b = dcRi(rnd, 2, 9), x = dcRi(rnd, 1, 9), d = dcRi(rnd, 1, 9);
        const dv = dcRound(b * (x * 10 + d / 100));
        if (dv > 999) continue;
        return { q: dv + ' ÷ ' + b + ' =', a: x + '0.0' + d };
      }
      return { q: '20.1 ÷ 2 =', a: '10.05' };
    }
    if (/商?.{0,3}中(间|间有).{0,3}0|中间有0/.test(t)) {
      // 小数 ÷ 整数，商中间有 0：半数出「x.0y」型（6.15 ÷ 3 = 2.05），半数出「x0.y」型（61.2 ÷ 6 = 10.2）
      for (let k = 0; k < 40; k++) {
        const b = dcRi(rnd, 2, 9), x = dcRi(rnd, 1, 9), y = dcRi(rnd, 1, 9);
        if (rnd() < 0.5) {
          const dv = dcRound(b * (x * 100 + y) / 100);
          return { q: dv + ' ÷ ' + b + ' =', a: x + '.0' + y };
        }
        const dv2 = dcRound(b * (x * 10 + y / 10));
        if (dv2 === Math.round(dv2)) continue;   // 被除数凑成了整数（如 452 ÷ 5），不合「小数÷整数」，重抽
        return { q: dv2 + ' ÷ ' + b + ' =', a: x + '0.' + y };
      }
      return { q: '6.15 ÷ 3 =', a: '2.05' };
    }
    if (/末尾.{0,3}0|最后.{0,3}0/.test(t)) {
      return gen(function (s) { return s.length === 3 && s[2] === '0' && s[1] !== '0'; });
    }
    if (/0/.test(t) && /除|÷/.test(t)) {
      return gen(function (s) { return s.indexOf('0') >= 0 && s[0] !== '0'; });
    }
    if (/除|÷/.test(t)) {
      const b = dcRi(rnd, 2, 9), c = dcRi(rnd, 12, Math.max(12, Math.floor(999 / b)));
      return { q: (b * c) + ' ÷ ' + b + ' =', a: String(c) };
    }
    return null;
  }
  /** 汇总某天所有备注题（每条备注 n 道/天），返回 { qs, skipped }。
   *  v1.29.0：**选题型是大前提**——备注生成的题必须属于所选题型（calcKindOf 判定），
   *  否则该备注当天不出并记入 skipped（没选整数除法，备注怎么写都不会出整数除法）。 */
  function dcNoteQs(notes, rnd, per, grade, kinds) {
    const qs = []; const skipped = [];
    const ks = (kinds && kinds.length) ? kinds : null;
    (notes || []).forEach(function (nt) {
      if (!nt || !nt.t) return;
      const n = Math.max(1, Math.min(5, nt.n || 1));
      let made = 0;
      for (let i = 0; i < n * 8 && made < n; i++) {
        const g = dcNoteGen(nt.t, rnd);
        if (!g) continue;
        const k = calcKindOf(g.q);
        if (ks && (!k || ks.indexOf(k) < 0)) continue;   // 超出所选题型范围 → 不出
        if (!dcFitGrade(g, grade)) continue;
        if (!qs.some(function (x) { return x.q === g.q; })) { qs.push(g); made++; }
      }
      if (made < n) skipped.push(nt.t);
    });
    return { qs: qs.slice(0, Math.max(0, per - 1)), skipped: skipped };
  }

  /** 各年级默认题型（除法占比更高） */
  function dcDefaultKinds(grade) {
    const g = grade || '';
    if (/一/.test(g)) return ['addSub20'];
    if (/二/.test(g)) return ['addSub100', 'tableMul', 'tableDiv', 'div1'];
    if (/三/.test(g)) return ['addSub3', 'mul1', 'div1', 'tableDiv', 'div2'];
    if (/四/.test(g)) return ['mul2', 'div2', 'mul1', 'div1', 'addSub3'];
    if (/五/.test(g)) return ['decDivInt', 'decDivInt', 'decMulInt', 'decAddSub', 'div2'];
    return ['fracDiv', 'fracDiv', 'fracAddSub', 'decDivInt', 'jianBian'];
  }

  /** 按选中题型生成加权题池：除法类出现 2 次 → 默认除法题数更多 */
  function dcWeightedPool(kinds, grade) {
    const valid = (kinds || []).filter(function (k) { return !!DCALC_GEN[k]; });
    const base = valid.length ? valid : dcDefaultKinds(grade);
    return base.concat(base.filter(function (k) {
      const def = DCALC_KINDS.find(function (x) { return x.k === k; });
      return def && def.div;
    }));
  }

  /** 从题库题目中提取「学生常错的计算」（wrongCount>0 且题干首行是纯式题），最多 12 条 */
  function dcExtractWeak(questions) {
    const out = []; const seen = {};
    (questions || []).forEach(function (q) {
      if (!q || !(q.wrongCount > 0)) return;
      const t = String(q.text || q.rawText || '').split('\n')[0] || '';
      if (t.indexOf('/') >= 0) return; // 分数题不参与（避免 1/2 误判成除法）
      const m = t.match(/^\s*(\d+(?:\.\d+)?)\s*([+\-−×xX*÷])\s*(\d+(?:\.\d+)?)\s*[=＝]?/);
      if (!m) return;
      const op = ({ 'x': '×', 'X': '×', '*': '×', '−': '−' })[m[2]] || m[2];
      const key = m[1] + op + m[3];
      if (seen[key]) return;
      seen[key] = 1;
      out.push({ a: parseFloat(m[1]), op: op, b: parseFloat(m[3]) });
    });
    return out.slice(0, 12);
  }

  /** 常错计算所属的题型（用于限制：只有选中的题型才会出现） */
  function dcWeakKind(w) {
    const decA = String(w.a).indexOf('.') >= 0, decB = String(w.b).indexOf('.') >= 0;
    if (w.op === '+' || w.op === '−') {
      if (decA || decB) return 'decAddSub';
      const mx = Math.max(w.a, w.b);
      return mx <= 20 ? 'addSub20' : mx <= 100 ? 'addSub100' : 'addSub3';
    }
    if (w.op === '×') {
      if (decA || decB) return decB ? 'decMulDec' : 'decMulInt';
      const mx = Math.max(w.a, w.b);
      return mx <= 9 ? 'tableMul' : mx <= 99 ? 'mul1' : 'mul2';
    }
    if (decA) return 'decDivInt';
    if (w.b <= 9 && w.a <= 81) return 'tableDiv';
    return w.b <= 9 ? 'div1' : 'div2';
  }

  /** 参考一道常错计算改数据出同类题（题型不在 kinds 内则返回 null） */
  function dcWeakVaried(w, rnd, kinds) {
    const kind = dcWeakKind(w);
    if (!kind || kinds.indexOf(kind) < 0) return null;
    const jitter = function (v, step) {
      const d = (1 + Math.floor(rnd() * step)) * (rnd() < 0.5 ? -1 : 1);
      return Math.max(step >= 2 ? 1 : 0.1, dcRound(v + d));
    };
    if (w.op === '+') {
      const a = jitter(w.a, Math.max(2, Math.round(w.a * 0.2))), b = jitter(w.b, Math.max(2, Math.round(w.b * 0.2)));
      return { q: a + ' + ' + b + ' =', a: String(dcRound(a + b)), k: kind };
    }
    if (w.op === '−') {
      let a = jitter(w.a, Math.max(2, Math.round(w.a * 0.2))), b = jitter(w.b, Math.max(2, Math.round(w.b * 0.2)));
      if (a < b) { const t = a; a = b; b = t; }
      if (a === b) a = dcRound(a + 2);
      return { q: a + ' − ' + b + ' =', a: String(dcRound(a - b)), k: kind };
    }
    if (w.op === '×') {
      const a = jitter(w.a, 2), b = jitter(w.b, 2);
      return { q: a + ' × ' + b + ' =', a: String(dcRound(a * b)), k: kind };
    }
    // ÷ 保整除：除数不变，换商
    const q0 = Math.max(2, Math.round(w.a / Math.max(1, w.b)));
    const c = Math.max(2, q0 + (rnd() < 0.5 ? -1 : 1) * dcRi(rnd, 1, 3));
    return { q: dcRound(w.b * c) + ' ÷ ' + w.b + ' =', a: String(c), k: kind };
  }

  /** 采集题库里的常错计算（ IndexedDB ，预览时调用一次） */
  async function dcCollectWeak() {
    try {
      const all = await Store.Questions.list({});
      return dcExtractWeak(all);
    } catch (e) { return []; }
  }

  /* ---- 我的计算题库（localStorage，导入文件生成） ---- */
  const CALC_BANK_KEY = 'tiku.calcBank';
  function readCalcBank() {
    try { const v = JSON.parse(localStorage.getItem(CALC_BANK_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function saveCalcBank(items) {
    try { localStorage.setItem(CALC_BANK_KEY, JSON.stringify(items.slice(0, 300))); } catch (e) {}
  }
  /** 「出题时优先用题库」当前是否开启（表单临时态优先，其次已存配置，默认开） */
  function dcalcUseBankNow() {
    if (S.dcalcUseBank === true || S.dcalcUseBank === false) return S.dcalcUseBank;
    return (readDcalcCfg() || {}).useBank !== false;
  }
  /** 计算一道式题的答案（整数/小数一步运算、分数一步运算），算不出返回 '' */
  function dcCalcAnswer(expr) {
    let s = String(expr || '').trim().replace(/[=＝？?。]+$/, '').replace(/\s/g, '');
    let m = s.match(/^(\d+)\/(\d+)([+\-−×xX*÷/])(\d+)\/(\d+)$/);
    if (m) {
      const n1 = +m[1], d1 = +m[2], n2 = +m[4], d2 = +m[5];
      let op = m[3];
      if (op === '−') op = '-';
      if (op === '×' || op === 'x' || op === 'X' || op === '*') op = '*';
      if (op === '÷') op = '/';
      if (!d1 || !d2 || (op === '/' && !n2)) return '';
      if (op === '+') return dcFrac(n1 * d2 + n2 * d1, d1 * d2);
      if (op === '-') return dcFrac(n1 * d2 - n2 * d1, d1 * d2);
      if (op === '*') return dcFrac(n1 * n2, d1 * d2);
      return dcFrac(n1 * d2, d1 * n2);
    }
    m = s.match(/^(\d+(?:\.\d+)?)([+\-−×xX*÷/])(\d+(?:\.\d+)?)$/);
    if (!m) return '';
    const a = parseFloat(m[1]), b = parseFloat(m[3]);
    let op = m[2];
    if (op === '−') op = '-';
    if (op === '×' || op === 'x' || op === 'X' || op === '*') op = '*';
    if (op === '÷' || op === '/') op = '/';
    if (op === '+') return String(dcRound(a + b));
    if (op === '-') return String(dcRound(a - b));
    if (op === '*') return String(dcRound(a * b));
    if (!b) return '';
    return String(dcRound(a / b));
  }
  /* v1.48.0：精确复核 —— dcCalcAnswer 的结果经 dcRound 只留 2 位小数，答案像 2.004
     （三位小数）会被算成 2，导致 dcSolveFixes 的改法全被误杀、编辑弹窗不出现改法选项。
     这里改用分数精确运算，算不出返回 null；dcFrEq 判两个分数是否相等。 */
  function dcCalcFr(expr) {
    let s = String(expr || '').trim().replace(/[=＝？?。]+$/, '').replace(/\s/g, '');
    let m = s.match(/^(\d+)\/(\d+)([+\-−×xX*÷/])(\d+)\/(\d+)$/);
    if (m) {
      const A = dcFr(+m[1], +m[2]), B = dcFr(+m[4], +m[5]);
      let op = m[3];
      if (op === '−') op = '-'; if (op === '/') op = '÷'; if (op === 'x' || op === 'X' || op === '*') op = '×';
      if (!A || !B) return null;
      if (op === '+') return dcFrAdd(A, B);
      if (op === '-') return dcFrSub(A, B);
      if (op === '×') return dcFrMul(A, B);
      return B.n ? dcFrDiv(A, B) : null;
    }
    m = s.match(/^(\d+(?:\.\d+)?)([+\-−×xX*÷/])(\d+(?:\.\d+)?)$/);
    if (!m) return null;
    const A = dcFrVal(m[1]), B = dcFrVal(m[3]);
    if (!A || !B) return null;
    let op = m[2];
    if (op === '−') op = '-'; if (op === '/') op = '÷'; if (op === 'x' || op === 'X' || op === '*') op = '×';
    if (op === '+') return dcFrAdd(A, B);
    if (op === '-') return dcFrSub(A, B);
    if (op === '×') return dcFrMul(A, B);
    return B.n ? dcFrDiv(A, B) : null;
  }
  function dcFrEq(x, y) { return !!(x && y && x.n * y.d === y.n * x.d); }

  /* ---- 编辑答案 · 反推式子 ----
   * 老师填了答案 X、原式 a op b：选保留哪个数，系统改另一个数，使学生算出的答案恰好等于 X。
   * 全程用分数精确运算，只有能「精确算对」的方案才会提供——绝不出现式子不变、答案却是错的。 */
  function dcFr(n, d) {
    if (!d) return null;
    if (n === 0) d = 1;
    const g = dcGcd(Math.abs(n), Math.abs(d)) || 1;
    n /= g; d /= g;
    if (d < 0) { n = -n; d = -d; }
    return { n: n, d: d };
  }
  function dcFrAdd(x, y) { return dcFr(x.n * y.d + y.n * x.d, x.d * y.d); }
  function dcFrSub(x, y) { return dcFr(x.n * y.d - y.n * x.d, x.d * y.d); }
  function dcFrMul(x, y) { return dcFr(x.n * y.n, x.d * y.d); }
  function dcFrDiv(x, y) { if (!y || y.n === 0) return null; return dcFr(x.n * y.d, x.d * y.n); }
  /** 分数式里用的写法：整数也写成 n/1（保证 a/b op c/d 的解析格式成立） */
  function dcFrStr(fr) { return fr ? (fr.d === 1 ? fr.n + '/1' : fr.n + '/' + fr.d) : ''; }
  /** 分母只含 2/5 因子 → 有限小数 */
  function dcFrIsDec(fr) {
    let d = fr.d;
    while (d % 2 === 0) d /= 2;
    while (d % 5 === 0) d /= 5;
    return d === 1;
  }
  function dcFrDecStr(fr) {
    let d = fr.d, tw = 0, fv = 0;
    while (d % 2 === 0) { d /= 2; tw++; }
    while (d % 5 === 0) { d /= 5; fv++; }
    const max = Math.max(tw, fv);
    const scaled = fr.n * Math.pow(2, max - tw) * Math.pow(5, max - fv);
    let s = (scaled / Math.pow(10, max)).toFixed(max);
    // 只去小数部分的尾零（不能动整数位：'20'、'0' 都不能被削掉）
    if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return (s === '-0' || s === '' || s === '-') ? '0' : s;
  }
  /** '3/4' | '3.6' | '50' → {n,d}（精确分数），解析失败返回 null */
  function dcFrVal(s) {
    s = String(s || '').trim().replace(/＝/g, '=').replace(/=+$/, '').replace(/−/g, '-');
    let m = s.match(/^(-?\d+)\/(-?\d+)$/);
    if (m) return +m[2] ? dcFr(+m[1], +m[2]) : null;
    m = s.match(/^(-?\d+)(?:\.(\d+))?$/);
    if (!m) return null;
    if (m[2] === undefined) return { n: +m[1], d: 1 };
    const dec = m[2], p = Math.pow(10, dec.length);
    return dcFr((+m[1]) * p + (m[1].charAt(0) === '-' ? -parseInt(dec, 10) : parseInt(dec, 10)), p);
  }
  /** 两个数字串是否数值相等（兼容 '3/4' vs '0.75'） */
  function dcSameNum(x, y) {
    const a = dcFrVal(x), b = dcFrVal(y);
    return !!(a && b && a.n * b.d === b.n * a.d);
  }
  /**
   * 反推方案：原式 a op b，老师填的答案 X。
   * 返回 [{ key:'first'|'second', newQ, desc }]——保留第一个/第二个数、另一个数改成多少。
   * 每个方案都会先用 dcCalcAnswer 复核，算不出 X 的一律不给。
   */
  function dcSolveFixes(expr, ansStr) {
    const s = String(expr || '').trim().replace(/[=＝？?。]+$/, '').replace(/\s/g, '');
    const X = dcFrVal(ansStr);
    if (!X) return [];
    const fixes = [];
    const dispOp = function (op) { return op === '-' ? '−' : op; };
    const hadEq = /[=＝]\s*$/.test(String(expr || ''));
    const tail = hadEq ? ' =' : '';
    const tryFix = function (A, B, op, keepFirst, fmtA, fmtB) {
      let nb = null;
      if (keepFirst) {          // A op ? = X
        if (op === '+') nb = dcFrSub(X, A);
        else if (op === '-') nb = dcFrSub(A, X);
        else if (op === '×') nb = A.n === 0 ? null : dcFrDiv(X, A);
        else nb = X.n === 0 ? null : dcFrDiv(A, X);        // A ÷ ? = X → ? = A ÷ X
      } else {                   // ? op B = X
        if (op === '+') nb = dcFrSub(X, B);
        else if (op === '-') nb = dcFrAdd(X, B);
        else if (op === '×') nb = B.n === 0 ? null : dcFrDiv(X, B);
        else nb = dcFrMul(B, X);                           // ? ÷ B = X → ? = B × X
      }
      if (!nb) return null;
      const sa = fmtA(keepFirst ? A : nb), sb = fmtB(keepFirst ? nb : B);
      if (sa == null || sb == null) return null;   // 改出来的数不是有限小数，不给这个方案
      const newQ = sa + ' ' + dispOp(op) + ' ' + sb + tail;
      // 硬校验：改完的式子必须精确算出老师填的答案（v1.48.0 改分数精确复核，2 位小数截断会误杀 2.004 这类答案）
      if (!dcFrEq(dcCalcFr(newQ), X)) return null;
      const oldV = keepFirst ? fmtB(B) : fmtA(A);
      const newV = keepFirst ? fmtB(nb) : fmtA(nb);
      return {
        key: keepFirst ? 'first' : 'second', newQ: newQ,
        desc: '保留' + (keepFirst ? '第一个数 ' + fmtA(A) : '第二个数 ' + fmtB(B)) +
          (oldV === newV ? '' : '，把' + (keepFirst ? '第二个数 ' + oldV : '第一个数 ' + oldV) + ' 改成 ' + newV)
      };
    };
    // 分数式 a/b op c/d
    let m = s.match(/^(\d+)\/(\d+)([+\-−×xX*÷/])(\d+)\/(\d+)$/);
    if (m) {
      const A = { n: +m[1], d: +m[2] }, B = { n: +m[4], d: +m[5] };
      let op = m[3];
      if (op === '−') op = '-'; if (op === '/') op = '÷'; if (op === 'x' || op === 'X' || op === '*') op = '×';
      const fs = function (fr) { return dcFrStr(dcFr(fr.n, fr.d)); };
      const f1 = tryFix(A, B, op, true, fs, fs); if (f1) fixes.push(f1);
      const f2 = tryFix(A, B, op, false, fs, fs); if (f2) fixes.push(f2);
      return fixes;
    }
    // 整数/小数式 a op b（另一个数必须还是有限小数，否则不给这个选项）
    m = s.match(/^(\d+(?:\.\d+)?)([+\-−×xX*÷/])(\d+(?:\.\d+)?)$/);
    if (!m) return [];
    const aS = m[1], bS = m[3];
    let op = m[2];
    if (op === '−') op = '-'; if (op === '/') op = '÷'; if (op === 'x' || op === 'X' || op === '*') op = '×';
    const A = dcFrVal(aS), B = dcFrVal(bS);
    if (!A || !B) return [];
    const dec = function (fr) { return dcFrIsDec(fr) ? dcFrDecStr(fr) : null; };
    const fa = function (fr) { return dec(fr); };
    const f1 = tryFix(A, B, op, true, fa, fa); if (f1) fixes.push(f1);
    const f2 = tryFix(A, B, op, false, fa, fa); if (f2) fixes.push(f2);
    return fixes;
  }
  /** 判断一条式题属于哪种题型（与所选题型过滤配套），不认识返回 '' */
  function calcKindOf(q) {
    const s = String(q || '');
    let m = s.match(/^\s*(\d+)\/(\d+)\s*([+\-−×xX*÷/])\s*(\d+)\/(\d+)/);
    if (m) {
      const op = m[3] === 'x' || m[3] === 'X' || m[3] === '*' ? '×' : m[3];
      if (op === '+' || op === '-' || op === '−') return 'fracAddSub';
      if (op === '×') return 'fracMul';
      if (op === '÷' || op === '/') return 'fracDiv';
    }
    m = s.match(/^\s*(\d+(?:\.\d+)?)\s*([+\-−×xX*÷/])\s*(\d+(?:\.\d+)?)/);
    if (!m) return '';
    const a = parseFloat(m[1]), b = parseFloat(m[3]);
    const op = m[2] === 'x' || m[2] === 'X' || m[2] === '*' ? '×' : (m[2] === '/' ? '÷' : (m[2] === '−' ? '-' : m[2]));
    const decA = m[1].indexOf('.') >= 0, decB = m[3].indexOf('.') >= 0;
    if (op === '+' || op === '-') {
      if (decA || decB) return 'decAddSub';
      const mx = Math.max(a, b);
      return mx <= 20 ? 'addSub20' : mx <= 100 ? 'addSub100' : 'addSub3';
    }
    if (op === '×') {
      if (decA || decB) return decB ? 'decMulDec' : 'decMulInt';
      const mx = Math.max(a, b);
      return mx <= 9 ? 'tableMul' : mx <= 99 ? 'mul1' : 'mul2';
    }
    if (op === '÷') {
      if (decA) return 'decDivInt';
      if (b <= 9 && a <= 81) return 'tableDiv';
      return b <= 9 ? 'div1' : 'div2';
    }
    return '';
  }
  /** 从导入文本提取计算式题：逐行扫描，一行里有多道式题也能全部提取；
   *  文字题/方程行自动跳过（x 不当乘号），分数式优先匹配。返回 { items, total } */
  function dcParseCalcText(text) {
    const lines = String(text || '').split(/\r?\n/);
    const items = []; const seen = {}; let total = 0;
    const normOp = function (o) {
      if (o === 'x' || o === 'X' || o === '*') return '×';
      if (o === '/') return '÷';
      if (o === '-') return '−';
      return o;
    };
    const FRE = /(\d+)\s*\/\s*(\d+)\s*([+\-−×*÷])\s*(\d+)\s*\/\s*(\d+)\s*[=＝]?/g;
    const RE = /(\d+(?:\.\d+)?)\s*([+\-−×*÷])\s*(\d+(?:\.\d+)?)\s*[=＝]?/g;
    lines.forEach(function (raw) {
      let s = String(raw).trim();
      if (!s) return;
      total++;
      // 先提取分数式（a/b op c/d），再把已占用部分从行里去掉
      FRE.lastIndex = 0;
      let fm;
      while ((fm = FRE.exec(s))) {
        const q = fm[1] + '/' + fm[2] + ' ' + normOp(fm[3]) + ' ' + fm[4] + '/' + fm[5];
        const ans = dcCalcAnswer(q);
        if (ans !== '' && !seen[q]) { seen[q] = 1; items.push({ q: q + ' =', a: ans, at: Date.now() }); }
      }
      const s2 = s.replace(FRE, ' ');
      RE.lastIndex = 0;
      let m;
      while ((m = RE.exec(s2))) {
        const q = m[1] + ' ' + normOp(m[2]) + ' ' + m[3];
        const ans = dcCalcAnswer(q);
        if (ans !== '' && !seen[q]) { seen[q] = 1; items.push({ q: q + ' =', a: ans, at: Date.now() }); }
      }
    });
    return { items: items, total: total };
  }

  /** 下一个周一（周一同日算下周一；周日则明天） */
  function dcNextMonday(now) {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    const wd = d.getDay();
    d.setDate(d.getDate() + (wd === 1 ? 7 : (8 - wd) % 7 || 7));
    return d;
  }

  /** 某日期是计划开始（周一）后的第几个工作日（0 起） */
  function dcWorkdayIndex(planStart, day) {
    let n = 0;
    const d = new Date(planStart);
    for (let i = 0; i < 400; i++) {
      if (dcDateKey(d) === dcDateKey(day)) return n;
      const w = d.getDay();
      if (w >= 1 && w <= 5) n++;
      d.setDate(d.getDate() + 1);
    }
    return n;
  }

  /** 生成某一天的题组（种子 = planSeed + 序号，同一天同组；题型只来自所选 kinds） */
  function dcDaySet(cfg, index, day) {
    const info = dcalcUnit(cfg, day);
    const rnd = mulberry32(dcHash(String(cfg.planSeed || 's') + '|' + index + '|' + (cfg.grade || '') + '|' + cfg.perDay));
    const pool = dcWeightedPool(cfg.kinds, cfg.grade);
    const kinds = (cfg.kinds && cfg.kinds.length) ? cfg.kinds : dcDefaultKinds(cfg.grade);
    const lv = 2;   // v1.26.0：数字量级固定，难度改用「每天几道易错题」控制（不再靠大数）
    const per = Math.max(1, Math.min(30, cfg.perDay || 5));
    const weak = cfg.weak || [];
    const bank = (cfg.useBank === false) ? [] : readCalcBank().filter(function (it) {
      if (it.g && cfg.grade && it.g !== cfg.grade) return false; // 只补充当前学段
      if (!dcFitGrade(it, cfg.grade)) return false;              // 五年级不出四位被除数
      const k = it.mk || calcKindOf(it.q); // 手动改过的题型优先，以老师编辑为准
      return k && kinds.indexOf(k) >= 0; // 题库题也必须属于所选题型
    });
    const qs = []; const seen = {};
    // 自定义备注题型优先占最前面的题位（如「商中间有0的除法」每天 N 道）
    const noteR = dcNoteQs(cfg.notes, rnd, per, cfg.grade, kinds);
    noteR.qs.forEach(function (g) { seen[g.q] = 1; qs.push(g); });
    const noteCount = qs.length;   // 备注题占最前面几个题位，易错题不替换它们
    const noteSkipped = noteR.skipped;
    for (let i = qs.length; i < per; i++) {
      let g = null;
      // 每 5 题的第 3 题优先用「学生常错计算」改数据出同类题
      if (weak.length && i % 5 === 2) {
        for (let t = 0; t < 6 && !g; t++) {
          g = dcWeakVaried(weak[Math.floor(rnd() * weak.length)], rnd, kinds);
          if (g && (seen[g.q] || !dcFitGrade(g, cfg.grade))) g = null;
        }
      }
      // 开启「我的计算题库」后隔题插入导入的式题
      if (!g && bank.length && i % 2 === 0) {
        for (let t = 0; t < 4 && !g; t++) {
          const it = bank[Math.floor(rnd() * bank.length)];
          if (it && !seen[it.q]) g = { q: it.q, a: it.a, k: 'bank' };
        }
      }
      for (let t = 0; t < 12 && !g; t++) {
        g = DCALC_GEN[pool[i % pool.length]](rnd, lv);
        if (g && (seen[g.q] || !dcFitGrade(g, cfg.grade))) g = null;
      }
      if (g) { seen[g.q] = 1; qs.push(g); }
    }
    // v1.26.0：按难度把若干道题换成「易错题」（数字量级不变，只是样式更易错）
    const trapN = dcTrapCount(cfg.diff, per);
    const trapKinds = kinds.filter(function (k) { return !!DCALC_TRAPS[k]; });
    if (trapN > 0 && trapKinds.length) {
      const span = qs.length - noteCount;
      for (let t = 0; t < trapN && span > 0; t++) {
        const pos = noteCount + Math.floor((t + 1) * span / (trapN + 1));
        if (!qs[pos]) continue;
        for (let k = 0; k < 10; k++) {
          const g = dcTrapGen(trapKinds[Math.floor(rnd() * trapKinds.length)], rnd);
          if (!g || seen[g.q] || !dcFitGrade(g, cfg.grade)) continue;
          delete seen[qs[pos].q];
          qs[pos] = g;
          seen[g.q] = 1;
          break;
        }
      }
    }
    // 应用预览时的手动编辑（预览确认后按天+题号覆盖）
    const edits = cfg.planEdits || {};
    Object.keys(edits).forEach(function (key) {
      const parts = key.split(':');
      if (+parts[0] === index && qs[+parts[1]]) {
        qs[+parts[1]] = Object.assign({}, qs[+parts[1]], edits[key]);
      }
    });
    return { qs: qs, week: info.week, unit: info.unit, noteSkipped: noteSkipped };
  }

  /** 排出下周一～周五的一周计划 */
  function dcBuildPlan(fields) {
    const monday = dcNextMonday(new Date());
    const days = [];
    const noteSkipped = [];
    for (let i = 0; i < 5; i++) {
      const d = new Date(monday);
      d.setDate(d.getDate() + i);
      const set = dcDaySet(fields, i, d);
      (set.noteSkipped || []).forEach(function (t) { if (noteSkipped.indexOf(t) < 0) noteSkipped.push(t); });
      days.push({
        dateKey: dcDateKey(d), wd: '周' + '一二三四五'[i],
        md: (d.getMonth() + 1) + '月' + d.getDate() + '日',
        qs: set.qs, week: set.week, unit: set.unit
      });
    }
    return { monday: dcDateKey(monday), mondayMd: (monday.getMonth() + 1) + '月' + monday.getDate() + '日', days: days, noteSkipped: noteSkipped };
  }

  /** 组装当前每日计算状态：setup / pending（已确认未开始）/ active / weekDone
   *  v1.49.0：①本周没结束就确认了下周一的计划 → 本周剩余几天照旧按旧计划出题（prevPlan 快照）；
   *           ②没提前预览下一周（today > planEnd）→ 沿用上次的题数/题型/难度/时间设置自动排新一期，
   *             并把新 planStart 写回配置（云同步），保证学生投屏页任何工作日点开都有题。 */
  function dcalcBuild() {
    const cfg = readDcalcCfg();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (!cfg || !cfg.grade || cfg.semKey !== semKeyOf(today) || !cfg.confirmed || !cfg.planStart) {
      return { state: 'setup', semNew: !!(cfg && cfg.grade && cfg.confirmed && cfg.semKey && cfg.semKey !== semKeyOf(today)) };
    }
    /* v1.54.0：「预览改了就生效」——一周预览草稿里手动改过的答案/式子，在草稿覆盖的那一周自动采用，
       不用再点「确认」。草稿里 plan.days[di].qs 在编辑时已原地改好 q/a/mk/diff，直接用即可。
       草稿也跟着云同步走，教室电脑/备用手机打开看到的是同一份改过的题。 */
    const pd = readDcalcPlanDraft();
    if (pd && pd.plan && pd.plan.monday && pd.plan.days && pd.plan.days.length && Object.keys(pd.plan.edits || {}).length) {
      const pm = new Date(pd.plan.monday + 'T00:00:00');
      const pe = new Date(pm); pe.setDate(pe.getDate() + 4);
      if (today >= pm && today <= pe) {
        const di = Math.max(0, Math.round((today - pm) / 864e5));
        const day = pd.plan.days[di];
        if (day && day.qs && day.qs.length) {
          const dd = pd.draft || {};
          const df = dd.diff != null ? dd.diff : cfg.diff;
          return {
            state: 'active', grade: dd.grade || cfg.grade, perDay: day.qs.length, timerMin: dd.timerMin || cfg.timerMin || 5,
            diffL: dcDiffLabel(df), trapN: dcTrapCount(df, day.qs.length),
            dateKey: dcDateKey(today), wd: '周' + '日一二三四五六'[today.getDay()],
            week: day.week, unit: day.unit, qs: day.qs
          };
        }
      }
    }
    let eff = cfg;
    let startD = new Date(cfg.planStart + 'T00:00:00');
    const endD = new Date(startD); endD.setDate(endD.getDate() + 4);
    if (today > endD) {
      /* 自动续期：从计划结束后的下一个周一开始排新一期（隔了多周就逐周推进），种子按开始日期变化 → 每期都是新题 */
      let ns = dcNextMonday(endD);
      for (let i = 0; i < 400; i++) {
        const e4 = new Date(ns); e4.setDate(e4.getDate() + 4);
        if (today <= e4) break;
        ns = dcNextMonday(e4);
      }
      const nsKey = dcDateKey(ns);
      if (cfg.planStart !== nsKey) {
        eff = Object.assign({}, cfg, { planStart: nsKey, planSeed: String(cfg.planSeed || '') + '|' + nsKey, planEdits: {} });
        saveDcalcCfg(eff);   // 写回并云同步：教室浏览器拉到新配置后投屏页也有题
      }
      startD = ns;
    }
    if (today < startD) {
      /* 已确认了未来的计划，但旧计划这一周还没过完 → 继续按旧计划出今天的题（不断供） */
      const pv = cfg.prevPlan;
      if (pv && pv.planStart && pv.planSeed !== undefined) {
        const ps = new Date(pv.planStart + 'T00:00:00');
        const pe = new Date(ps); pe.setDate(pe.getDate() + 4);
        if (today >= ps && today <= pe) {
          const idx2 = Math.max(0, Math.round((today - ps) / 864e5));
          const set2 = dcDaySet(pv, idx2, today);
          return {
            state: 'active', grade: pv.grade, perDay: pv.perDay || 5, timerMin: pv.timerMin || 5,
            diffL: dcDiffLabel(pv.diff), trapN: dcTrapCount(pv.diff, pv.perDay),
            dateKey: dcDateKey(today), wd: '周' + '日一二三四五六'[today.getDay()],
            week: set2.week, unit: set2.unit, qs: set2.qs
          };
        }
      }
      return { state: 'pending', grade: eff.grade, planStart: eff.planStart, perDay: eff.perDay || 5, kindsN: (eff.kinds || []).length, kindsText: dcKindsSummary(eff.kinds), weekNo: dcWeekNoOf(eff.startDate), weekSaved: eff.weekKey === dcWeekKeyOf(eff.startDate), diffL: dcDiffLabel(eff.diff), trapN: dcTrapCount(eff.diff, eff.perDay) };
    }
    const idx = Math.max(0, Math.round((today - startD) / 864e5));   // 第 N 天 = 开始日 + N（周末也照排，按顺序发布）
    const set = dcDaySet(eff, idx, today);
    return {
      state: 'active', grade: eff.grade, perDay: eff.perDay || 5, timerMin: eff.timerMin || 5, diffL: dcDiffLabel(eff.diff), trapN: dcTrapCount(eff.diff, eff.perDay),
      dateKey: dcDateKey(today), wd: '周' + '日一二三四五六'[today.getDay()],
      week: set.week, unit: set.unit, qs: set.qs
    };
  }

  /* 计算题型分组（点选里的分类名，不随年级变） */
  const DCALC_GROUP = [
    { t: '整数加减乘除', ks: ['addSub20', 'addSub100', 'addSub3', 'tableMul', 'tableDiv', 'mul1', 'div1', 'mul2', 'div2'] },
    { t: '小数', ks: ['decAddSub', 'decMulInt', 'decMulDec', 'decDivInt'] },
    { t: '分数', ks: ['fracAddSub', 'fracMul', 'fracDiv'] },
    { t: '其他', ks: ['equation', 'jianBian', 'areaCalc'] }
  ];

  /* 各年级「本学期重点 / 已学过」的计算题型（按苏教版进度，分上册、下册）
     v1.27.0：题型列表按这个表 + 教材目录自动生成，没学过的类别不出现 */
  const DCALC_SCOPE = {
    '一年级': { '上册': { focus: ['addSub20'], learned: [] },
               '下册': { focus: ['addSub20', 'addSub100'], learned: [] } },
    '二年级': { '上册': { focus: ['addSub100', 'tableMul'], learned: ['addSub20'] },
               '下册': { focus: ['tableDiv', 'div1', 'addSub100'], learned: ['tableMul', 'addSub20'] } },
    '三年级': { '上册': { focus: ['addSub3', 'mul1', 'div1'], learned: ['tableMul', 'tableDiv'] },
               '下册': { focus: ['mul2', 'div2', 'fracAddSub'], learned: ['addSub3', 'mul1'] } },
    '四年级': { '上册': { focus: ['mul2', 'div2', 'addSub3'], learned: ['mul1', 'div1'] },
               '下册': { focus: ['decAddSub', 'jianBian'], learned: ['mul2', 'div2'] } },
    '五年级': { '上册': { focus: ['decMulInt', 'decDivInt', 'areaCalc'], learned: ['decAddSub', 'addSub3', 'mul2', 'div2'] },
               '下册': { focus: ['fracAddSub', 'equation', 'decMulDec', 'decDivInt'], learned: ['decAddSub', 'decMulInt'] } },
    '六年级': { '上册': { focus: ['fracMul', 'fracDiv', 'fracAddSub', 'jianBian'], learned: ['decMulDec', 'decDivInt'] },
               '下册': { focus: ['areaCalc', 'jianBian', 'fracMul'], learned: ['fracAddSub', 'fracDiv'] } }
  };

  function dcTermNow() {
    const cfg = readDcalcCfg() || {};
    return S.dcalcTerm || cfg.term || (S.defaults && S.defaults.term) || '上册';
  }
  /** 当前教材目录文本；通用兜底目录（不是具体册次）返回空，表示不按目录过滤 */
  function dcCatalogText(grade, term) {
    let list = [];
    try { list = Catalog.get('数学', grade, term, (S.defaults && S.defaults.version) || '人教版') || []; } catch (e) { list = []; }
    if (!list.length || list[0] === '数与代数') return '';
    return list.join(' ');
  }
  function dcGroupOfKind(k) {
    const g = DCALC_GROUP.find(function (x) { return x.ks.indexOf(k) >= 0; });
    return g ? g.t : '其他';
  }
  /** 这个年级本学期能选的计算题型（focus 重点 / learned 已学过）+ 分类分组 */
  function dcScopeOf(grade, term) {
    const g = grade || (S.defaults && S.defaults.grade) || '五年级';
    const t = term || dcTermNow();
    const sc = (DCALC_SCOPE[g] || {})[t] || { focus: dcDefaultKinds(g), learned: [] };
    const text = dcCatalogText(g, t);
    const keep = function (k) {
      if (!text) return true;
      if (dcGroupOfKind(k) === '分数' && text.indexOf('分数') < 0) return false;   // 本学期教材没有分数
      if (k === 'equation' && text.indexOf('方程') < 0) return false;              // 教材没有方程
      return true;
    };
    const focus = (sc.focus || []).filter(function (k) { return !!dcKindLabelOf(k) && keep(k); });
    const learned = (sc.learned || []).filter(function (k) {
      return !!dcKindLabelOf(k) && keep(k) && focus.indexOf(k) < 0;
    });
    const groups = [];
    DCALC_GROUP.forEach(function (grp) {
      const ks = grp.ks.filter(function (k) { return focus.indexOf(k) >= 0; });
      if (ks.length) groups.push({ t: grp.t, ks: ks, folded: false });
    });
    if (learned.length) groups.push({ t: '已学过 · 非本学期重点', ks: learned, folded: true });
    return { grade: g, term: t, focus: focus, learned: learned, groups: groups,
      all: focus.concat(learned) };
  }
  /** 本学期默认勾选：重点题型（没有就退回各年级默认） */
  function dcScopeDefaultKinds(grade, term) {
    const sc = dcScopeOf(grade, term);
    const def = dcDefaultKinds(grade).filter(function (k) { return sc.focus.indexOf(k) >= 0; });
    return def.length ? def : sc.focus.slice();
  }
  function dcKindLabelOf(k) {
    const d = DCALC_KINDS.find(function (x) { return x.k === k; });
    return d ? d.l : '';
  }
  /** 题型名摘要：最多 4 个，后面用「等 N 种」 */
  function dcKindsSummary(kinds) {
    const ls = (kinds || []).map(dcKindLabelOf).filter(Boolean);
    if (!ls.length) return '还没选题型';
    return ls.slice(0, 4).join('、') + (ls.length > 4 ? ' 等 ' + ls.length + ' 种' : '');
  }
  /** 本周是第几周（按学期开始日期算） */
  function dcWeekNoOf(startDate) {
    const st = String(startDate || defaultStartOf(semKeyOf(new Date())) || '');
    if (!st) return 1;
    const d0 = new Date(st + 'T00:00:00');
    if (isNaN(d0.getTime())) return 1;
    const days = Math.floor((Date.now() - d0.getTime()) / 86400000);
    return Math.max(1, Math.floor(days / 7) + 1);
  }
  function dcWeekKeyOf(startDate) {
    return semKeyOf(new Date()) + '-W' + dcWeekNoOf(startDate);
  }
  /** 题型列表：按本学期范围分组；「已学过」默认折叠，点组名才展开 */
  function dcKindListHtml() {
    const sc = dcScopeOf(S.dcalcPick || S.defaults.grade, dcTermNow());
    S.dcGrpOpen = S.dcGrpOpen || {};
    const html = sc.groups.map(function (grp) {
      const on = grp.ks.filter(function (k) { return S.dcalcKinds.indexOf(k) >= 0; }).length;
      const open = grp.folded ? !!S.dcGrpOpen[grp.t] : true;
      const allOn = on === grp.ks.length && grp.ks.length;
      return '<div class="dc-kg' + (open ? '' : ' fold') + '">' +
        '<div class="dc-kg-h">' +
          '<button class="dc-kg-t" data-act="dcalc:grp" data-g="' + esc(grp.t) + '">' +
            '<span class="arw">' + (open ? '▾' : '▸') + '</span>' + esc(grp.t) +
            '<em>' + on + '/' + grp.ks.length + '</em></button>' +
          '<button class="small" data-act="dcalc:kGroup" data-g="' + esc(grp.t) + '" style="color:var(--brand);font-weight:600">' +
            (allOn ? '取消本类' : '整类选中') + '</button>' +
        '</div>' +
        '<div class="dc-kg-b">' + grp.ks.map(function (k) {
          const active = S.dcalcKinds.indexOf(k) >= 0;
          return '<button class="dc-kr' + (active ? ' active' : '') + '" data-act="dcalc:k" data-k="' + k + '">' +
            '<span class="tick">' + (active ? '✓' : '') + '</span>' +
            '<span class="l">' + esc(dcKindLabelOf(k)) + '</span>' +
            (DCALC_TRAPS[k] ? '<span class="tr">易错</span>' : '') + '</button>';
        }).join('') + '</div></div>';
    }).join('');
    return html || '<div class="empty small" style="padding:12px">这个年级还没有可选的题型</div>';
  }

  /** 每日计算设置表单（首页设置卡与弹层共用）
   *  v1.26.0：第一次设置全展开；设置过之后（cfg 已确认）默认折叠成摘要，点「展开修改」才出全部选项。 */
  function dcalcSetupBody() {
    const cfg = readDcalcCfg() || {};
    const pick = S.dcalcPick || cfg.grade || S.defaults.grade || '五年级';
    if (!S.dcalcTerm) S.dcalcTerm = dcTermNow();
    const scNow = dcScopeOf(pick, S.dcalcTerm);
    if (!S.dcalcKinds) {
      const saved = (cfg.kinds || []).filter(function (k) { return scNow.all.indexOf(k) >= 0; });
      S.dcalcKinds = saved.length ? saved : dcScopeDefaultKinds(pick, S.dcalcTerm);
    }
    if (S.dcalcDiff === undefined || S.dcalcDiff === null) S.dcalcDiff = cfg.diff || 2;
    if (S.dcalcUseBank !== true && S.dcalcUseBank !== false) S.dcalcUseBank = cfg.useBank !== false;
    if (!S.dcalcNotes) S.dcalcNotes = (cfg.notes || []).slice();
    const hasCfg = !!(cfg.grade && cfg.confirmed);
    const expanded = !hasCfg || !!S.dcExpand;
    const gradeChips = CONFIG.grades.map(function (g) {
      return '<button class="tag' + (g === pick ? ' active' : '') + '" data-act="dcalc:g" data-v="' + esc(g) + '">' + esc(g) + '</button>';
    }).join('');
    const termChips = ['上册', '下册'].map(function (t) {
      return '<button class="tag' + (t === S.dcalcTerm ? ' active' : '') + '" data-act="dcalc:term" data-v="' + t + '">' + t + '</button>';
    }).join('');
    const kindChips = '';
    const diffChips = DCALC_DIFFS.map(function (x) {
      return '<button class="tag' + (S.dcalcDiff === x.v ? ' active' : '') + '" data-act="dcalc:diff" data-v="' + x.v + '">' + x.l + '</button>';
    }).join('');
    const bank = readCalcBank();
    const grade = pick;
    const bankG = bank.filter(function (it) { return !it.g || it.g === grade; });
    const bankHtml = bankG.length
      ? '<div class="row between mt8" style="align-items:center;margin-bottom:6px">' +
        '<label style="font-weight:600;font-size:13px">我的计算题库 · ' + bankG.length + ' 道（' + esc(grade) + '）</label>' +
        '<span><button class="small" data-act="dcalc:useBank" style="color:' + (S.dcalcUseBank ? 'var(--brand)' : 'var(--ink-3)') + ';font-weight:600">' + (S.dcalcUseBank ? '✓ 出题时优先用题库' : '已停用，点这里启用') + '</button>　' +
        '<button class="small" data-act="dcalc:clearBank" style="color:var(--danger)">清空</button></span></div>'
      : '';
    if (!S.dcalcNotes) S.dcalcNotes = (cfg.notes || []).slice();
    const notesHtml = '<div id="dcNoteList"' + (S.dcalcNotes.length ? ' class="mt8"' : '') + '>' + (S.dcalcNotes.length ? S.dcalcNotes.map(function (nt, i) {
      return '<div class="row between" style="align-items:center;padding:6px 2px;border-bottom:1px dashed var(--line)">' +
        '<span style="font-size:13.5px">📌 ' + esc(nt.t) + ' · <b>每天 ' + nt.n + ' 道</b></span>' +
        '<button class="small" data-act="dcalc:delNote" data-i="' + i + '" style="color:var(--danger)">删除</button></div>';
    }).join('') : '') + '</div>';
    const start = cfg.startDate || defaultStartOf(semKeyOf(new Date()));
    const perNow = cfg.perDay || 5;

    // 设置过之后 → 默认折叠：只有「年级 + 摘要 + 展开/预览」
    if (!expanded) {
      return '<p class="muted" style="margin-bottom:8px">已经设置好了，下面是当前设置。要改就点「展开修改」。</p>' +
        '<div class="chips" style="flex-wrap:wrap;overflow:visible">' + gradeChips + '</div>' +
        '<div class="dc-sum mt8">' +
          '<div><span class="k">每天</span><b>' + perNow + '</b> 题　<span class="k">题型</span><b>' + S.dcalcKinds.length + '</b> 种　<span class="k">倒计时</span><b>' + dcTimerDesc() + '</b></div>' +
          '<div><span class="k">本周题型（第 ' + dcWeekNoOf(start) + ' 周）</span>' + esc(dcKindsSummary(S.dcalcKinds)) + '</div>' +
          '<div><span class="k">难度</span>' + esc(dcDiffDesc(S.dcalcDiff, perNow)) + '</div>' +
          '<div><span class="k">学期开始</span>' + esc(start) + (S.dcalcNotes.length ? '　<span class="k">备注</span>' + S.dcalcNotes.length + ' 条' : '') + '</div>' +
        '</div>' +
        '<div class="row mt8" style="gap:8px">' +
          '<button class="btn soft grow" data-act="dcalc:expand">展开修改</button>' +
          '<button class="btn primary grow" data-act="dcalc:preview">生成一周预览</button>' +
        '</div>';
    }

    return '<p class="muted" style="margin-bottom:8px">选好题型、难度、题数并预览一周，确认后<b>下周一</b>开始按顺序每天发布一组。出题只出<b>所选题型</b>。</p>' +
      '<div class="chips" style="flex-wrap:wrap;overflow:visible">' + gradeChips + '</div>' +
      '<div class="row between mt8" style="align-items:center;margin-bottom:4px">' +
        '<label style="font-weight:600;font-size:13px">本学期</label>' +
        '<div class="chips" style="overflow:visible">' + termChips + '</div>' +
      '</div>' +
      '<p class="muted" style="font-size:12px;margin:0 0 2px">题型按「' + esc(pick + S.dcalcTerm) + '」教材自动列出，没学过的类别不显示。</p>' +
      '<div class="field mt8"><label>学期开始日期（用来算教学周）</label>' +
        '<input class="input" type="date" id="dcStart" value="' + start + '"></div>' +
      '<div class="row mt8" style="gap:8px">' +
        '<div class="field" style="flex:1"><label>每日题数</label>' +
          '<input class="input" type="number" id="dcPerDay" min="1" max="30" value="' + perNow + '"></div>' +
        '<div class="field" style="flex:1"><label>倒计时·时</label>' +
          '<input class="input" type="number" id="dcTimerH" min="0" max="9" value="' + (cfg.timerH || 0) + '"></div>' +
        '<div class="field" style="flex:1"><label>·分</label>' +
          '<input class="input" type="number" id="dcTimerM" min="0" max="59" value="' + (cfg.timerM !== undefined ? cfg.timerM : (cfg.timerMin || 5)) + '"></div>' +
        '<div class="field" style="flex:1"><label>·秒</label>' +
          '<input class="input" type="number" id="dcTimerS" min="0" max="59" value="' + (cfg.timerS || 0) + '"></div>' +
      '</div>' +
      '<div class="row between mt8" style="align-items:center;margin-bottom:6px">' +
        '<label style="font-weight:600;font-size:13px">难度（看每天几道易错题，不是把数字变大）</label>' +
        '<div class="chips" style="overflow:visible">' + diffChips + '</div>' +
      '</div>' +
      '<p class="dc-diffhint" id="dcDiffHint">' + esc(dcDiffDesc(S.dcalcDiff, perNow)) + '，题目数字和平时一样大。</p>' +
      '<div class="row between mt8" style="align-items:center;margin-bottom:6px">' +
        '<label style="font-weight:600;font-size:13px">计算题型（本学期重点）</label>' +
        '<button class="small" data-act="dcalc:kindOpen" style="color:var(--brand);font-weight:600">' + (S.dcKindOpen ? '收起 ▴' : '展开选择 ▾') + '</button>' +
      '</div>' +
      '<div class="dc-kindsum">' +
        '<div class="row between" style="align-items:center"><span>本周（第 <b>' + dcWeekNoOf(start) + '</b> 周）题型</span>' +
          '<span class="small" style="color:' + (cfg.weekKey === dcWeekKeyOf(start) ? 'var(--ok)' : 'var(--danger)') + ';font-weight:600">' +
            (cfg.weekKey === dcWeekKeyOf(start) ? '✓ 已保存' : '本周还没保存') + '</span></div>' +
        '<div style="margin-top:2px;color:var(--ink-2)">' + esc(dcKindsSummary(S.dcalcKinds)) + '</div>' +
      '</div>' +
      (S.dcKindOpen
        ? '<div class="row between" style="margin:6px 0 4px">' +
            '<span class="muted" style="font-size:12px">已选 <b id="dcKindCount">' + S.dcalcKinds.length + '</b> / ' + scNow.all.length + ' 种（带「易错」的会出易错样式）</span>' +
            '<span><button class="small" data-act="dcalc:allK" style="color:var(--brand);font-weight:600">全选</button>　' +
            '<button class="small" data-act="dcalc:noneK" style="color:var(--ink-3)">清空</button></span>' +
          '</div>' +
          '<div class="dc-kindscroll">' + dcKindListHtml() + '</div>' +
          '<button class="btn primary block mt8" data-act="dcalc:saveKinds">✓ 保存本周题型（第 ' + dcWeekNoOf(start) + ' 周）</button>'
        : '') +
      '<div class="row between mt12" style="align-items:center;margin-bottom:6px">' +
        '<label style="font-weight:600;font-size:13px">题型备注（每天多练，自动出同类题）</label>' +
      '</div>' +
      '<div class="row" style="gap:8px;align-items:flex-end">' +
        '<div class="field" style="flex:1">' +
          '<input class="input" id="dcNoteText" data-kb="1" placeholder="例：商中间有0的除法"></div>' +
        '<div class="field" style="width:78px">' +
          '<input class="input" type="number" id="dcNoteN" min="1" max="5" value="1" title="每天几道"></div>' +
        '<button class="btn soft" data-act="dcalc:addNote" style="white-space:nowrap">＋添加</button>' +
      '</div>' +
      notesHtml +
      bankHtml +
      '<input type="file" id="dcCalcFile" accept=".txt,.pdf,.docx,.doc" style="display:none">' +
      '<button class="btn soft block mt8" data-act="dcalc:impCalc">📄 导入文件生成计算题库（txt / Word / PDF，一行一道式题）</button>' +
      '<button class="btn soft block mt8" data-act="dcalc:ocrCalc">📷 拍照识别计算题入库（一步式题，自动算答案）</button>' +
      '<button class="btn primary block mt12" data-act="dcalc:preview">生成一周预览（下周一～周五）</button>' +
      (hasCfg ? '<button class="btn ghost block mt8" data-act="dcalc:fold">收起设置</button>' : '');
  }

  /** 题型多选后刷新「已选 N / 19 种」 */
  function dcKindCountRefresh() {
    const el = document.getElementById('dcKindCount');
    if (el) el.textContent = S.dcalcKinds.length;
  }
  /** 「整类选中/取消本类」按钮文案跟着状态走 */
  function dcKindGroupRefresh() {
    document.querySelectorAll('[data-act="dcalc:kGroup"]').forEach(function (b) {
      const grp = DCALC_GROUP.find(function (g) { return g.t === b.dataset.g; });
      if (!grp) return;
      const on = grp.ks.filter(function (k) { return S.dcalcKinds.indexOf(k) >= 0; }).length;
      b.textContent = (on === grp.ks.length && grp.ks.length) ? '取消本类' : '整类选中';
    });
  }
  /** 展开/收起设置：在弹层里就重开弹层，在首页就重渲染 */
  function dcSetupRedraw() {
    if (sheetRoot.classList.contains('show')) UI.sheet({ title: '每日计算 · 设置', body: dcalcSetupBody() });
    else render();
  }

  /** 拍照识别计算题 · 确认层：核对识别结果（可逐条移除）后加入题库 */
  function dcOcrSheet() {
    const st = S._dcOcr;
    if (!st) return;
    const rows = st.items.map(function (it, i) {
      return '<div class="dc-q"><span><span class="dc-num">' + (i + 1) + '</span>' + esc(it.q) + '</span>' +
        '<span class="dc-ans">答案：' + esc(it.a) + '</span>' +
        '<button class="small del" style="padding:2px 6px" data-act="dcoc:rm" data-i="' + i + '">✕</button></div>';
    }).join('');
    UI.sheet({
      title: '识别到 ' + st.items.length + ' 道计算题',
      body: '<p class="muted" style="margin-bottom:8px">答案已自动算好，点 ✕ 可删掉识别错误的行，确认无误后加入「我的计算题库」（上限 300 道）。</p>' +
        rows +
        '<div class="row mt12" style="gap:8px">' +
          '<button class="btn ghost grow" data-act="sheet:close">取消</button>' +
          '<button class="btn primary grow" data-act="dcoc:save">✓ 加入计算题库（' + st.items.length + ' 道）</button>' +
        '</div>'
    });
  }

  /** 每日计算 · 编辑一题：式子 / 答案 / 题型 / 难度都可改，改了就以编辑为准。
   *  答案与式子算出的不一致时（opts.warn 非空）：有方案（opts.fixes）列出「保留哪个数、
   *  系统改另一个数」的按钮；没有方案则只能改回系统答案——绝不出现式子不变、答案错误。 */
  function dcEditSheet(plan, di, i, opts) {
    const day = plan.days[di];
    const g = day && day.qs[i];
    if (!g) return;
    opts = opts || {};
    S._dcPasteUndo = [];   // 本次弹窗的粘贴撤销栈：每次粘贴前把原内容压栈
    const warn = opts.warn;
    const vals = opts.vals || {};
    const fixes = opts.fixes || [];
    const qNow = vals.q !== undefined ? vals.q : g.q;
    const aNow = vals.a !== undefined ? vals.a : g.a;
    const kindNow = vals.kindIn !== undefined ? vals.kindIn : (g.mk || calcKindOf(g.q) || '');
    const diffNow = vals.diffIn !== undefined ? vals.diffIn : (g.diff !== undefined && g.diff !== null ? String(g.diff) : '');
    const kindOpts = '<option value="">自动识别</option>' + DCALC_KINDS.map(function (k) {
      return '<option value="' + k.k + '"' + (kindNow === k.k ? ' selected' : '') + '>' + k.l + '</option>';
    }).join('');
    const diffOpts = '<option value="">跟随整体难度</option>' + DCALC_DIFFS.map(function (x) {
      return '<option value="' + x.v + '"' + (diffNow === String(x.v) ? ' selected' : '') + '>' + x.l + '</option>';
    }).join('');
    const fromBank = g.k === 'bank' || (g.src === 'bank');
    let footer;
    if (fixes && fixes.length) {
      // 答案与式子不一致 → 列出「保留哪个数、另一个数改成多少」的精确方案
      footer = '<div class="mt12">' +
        '<p style="font-weight:600;font-size:13.5px;margin:0 0 6px">要让答案等于「' + esc(aNow) + '」，选一个不变的数，系统改另一个数：</p>' +
        fixes.map(function (f) {
          return '<button class="btn primary block" style="text-align:left;margin-bottom:8px" data-act="dcalc:editFix" data-d="' + di + '" data-i="' + i + '" data-q="' + esc(f.newQ) + '">' +
            esc(f.desc) + '<br><span style="font-weight:400;font-size:12px">式子改为：' + esc(f.newQ) + ' = ' + esc(aNow) + '</span></button>';
        }).join('') +
        '<button class="btn soft block" data-act="dcalc:editSys" data-d="' + di + '" data-i="' + i + '">不改式子，答案用系统算的 ' + esc(vals.computed || '') + '</button>' +
        '<button class="btn ghost block mt8" data-act="dcalc:editCancel">取消</button></div>';
    } else if (warn) {
      // 不一致且没有可改的方案（改出来除不尽/太怪）→ 只能改回系统答案
      footer = '<div class="row mt12" style="gap:8px">' +
        '<button class="btn ghost grow" data-act="dcalc:editCancel">取消</button>' +
        '<button class="btn soft grow" data-act="dcalc:editSys" data-d="' + di + '" data-i="' + i + '">用系统答案 ' + esc(vals.computed || '') + '</button>' +
      '</div>';
    } else {
      footer = '<div class="row mt12" style="gap:8px">' +
        '<button class="btn ghost grow" data-act="dcalc:editCancel">取消</button>' +
        '<button class="btn primary grow" data-act="dcalc:editSave" data-d="' + di + '" data-i="' + i + '">保存修改</button>' +
      '</div>';
    }
    UI.sheet({
      title: '编辑 ' + day.md + ' 第 ' + (i + 1) + ' 题',
      closeAct: 'dcalc:editCancel',
      body: (warn ? '<div class="card flat" style="background:var(--warn-soft,#fff7e6);border-color:#ffe3b8;margin-bottom:10px">' +
          '<p class="small" style="color:#8a5300">' + esc(warn) + '</p></div>' : '') +
        '<div class="field"><label>式子 <button class="small" style="color:var(--brand);padding:1px 6px" data-act="dcalc:editUndoPaste">↩ 撤销粘贴</button></label>' +
          '<textarea class="textarea" id="dcEq" rows="2">' + esc(qNow) + '</textarea></div>' +
        '<div class="field"><label>答案</label>' +
          '<input class="input" id="dcAnsv" value="' + esc(aNow) + '"></div>' +
        '<div class="row mt8" style="gap:8px">' +
          '<select class="select" id="dcKind" style="flex:1.4">' + kindOpts + '</select>' +
          '<select class="select" id="dcDiff" style="flex:1">' + diffOpts + '</select>' +
        '</div>' +
        (fromBank
          ? '<p class="muted mt8" style="font-size:12px">这题来自「我的计算题库」，修改会同步更新题库里的这道题；题型 / 难度改动也会被记住，之后出题筛选按你改的算。</p>'
          : '<p class="muted mt8" style="font-size:12px">改式子后答案会自动重算；你填的答案和算出来的不一样时，会让你选保留式子里的哪个数，系统改另一个数来配你的答案，保证答案和式子一定对得上。</p>') +
        footer
    });
  }

  /** 应用一次编辑（save / 以我填的为准 / 用系统答案 三条路径共用）。
   *  题型覆盖记在 mk、难度记在 diff（不占用 bank 标记位），存进 planEdits —— 改了就以编辑为准。 */
  function dcEditApply(plan, di, i, q, ansIn, kindIn, diffIn) {
    const g = plan.days[di].qs[i];
    const computed = dcCalcAnswer(q);
    const a = (ansIn && ansIn.trim()) ? ansIn.trim() : computed;
    const oldKey = String(g.q || '').replace(/\s/g, '');
    const wasBank = g.src === 'bank' || g.k === 'bank';
    g.q = q; g.a = a;
    if (kindIn) g.mk = kindIn; else delete g.mk;
    if (diffIn) g.diff = +diffIn; else delete g.diff;
    plan.edits = plan.edits || {};
    const entry = { q: q, a: a };
    if (kindIn) entry.mk = kindIn;
    if (diffIn) entry.diff = +diffIn;
    plan.edits[di + ':' + i] = entry;
    // 来自计算题库的题：同步更新题库本身（题型/难度覆盖记在 mk/md，之后出题筛选以它为准）
    if (wasBank) {
      const bank = readCalcBank();
      const it = bank.find(function (x) { return String(x.q || '').replace(/\s/g, '') === oldKey; });
      if (it) {
        it.q = q; it.a = a;
        if (kindIn) it.mk = kindIn; else delete it.mk;
        if (diffIn) it.md = +diffIn; else delete it.md;
        saveCalcBank(bank);
      }
    }
    // 回到预览：保持编辑前展开的那几天（不跳回第一天）
    saveDcalcPlanDraft();   // v1.47.0：每改一题自动存审阅进度
    UI.sheet({ title: '一周预览 · 下周一～周五', body: dcalcPlanBody(plan, 'preview', '', plan._openDays || []) });
    const kLabel = kindIn ? (function () { const x = DCALC_KINDS.find(function (k) { return k.k === kindIn; }); return ' · 题型：' + (x ? x.l : kindIn); })() : '';
    UI.toast('已更新' + (a ? '，答案：' + a : '（无参考答案）') + kLabel, 2600);
  }

  /** 一周计划预览 / 查看内容（mode='preview' 时带确认按钮；notes 为附加说明；
   *  openDays 为要保持展开的天下标——编辑某天的题后回到预览，还停在那一天） */
  function dcalcPlanBody(plan, mode, notes, openDays) {
    const n = plan.days[0] ? plan.days[0].qs.length : 0;
    const revN = dcalcReviewedN(plan);
    const mWd = '周' + '日一二三四五六'[new Date(plan.monday + 'T00:00:00').getDay()];
    const head = '<p class="muted" style="margin-bottom:8px">' + plan.mondayMd + '（' + mWd + '）开始按顺序发布，每天 ' + n + ' 题；点开每天可浏览题目' + (mode === 'preview' ? '，<b>右侧为参考答案（仅预览时显示，发布后默认隐藏）</b>，每题可点 ✎ 编辑（式子、答案、题型、难度都能改）。编辑、点「这天审完了」都会自动存进度，中途关掉下次也能接着审' + (revN ? '（已审 ' + revN + '/' + plan.days.length + ' 天）' : '') : '') + '。' + (notes || '') + '</p>';
    const od = openDays || [];
    const days = plan.days.map(function (day, dayIdx) {
      const rows = day.qs.map(function (g, i) {
        const ansHtml = mode === 'preview'
          ? '<span class="dc-ans">答案：' + esc(g.a) + '</span>'
          : '<span class="dc-ans" style="display:none">答案：' + esc(g.a) + '</span>';
        const editBtn = (mode === 'preview')
          ? '<button class="small" style="color:var(--brand);padding:2px 6px" data-act="dcalc:editQ" data-d="' + dayIdx + '" data-i="' + i + '" aria-label="编辑">✎</button>'
          : '';
        return '<div class="dc-q"><span><span class="dc-num">' + (i + 1) + '</span>' + esc(g.q) +
          (g.trap ? '<span class="dc-trap">易错</span>' : '') + '</span>' + ansHtml + editBtn + '</div>';
      }).join('');
      const rev = !!(plan.reviewed && plan.reviewed[dayIdx]);
      const dayOps = (mode === 'preview')
        ? '<div class="row" style="gap:8px;margin:10px 0 4px;align-items:center">' +
          '<button class="btn ' + (rev ? 'ghost' : 'soft') + ' sm" data-act="dcalc:dayDone" data-d="' + dayIdx + '">' +
            (rev ? '↺ 取消「已审完」' : '✓ 这天审完了，存进度') + '</button>' +
          (rev ? '<span class="chip brand">✓ 已审</span>' : '') +
        '</div>'
        : '';
      const open = od.indexOf(dayIdx) >= 0 || (mode === 'preview' && dayIdx === 0 && !od.length);
      return '<details class="dc-day"' + (open ? ' open' : '') + '>' +
        '<summary>' + day.md + ' ' + day.wd + ' · 第 ' + day.week + ' 周' + (day.unit ? ' · ' + esc(day.unit) : '') + '（' + day.qs.length + ' 题）' +
        (rev ? ' <span style="color:var(--ok,#12b76a);font-weight:700">✓已审</span>' : '') + '</summary>' + rows + dayOps + '</details>';
    }).join('');
    let ops = '';
    if (mode === 'preview') {
      ops = '<div class="row mt12" style="gap:8px">' +
        '<button class="btn ghost grow" data-act="dcalc:preview" data-fresh="1">↻ 换一批</button>' +
        '<button class="btn primary grow" data-act="dcalc:confirmPlan">✓ 确认，按此开始</button></div>' +
        '<button class="btn soft block mt8" data-act="dcalc:setStart" data-src="preview">📅 调整开始发布日期（当前：' + esc(plan.mondayMd) + '）</button>' +
        '<button class="btn soft block mt8" data-act="dcalc:savePlan">💾 保存审阅进度（下次点「生成一周预览」接着审）</button>' +
        '<button class="btn soft block mt8" data-act="dcalc:export">🖨 导出 / 打印这一周</button>';
    } else {
      ops = '<button class="btn soft block mt12" data-act="dcalc:setup">修改设置</button>' +
        '<button class="btn soft block mt8" data-act="dcalc:export">🖨 导出 / 打印这一周</button>';
    }
    return head + days + ops;
  }

  /** 当前预览里展开着的天下标（编辑前先记下，回来还停在那天） */
  function dcOpenDays() {
    const out = [];
    document.querySelectorAll('.dc-day').forEach(function (el, i) { if (el.open) out.push(i); });
    return out;
  }

  /** 首页每日计算卡片：setup（未设置/新学期/未确认）/ pending（已确认未开始）/ active / weekDone */
  function dcalcCardHtml() {
    const dc = S.cache.dcalc;
    if (!dc || dc.state === 'setup') {
      return '<section class="card" style="border-left:3px solid var(--brand)">' +
        '<div class="card-h"><h3>每日计算 · ' + (dc && dc.semNew ? '新学期开始啦' : '先设置一下') + '</h3></div>' +
        dcalcSetupBody() +
      '</section>';
    }
    if (dc.state === 'pending') {
      const d = new Date(dc.planStart + 'T00:00:00');
      return '<section class="card" style="border-left:3px solid var(--ok,#12b76a)">' +
        '<div class="card-h"><h3>每日计算 · 已确认 ✓</h3>' +
          '<button class="small" style="color:var(--brand);font-weight:600" data-act="dcalc:setup">设置 ✎</button></div>' +
        '<p class="muted" style="margin-bottom:4px">' + (d.getMonth() + 1) + '月' + d.getDate() + '日（周' + '日一二三四五六'[d.getDay()] + '）开始按顺序发布，每天 ' + dc.perDay + ' 题（' + esc(dc.grade) + ' · 难度：' + (dc.diffL || '中等') + '（每天 ' + (dc.trapN || 0) + ' 道易错）。</p>' +
        '<p class="muted" style="margin-bottom:8px">本周（第 ' + dc.weekNo + ' 周）题型：' + esc(dc.kindsText || '') + (dc.weekSaved ? '' : '　<span style="color:var(--danger)">本周还没保存，点「设置 ✎」保存</span>') + '</p>' +
        '<button class="btn soft block" data-act="dcalc:planView">先看一周计划</button>' +
        '<button class="btn soft block mt8" data-act="dcalc:setStart" data-src="cfg">📅 调整开始发布日期（当前：' + (d.getMonth() + 1) + '月' + d.getDate() + '日）</button>' +
        '<button class="btn soft block mt8" data-act="dcalc:student">🖥 学生投屏页（教室浏览器打开，只显示题目和倒计时）</button>' +
      '</section>';
    }
    if (dc.state === 'weekDone') {
      return '<section class="card" style="border-left:3px solid var(--ok,#12b76a)">' +
        '<div class="card-h"><h3>每日计算 · 本周计划已完成</h3></div>' +
        '<p class="muted" style="margin-bottom:8px">' + esc(dc.grade) + ' · 本周一到周五的题已发布完，预览并确认下一周后继续。</p>' +
        '<button class="btn primary block" data-act="dcalc:setup">预览并确认下一周</button>' +
        '<button class="btn soft block mt8" data-act="dcalc:student">🖥 学生投屏页（教室浏览器打开，只显示题目和倒计时）</button>' +
      '</section>';
    }
    // active
    const d = new Date(dc.dateKey + 'T00:00:00');
    const timerTxt = dcFmtSec(dcTimerIdleSecs());
    const rows = dc.qs.map(function (g, i) {
      return '<div class="dc-q"><span><span class="dc-num">' + (i + 1) + '</span>' + esc(g.q) + '</span>' +
        '<span class="dc-ans" style="display:none">答案：' + esc(g.a) + '</span></div>';
    }).join('');
    return '<section class="card">' +
      '<div class="card-h"><h3>每日计算 · ' + dc.wd + '（' + (d.getMonth() + 1) + '月' + d.getDate() + '日）</h3>' +
        '<button class="small" style="color:var(--brand);font-weight:600" data-act="dcalc:setup">设置 ✎</button></div>' +
      '<p class="muted" style="margin-bottom:6px">' + esc(dc.grade) + ' · 第 ' + dc.week + ' 周' + (dc.unit ? ' · ' + esc(dc.unit) : '') + ' · 难度：' + (dc.diffL || '中等') + (dc.trapN ? '（' + dc.trapN + ' 道易错）' : '') + ' · 共 ' + dc.qs.length + ' 题，答案已隐藏</p>' +
      rows +
      '<div class="row mt12" style="gap:8px">' +
        '<button class="btn soft grow" data-act="dcalc:timer"><span id="dcTime" class="dc-time">' + timerTxt + '</span> · 倒计时开始</button>' +
        '<button class="btn primary grow" data-act="dcalc:ans">对答案</button>' +
      '</div>' +
      '<div class="row mt8" style="gap:8px">' +
        '<button class="btn soft grow" data-act="dcalc:reset">↺ 重置</button>' +
        '<button class="btn soft grow" data-act="dcalc:restore">恢复</button>' +
      '</div>' +
      '<button class="btn soft block mt8" data-act="dcalc:student">🖥 学生投屏页（教室浏览器打开，只显示题目和倒计时）</button>' +
    '</section>';
  }


  /* =========================================================
   * 考点 × 单元：给考点名自动带上「·第N单元」后缀
   * ======================================================= */
  function unitSuffixOf(unit, subject, grade) {
    if (!unit) return '';
    const cat = Catalog.get(subject, grade, S.defaults.term, S.defaults.version);
    const i = cat.indexOf(unit);
    return i >= 0 ? '·第' + (i + 1) + '单元' : '';
  }

  /**
   * 按单元解析考点：
   *  - 有章节时考点名带「·第N单元」后缀，同单元同考点自动归到一起；
   *  - 已带后缀的先按精确匹配复用，避免被模糊规则并回无后缀考点。
   */
  /** 从「·第N单元」后缀反推单元名（不在目录返回 ''） */
  function unitSuffixToUnit(name, subject, grade) {
    const m = String(name || '').match(/·第(\d+)单元$/);
    if (!m) return '';
    const cat = Catalog.get(subject, grade, S.defaults.term, S.defaults.version);
    const i = Number(m[1]) - 1;
    return (i >= 0 && i < cat.length) ? cat[i] : '';
  }

  /** 复习章节：章节名带「复习」的（期中复习 / 整理与复习 / 自定义的期末专项复习等） */
  function isReviewUnit(u) { return /复习/.test(u || ''); }

  /** 这道题「复习自哪些单元」：每道题各自选、可多选；老草稿只有 session.reviewOf 单值时兜底成一个 */
  function draftReviewUnits(d) {
    if (!d) return [];
    const arr = Array.isArray(d.reviewUnits) ? d.reviewUnits : (d.reviewOf ? [d.reviewOf] : []);
    const out = [];
    arr.forEach(function (u) {
      u = String(u || '').trim();
      if (u && out.indexOf(u) < 0) out.push(u);
    });
    return out;
  }
  function draftReviewLabel(d) {
    const us = draftReviewUnits(d);
    if (!us.length) return '';
    return us.length === 1 ? us[0] : (us[0] + ' 等 ' + us.length + ' 个单元');
  }

  /** 这道题的考点落在哪个单元（v1.23.0）：考点自带 units[0] → 考点名「·第N单元」后缀 */
  function draftPointUnit(d, s) {
    if (!d) return '';
    const ss = s || S.session || S.defaults || {};
    const pts = (d.points && d.points.length)
      ? d.points
      : (d.point ? [{ name: d.point, units: d.pointUnit ? [d.pointUnit] : [] }] : []);
    for (let i = 0; i < pts.length; i++) {
      const u = (pts[i].units && pts[i].units[0]) || unitSuffixToUnit(pts[i].name, ss.subject, ss.grade);
      if (u && !isReviewUnit(u)) return u;
    }
    return '';
  }

  /**
   * 复习章节自动填「复习单元」（v1.23.0）：考点已经落在第 N 单元，就不该再让人看到「复习单元待选」。
   * 只填还没选、且没被手动改过的题（d.reviewManual = 老师自己点过）。
   */
  function autoFillReviewUnits(drafts, s) {
    const ss = s || S.session;
    if (!ss || !isReviewUnit(ss.unit)) return 0;
    let n = 0;
    (drafts || []).forEach(function (d) {
      if (!d || d.reviewManual) return;
      if (draftReviewUnits(d).length) return;
      const u = draftPointUnit(d, ss);
      if (!u) return;
      d.reviewUnits = [u];
      d.reviewAuto = true;
      n++;
    });
    return n;
  }

  /** 这道题在某个单元下勾的课时（v1.23.0 可多个，老草稿兼容单值 d.lesson） */
  function draftLessonsOf(d, unit) {
    if (!d) return [];
    const map = (d.lessonsByUnit && typeof d.lessonsByUnit === 'object') ? d.lessonsByUnit : {};
    const out = [];
    (Array.isArray(map[unit]) ? map[unit] : []).forEach(function (L) {
      const v = String(L || '').trim();
      if (v && out.indexOf(v) < 0) out.push(v);
    });
    if (!out.length && d.lesson) {
      const own = unit ? (draftReviewUnits(d).indexOf(unit) >= 0 || unit === draftPointUnit(d, S.session)) : true;
      if (own) out.push(String(d.lesson).trim());
    }
    return out;
  }

  /** 题库里的题：某单元下挂的全部课时（v1.23.0 起支持一题多课时） */
  function qLessonListOf(q, unit) {
    if (!q) return [];
    const out = [];
    const one = qLessonOf(q, unit);
    if (one) out.push(one);
    const extra = (q.lessonsByUnit && q.lessonsByUnit[unit]) || [];
    (Array.isArray(extra) ? extra : []).forEach(function (L) {
      const v = String(L || '').trim();
      if (v && out.indexOf(v) < 0) out.push(v);
    });
    return out;
  }

  /* v1.64.0：用户手动新建/改名考点时，若输入名与已有考点「相近但不同名」，先问一句是否并入。
     用户选「是」→ 复用已有考点；选「否」→ 按用户原名新建。完全同名/完全不相干都不问。
     测试可注入 _pointMergeAsk 钩子（返回 true/false）代替 UI.confirm。 */
  let _pointMergeAsk = null;
  function setPointMergeAsk(fn) { _pointMergeAsk = fn || null; }
  async function askPointMerge(near, typedName, mode) {
    const name = near.point.name;
    const text = mode === 'rename'
      ? ('你改的名字「' + typedName + '」和已有考点「' + name + '」比较接近。\n\n' +
         '要把当前考点并入「' + name + '」吗？\n选「取消」则只改名、不并入。')
      : ('你输入的考点「' + typedName + '」和已有考点「' + name + '」比较接近。\n\n' +
         '要把这次的考点并入「' + name + '」吗？\n选「取消」则按你输入的名字单独新建。');
    if (_pointMergeAsk) {
      let yes = false;
      try { yes = await _pointMergeAsk(near, typedName); } catch (e) { yes = false; }
      return !!yes;
    }
    return !!(await UI.confirm(text));
  }
  /** strict 新建前探测相近考点并询问；返回 near（用户同意并入）/ null（按原名新建） */
  async function askMergeNear(base, subject, grade) {
    const near = await Normalize.findNear(base, { subject: subject, grade: grade });
    if (!near || !near.point) return null;
    return (await askPointMerge(near, base)) ? near : null;
  }

  async function resolveUnitPoint(rawName, unit, subject, grade, strict) {
    // v1.63.0：strict＝用户手动新建/编辑考点——原样保留名字，不做别名/模糊归并
    const base = (strict ? (String(rawName || '').trim().replace(/\s+/g, '') || '未分类') : (Normalize.pretty(rawName || '') || '未分类'));
    const suf = unitSuffixOf(unit, subject, grade);
    const suffixed = (base !== '未分类' && suf && !/第\d+单元$/.test(base)) ? base + suf : base;
    const pts = (await DB.all('points')).filter(function (p) {
      return p.subject === subject && p.grade === grade;
    });

    // 1) 单元在目录里：考点名带「·第N单元」后缀，只在同后缀考点里精确匹配，
    //    匹配不到就新建——绝不合并到其他单元的同名考点
    //    也不套用全局同义词表：老师在这个单元写「轴对称图形」就该是「轴对称图形」，
    //    改写成「平面图形的认识」正是分类被改乱的原因
    if (suffixed !== base) {
      const target = base + suf;
      const n = Normalize.norm(target);
      // strict：只认一字不差的同名（含去后缀比较），绝不因「解决问题/的」被剥离而误并到别的考点
      const hit = strict
        ? pts.find(function (p) { return String(p.name || '').trim().replace(/\s+/g, '') === target || Normalize.pointBase(p.name) === base; })
        : pts.find(function (p) { return p.norm === n; });
      if (hit) {
        if (unit && (hit.units || []).indexOf(unit) < 0) {
          hit.units = (hit.units || []).concat([unit]);
          await DB.put('points', hit);
        }
        return { point: hit, isNew: false, matched: 'exact', score: 1 };
      }
      // v1.64.0 strict：无一字不差同名，但若有相近考点，先问用户是否并入
      if (strict) {
        const near = await askMergeNear(base, subject, grade);
        if (near) {
          const np = near.point;
          if (unit && (np.units || []).indexOf(unit) < 0) {
            np.units = (np.units || []).concat([unit]);
            await DB.put('points', np);
          }
          return { point: np, isNew: false, matched: 'user-merge', score: near.score };
        }
      }
      // 新建带后缀的考点（别名记下无后缀叫法，方便下次联想）
      const point = {
        id: Util.uid('p'), name: target, norm: n,
        subject: subject, grade: grade, units: unit ? [unit] : [],
        aliases: [base],
        count: 0, createdAt: Date.now()
      };
      await DB.put('points', point);
      return { point: point, isNew: true, matched: 'unit-new', score: 1 };
    }

    // 2) 选了单元但单元不在目录（没有「第N单元」后缀可用）：
    //    只在「同单元」的考点里按名字/别名找，找不到就新建——不做跨单元归并
    if (unit) {
      const nb = Normalize.norm(base);
      const sameUnit = pts.filter(function (p) {
        return (p.units || []).indexOf(unit) >= 0 || unitSuffixToUnit(p.name, subject, grade) === unit;
      });
      const hit = strict
        ? sameUnit.find(function (p) { return String(p.name || '').trim().replace(/\s+/g, '') === base || Normalize.pointBase(p.name) === base; })
        : sameUnit.find(function (p) {
            return p.norm === nb || Normalize.pretty(pointBaseName(p.name)) === base ||
              (p.aliases || []).some(function (a) { return Normalize.pretty(a) === base; });
          });
      if (hit) {
        if ((hit.units || []).indexOf(unit) < 0) {
          hit.units = (hit.units || []).concat([unit]);
          await DB.put('points', hit);
        }
        return { point: hit, isNew: false, matched: 'unit-exact', score: 1 };
      }
      // v1.64.0 strict：同单元无精确同名，但若有相近考点，先问用户是否并入
      if (strict) {
        const near = await askMergeNear(base, subject, grade);
        if (near) {
          const np = near.point;
          if ((np.units || []).indexOf(unit) < 0) {
            np.units = (np.units || []).concat([unit]);
            await DB.put('points', np);
          }
          return { point: np, isNew: false, matched: 'user-merge', score: near.score };
        }
      }
      const point = {
        id: Util.uid('p'), name: base, norm: nb,
        subject: subject, grade: grade, units: [unit],
        aliases: [base], count: 0, createdAt: Date.now()
      };
      await DB.put('points', point);
      return { point: point, isNew: true, matched: 'unit-new', score: 1 };
    }

    // 3) 没选单元：strict 走严格模式（原样新建），否则按原来的全局同义规则解析
    if (strict) {
      // v1.64.0：严格模式在新建前，若名字与已有考点相近，先问用户是否并入
      const near = await askMergeNear(base, subject, grade);
      if (near) return { point: near.point, isNew: false, matched: 'user-merge', score: near.score };
      return Normalize.resolveStrict(base, { subject: subject, grade: grade });
    }
    return Normalize.resolve(base, { subject: subject, grade: grade });
  }

  /* ---- 一题挂多个考点 / 多个单元 ----
   * q.points = [{id, name}]，q.units = ['单元名']；
   * 老数据没有数组字段时回退到单值字段 pointId/pointName/unit。 */
  function qUnitsOf(q) {
    if (!q) return [];
    const arr = (q.units && q.units.length) ? q.units.filter(Boolean) : (q.unit ? [q.unit] : []);
    return arr.length ? arr : ['未归类'];
  }
  function qPointsOf(q) {
    if (!q) return [];
    const arr = (q.points && q.points.length) ? q.points.filter(p => p && p.name).map(p => ({ id: p.id || '', name: p.name })) : [];
    if (q.pointId || q.pointName) {
      const first = arr[0];
      if (!first || first.id !== q.pointId) arr.unshift({ id: q.pointId || '', name: q.pointName || '未分类' });
    }
    if (!arr.length) arr.push({ id: '', name: '未分类' });
    return arr;
  }
  /* ---- 课时（单元下的再分类）----
   * q.lessons 与 q.units 按下标一一对应（第 i 个单元的课时 = lessons[i]，空串表示没分课时）；
   * 老数据没有数组字段时回退 q.lesson（主单元的课时）。 */
  function qLessonOf(q, unit) {
    if (!q) return '';
    const us = (q.units && q.units.length) ? q.units : (q.unit ? [q.unit] : []);
    const i = us.indexOf(unit);
    if (i >= 0 && q.lessons && q.lessons[i]) return q.lessons[i];
    return (i === 0 && q.lesson) ? q.lesson : '';
  }
  function qLessonsOf(q) {
    if (!q) return [];
    const us = (q.units && q.units.length) ? q.units : (q.unit ? [q.unit] : []);
    return us.map(function (u, i) {
      return (q.lessons && q.lessons[i]) || (i === 0 && q.lesson) || '';
    });
  }
  /** 题库某单元下出现过的课时名（去重）；目录里配好的课时排在最前面 */
  function knownLessonsOf(unit, subject, grade) {
    const out = [];
    const sbj = subject || S.defaults.subject, gd = grade || S.defaults.grade;
    // 目录里配好的课时优先：目录配了课时就只给目录课时（老师编辑目录后，重选课时只看到目录里的课时名）
    Catalog.lessonsOf(sbj, gd, S.defaults.term, S.defaults.version, unit || '').forEach(function (L) {
      if (L && out.indexOf(L) < 0) out.push(L);
    });
    if (out.length) return out;
    (S.cache.bankQ || []).forEach(function (q) {
      const us = (q.units && q.units.length) ? q.units : (q.unit ? [q.unit] : []);
      us.forEach(function (u, i) {
        if (unit && u !== unit) return;
        const L = (q.lessons && q.lessons[i]) || (!unit && i === 0 && q.lesson) || '';
        if (L && out.indexOf(L) < 0) out.push(L);
      });
    });
    return out;
  }

  /* ---- 课时：按「这道题所属的单元」给选项（v1.18.0） ---- */
  /** 这道题该按哪个单元选课时：题目单元 → 考点自带单元 → 考点名「·第N单元」后缀 */
  function lessonUnitOf(q, subject, grade) {
    if (!q) return '';
    const us = qUnitsOf(q).filter(function (u) { return u && u !== '未归类'; });
    if (us.length) return us[0];
    const sbj = subject || q.subject || S.defaults.subject;
    const gd = grade || q.grade || S.defaults.grade;
    const pts = qPointsOf(q);
    for (let i = 0; i < pts.length; i++) {
      const u = unitSuffixToUnit(pts[i].name, sbj, gd);
      if (u) return u;
    }
    return '';
  }
  /** 草稿（还没入库）该按哪个单元选课时 */
  function lessonUnitOfDraft(d, s) {
    if (!d || !s) return '';
    // 复习章节（v1.22.0）：每道题各自选「复习自哪个单元」→ 课时按那个单元列；没选就看考点带的单元
    if (isReviewUnit(s.unit)) {
      const ru = draftReviewUnits(d)[0];
      if (ru) return ru;
      const pts0 = (d.points && d.points.length) ? d.points : (d.point ? [{ name: d.point, units: d.pointUnit ? [d.pointUnit] : [] }] : []);
      for (let i = 0; i < pts0.length; i++) {
        const u0 = (pts0[i].units && pts0[i].units[0]) || unitSuffixToUnit(pts0[i].name, s.subject, s.grade);
        if (u0) return u0;
      }
      return s.unit;
    }
    if (s.unit) return s.unit;
    const pts = (d.points && d.points.length) ? d.points : (d.point ? [{ name: d.point, units: d.pointUnit ? [d.pointUnit] : [] }] : []);
    for (let i = 0; i < pts.length; i++) {
      const u = (pts[i].units && pts[i].units[0]) || unitSuffixToUnit(pts[i].name, s.subject, s.grade);
      if (u) return u;
    }
    return '';
  }
  /** 某单元在题库里已经用过的课时（不看目录） */
  function usedLessonsOf(unit, subject, grade) {
    const out = [];
    (S.cache.bankQ || []).forEach(function (q) {
      const us = qUnitsOf(q);
      us.forEach(function (u, i) {
        if (unit && u !== unit) return;
        if (!unit && i > 0) return;
        const L = (q.lessons && q.lessons[i]) || (i === 0 && q.lesson) || '';
        if (L && L !== '无' && out.indexOf(L) < 0) out.push(L);
      });
    });
    return out;
  }
  /** 选课时能看到的全部课时：目录课时 + 题库里用过的（两者取并集，谁也不藏） */
  function lessonChoices(unit, subject, grade) {
    const out = [];
    const push = function (L) { if (L && L !== '无' && out.indexOf(L) < 0) out.push(L); };
    const sbj = subject || S.defaults.subject, gd = grade || S.defaults.grade;
    Catalog.lessonsOf(sbj, gd, S.defaults.term, S.defaults.version, unit || '').forEach(push);
    usedLessonsOf(unit, subject, grade).forEach(push);
    return out;
  }

  /* ---- 练习类型（v1.20.0：可在「我的」里自己增删改名，不再写死在 CONFIG） ---- */
  const PTYPE_KEY = 'tiku.ptypes';
  const PracticeTypes = (function () {
    function list() {
      let arr = null;
      try { arr = JSON.parse(localStorage.getItem(PTYPE_KEY) || 'null'); } catch (e) { arr = null; }
      const base = (Array.isArray(arr) && arr.length) ? arr : CONFIG.practiceTypes.slice();
      const out = [];
      base.forEach(function (t) {
        t = String(t || '').trim();
        if (t && out.indexOf(t) < 0) out.push(t);
      });
      return out.length ? out : CONFIG.practiceTypes.slice();
    }
    function save(arr) {
      const out = [];
      (arr || []).forEach(function (t) {
        t = String(t || '').trim();
        if (t && out.indexOf(t) < 0) out.push(t);
      });
      try { localStorage.setItem(PTYPE_KEY, JSON.stringify(out)); } catch (e) {}
      try { Catalog.bumpStamp('ptypes'); } catch (e) {}
      try { if (typeof scheduleSyncPush === 'function') scheduleSyncPush(); } catch (e) {}
      return out;
    }
    function reset() {
      try { localStorage.removeItem(PTYPE_KEY); } catch (e) {}
      try { Catalog.bumpStamp('ptypes'); } catch (e) {}
      try { if (typeof scheduleSyncPush === 'function') scheduleSyncPush(); } catch (e) {}
      return CONFIG.practiceTypes.slice();
    }
    return { list: list, save: save, reset: reset };
  })();

  /* ---- 练习名称 / 练习类型 / 页码 ----
   * 老题目只有 batchName（如「数学练习册P23」）：没显式字段时按关键词推断类型、从名称里取页码，
   * 这样以前录的题也能直接用新筛选，不用重新录。 */
  function practiceNameOf(q) { return String((q && q.batchName) || '').trim(); }
  function practiceTypeOf(q) {
    if (!q) return '';
    if (q.practiceType) return q.practiceType;
    const n = practiceNameOf(q);
    if (!n) return '';
    if (/口算/.test(n)) return '口算本';
    if (/练习册|补充习题|配套|作业本/.test(n)) return '配套练习册';
    if (/卷|测试|考试|单元/.test(n)) return '单元测试';
    if (/课本|教材/.test(n)) return '课本习题';
    return '';
  }
  function pageNoOf(q) {
    if (q && q.pageNo) return String(q.pageNo).replace(/^[Pp]\.?\s*/, '');
    const m = practiceNameOf(q).match(/[Pp]\.?\s*(\d{1,3})/);
    return m ? m[1] : '';
  }
  /** 中文数字（1-99），单元标题用 */
  function cnNum(n) {
    n = Number(n);
    if (!n || n < 0) return '';
    const d = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
    if (n < 10) return d[n];
    if (n === 10) return '十';
    if (n < 20) return '十' + d[n % 10];
    if (n < 100) return d[Math.floor(n / 10)] + '十' + (n % 10 ? d[n % 10] : '');
    return String(n);
  }
  /** 单元卡标题：「第几单元」用汉字 + 单元名（如 第三单元 · 小数除法）；不在目录里就原样显示 */
  function unitLabelOf(unit, subject, grade) {
    if (!unit || unit === '未归类') return unit || '';
    const sbj = subject || (S.bank && S.bank.subject !== '全部' ? S.bank.subject : S.defaults.subject);
    const gd = grade || (S.bank && S.bank.grade !== '全部' ? S.bank.grade : S.defaults.grade);
    const cat = Catalog.get(sbj, gd, S.defaults.term, S.defaults.version);
    const i = cat.indexOf(unit);
    return i >= 0 ? '第' + cnNum(i + 1) + '单元 · ' + unit : unit;
  }

  /* ---- 一键撤销 / 恢复 ----
   * 只针对题目数据：操作前抓一份原样（before），操作后再抓一份（after）；
   * 撤销 = 把 before 写回，恢复 = 把 after 写回 —— 删掉的题会整条回来。 */
  const Undo = (function () {
    const CAP = 20;
    const stack = [];
    let idx = -1;
    async function snap(ids) {
      const m = {};
      for (const id of (ids || [])) m[id] = (await DB.get('questions', id)) || null;
      return m;
    }
    async function begin(ids) { return await snap([].concat(ids || [])); }
    async function end(label, before) {
      const ids = Object.keys(before || {});
      if (!ids.length) return false;
      const after = await snap(ids);
      let changed = false;
      for (const id of ids) {
        if (JSON.stringify(before[id]) !== JSON.stringify(after[id])) { changed = true; break; }
      }
      if (!changed) return false;
      stack.splice(idx + 1);
      stack.push({ label: label || '操作', before: before, after: after });
      if (stack.length > CAP) stack.shift();
      idx = stack.length - 1;
      return true;
    }
    async function write(map) {
      for (const id of Object.keys(map)) {
        if (map[id]) await DB.put('questions', map[id]);
        else await DB.del('questions', id);
      }
      try { await Store.Points.recount(); } catch (e) { /* 计数失败不影响撤销 */ }
    }
    async function undo() {
      if (idx < 0) return false;
      const e = stack[idx];
      await write(e.before);
      idx--;
      return e.label;
    }
    async function redo() {
      if (idx >= stack.length - 1) return false;
      const e = stack[idx + 1];
      await write(e.after);
      idx++;
      return e.label;
    }
    function state() {
      return {
        canUndo: idx >= 0, canRedo: idx < stack.length - 1,
        undoLabel: idx >= 0 ? stack[idx].label : '',
        redoLabel: idx < stack.length - 1 ? stack[idx + 1].label : ''
      };
    }
    function clear() { stack.length = 0; idx = -1; }
    return { begin: begin, end: end, undo: undo, redo: redo, state: state, clear: clear };
  })();

  /* ---- 筛选条件（练习名称 → 练习类型 / 页码 / 单元 / 课时 / 考点 / 题型 / 难度）
   * 每项都是「有选就缩小范围，没选就不限」 */
  function matchFilter(q, f) {
    f = f || {};
    if (f.practice && practiceNameOf(q) !== f.practice) return false;
    if (f.ptype && practiceTypeOf(q) !== f.ptype) return false;
    if (f.page && pageNoOf(q) !== String(f.page)) return false;
    if (f.unit && qUnitsOf(q).indexOf(f.unit) < 0) return false;
    if (f.lesson) {
      const hit = qUnitsOf(q).some(function (u) {
        return (!f.unit || u === f.unit) && qLessonListOf(q, u).indexOf(f.lesson) >= 0;
      });
      if (!hit) return false;
    }
    if (f.point && !qPointsOf(q).some(function (p) { return p.name === f.point; })) return false;
    if (f.type && f.type !== '全部' && q.type !== f.type) return false;
    if (f.difficulty && String(q.difficulty) !== String(f.difficulty)) return false;
    return true;
  }
  function filterQuestions(qs, f) {
    return (qs || []).filter(function (q) { return matchFilter(q, f); });
  }
  function hasFilter(f) {
    f = f || {};
    return !!(f.practice || f.ptype || f.page || f.unit || f.lesson || f.point ||
      (f.type && f.type !== '全部') || f.difficulty ||
      (f.multiUnit && f.multiUnit.length) || (f.multiPoint && f.multiPoint.length));
  }

  /* ---- 目录课时 · 自动配对与自动归类 ----
   * 1) syncCatalogLessons：题库里某单元已经用过的课时，自动配对进教材目录（老师可在设置里改）；
   * 2) autoAssignLessons：目录里配好课时后，按「考点名 ↔ 课时名」自动把没课时的题归到课时，
   *    判断不出的留给「分配课时」批量工具（按考点选课时或「无」）。 */
  function catalogLessonsAll(subject, grade) {
    const out = {};
    Catalog.get(subject, grade, S.defaults.term, S.defaults.version).forEach(function (u) {
      out[u] = Catalog.lessonsOf(subject, grade, S.defaults.term, S.defaults.version, u);
    });
    return out;
  }
  /** 题库已用课时 → 自动并入目录（返回并入了几个单元） */
  async function syncCatalogLessons(subject, grade) {
    const sbj = subject || S.defaults.subject, gd = grade || S.defaults.grade;
    const used = {};
    (S.cache.bankQ || []).forEach(function (q) {
      if (q.subject !== sbj || q.grade !== gd) return;
      const us = (q.units && q.units.length) ? q.units : (q.unit ? [q.unit] : []);
      const ls = qLessonsOf(q);
      us.forEach(function (u, i) {
        if (!u || u === '未归类' || !ls[i] || ls[i] === '无') return;   // 「无」是显式标记，不配对进目录
        (used[u] = used[u] || []);
        if (used[u].indexOf(ls[i]) < 0) used[u].push(ls[i]);
      });
    });
    let n = 0;
    /* v1.31.0：自动配对不算「老师改过目录」。原来 setLessons 会把 lessons 时间戳顶到 now，
       导致本机时间戳永远最新、另一台设备真实编辑的课时被当成旧数据忽略（目录同步不过去的根因） */
    const prevStamp = (Catalog.stamps() || {}).lessons || 0;
    Object.keys(used).forEach(function (u) {
      const cur = Catalog.lessonsOf(sbj, gd, S.defaults.term, S.defaults.version, u);
      const merged = cur.slice();
      used[u].forEach(function (L) { if (merged.indexOf(L) < 0) merged.push(L); });
      if (merged.length !== cur.length) { Catalog.setLessons(sbj, gd, S.defaults.term, S.defaults.version, u, merged); n++; }
    });
    if (n && prevStamp) Catalog.bumpStamp('lessons', prevStamp);   // 拨回原时间戳
    else if (n && !prevStamp) {   // 本来没有时间戳就清掉，别留下一个「now」
      try {
        const sk = 'tiku.settings.stamps';
        const s0 = JSON.parse(localStorage.getItem(sk) || '{}');
        delete s0.lessons; localStorage.setItem(sk, JSON.stringify(s0));
      } catch (e) {}
    }
    return n;
  }
  /** 考点基本名（去掉「·第N单元」后缀） */
  function pointBaseName(name) {
    return String(name || '').replace(/·第\d+单元$/, '').trim();
  }
  /** 目录配好课时后：按考点名匹配课时，把没课时的题自动归类。返回 { assigned, pending } */
  async function autoAssignLessons(subject, grade) {
    const sbj = subject || S.defaults.subject, gd = grade || S.defaults.grade;
    const catLs = catalogLessonsAll(sbj, gd);
    const all = await Store.Questions.list({});
    let assigned = 0, pending = 0;
    for (const q of all) {
      if (q.subject !== sbj || q.grade !== gd) continue;
      const us = (q.units && q.units.length) ? q.units : (q.unit ? [q.unit] : []);
      if (!us.length) continue;
      const ls = qLessonsOf(q);
      // 已经全有课时（含显式「无」）的题不动
      const needIdx = [];
      us.forEach(function (u, i) { if (!ls[i]) needIdx.push(i); });
      if (!needIdx.length) continue;
      const bases = qPointsOf(q).map(function (p) { return pointBaseName(p.name); }).filter(Boolean);
      const patchLessons = ls.slice();
      let changed = false;
      needIdx.forEach(function (i) {
        const u = us[i];
        const lessons = catLs[u] || [];
        if (!lessons.length) return;
        const hits = lessons.filter(function (L) {
          return bases.some(function (b) { return b === L || b.indexOf(L) >= 0 || L.indexOf(b) >= 0; });
        });
        if (hits.length === 1) { patchLessons[i] = hits[0]; changed = true; }
      });
      if (changed) {
        await Store.Questions.update(q.id, { lessons: patchLessons, lesson: patchLessons.filter(Boolean)[0] || q.lesson || '' });
        assigned++;
      } else {
        pending++;
      }
    }
    return { assigned: assigned, pending: pending };
  }
  /** 某单元下「还没有课时」的题（显式『无』也算已分配） */
  function unassignedOf(q, unit) {
    const us = (q.units && q.units.length) ? q.units : (q.unit ? [q.unit] : []);
    if (us.indexOf(unit) < 0) return false;
    return !qLessonListOf(q, unit).length;
  }
  /** 写库时同步主字段（pointId/pointName/unit 取第一个），保证老逻辑不受影响 */
  function syncPrimaryRef(q) {
    const pts = qPointsOf(q);
    q.points = pts;
    q.pointId = pts[0].id;
    q.pointName = pts[0].name;
    const us = qUnitsOf(q);
    q.units = us;
    q.unit = us[0] === '未归类' ? '' : us[0];
    return q;
  }

  /* =========================================================
   * UI 基础组件：toast / sheet / 对话框
   * ======================================================= */
  const UI = {
    toast(msg, ms, opt) {
      const t = document.getElementById('toast');
      if (opt && opt.label && opt.act) {
        // 带操作按钮的提示（例如「已入库 · 撤销」）；按钮文字/动作走 data-act 代理
        t.innerHTML = '<span>' + esc(msg) + '</span>' +
          '<button class="toast-act" data-act="' + esc(opt.act) + '">' + esc(opt.label) + '</button>';
        t.classList.add('with-act');
      } else {
        t.classList.remove('with-act');
        t.textContent = msg;
      }
      t.classList.add('show');
      clearTimeout(UI._tt);
      UI._tt = setTimeout(function () { t.classList.remove('show'); }, ms || 1800);
    },

    sheet(opts) {
      /* closeAct：点遮罩 / 点「关闭」时触发的动作，默认 sheet:close（直接关）。
         编辑题弹窗传 dcalc:editCancel——取消只是放弃这一题的修改，回到预览。 */
      const closeAct = opts.closeAct || 'sheet:close';
      sheetRoot.innerHTML =
        '<div class="sheet-mask" data-act="' + closeAct + '"></div>' +
        '<div class="sheet">' +
          '<div class="sheet-grab"></div>' +
          '<div class="sheet-h"><h3>' + esc(opts.title || '') + '</h3>' +
            '<span class="sheet-acts">' + (opts.acts || '') +
            '<button class="x" data-act="' + closeAct + '">关闭</button></span></div>' +
          '<div class="sheet-b">' + (opts.body || '') + '</div>' +
        '</div>';
      sheetRoot.classList.add('show');
      if (opts.onMount) opts.onMount(sheetRoot);
    },

    close() {
      sheetRoot.classList.remove('show');
      setTimeout(function () { if (!sheetRoot.classList.contains('show')) sheetRoot.innerHTML = ''; }, 260);
    },

    confirm(text) {
      return new Promise(function (resolve) {
        UI._resolve = resolve;
        UI.sheet({
          title: '确认操作',
          body: '<p style="font-size:14px;line-height:1.7;color:var(--ink-2);margin-bottom:16px">' + esc(text) + '</p>' +
            '<div class="row" style="gap:10px"><button class="btn ghost grow" data-act="dlg:no">取消</button>' +
            '<button class="btn primary grow" data-act="dlg:yes">确定</button></div>'
        });
      });
    },

    /** 多选一（2~4 个按钮）：opts: [{label, value, kind:'primary'|'ghost'}]，返回 value 或 null */
    choose(o) {
      o = o || {};
      return new Promise(function (resolve) {
        UI._resolve = resolve;
        UI._pickOpts = o.opts || [];
        UI.sheet({
          title: o.title || '请选择',
          body: '<p style="font-size:14px;line-height:1.75;color:var(--ink-2);margin-bottom:14px;white-space:pre-wrap">' + esc(o.text || '') + '</p>' +
            (o.opts || []).map(function (op, i) {
              return '<button class="btn ' + (op.kind === 'primary' ? 'primary' : 'ghost') + ' block' +
                (i ? ' mt8' : '') + '" data-act="dlg:pick" data-v="' + i + '">' + esc(op.label) + '</button>';
            }).join('')
        });
      });
    },

    prompt(opts) {
      return new Promise(function (resolve) {
        UI._resolve = resolve;
        UI.sheet({
          title: opts.title || '编辑',
          body: '<textarea class="textarea" id="dlgInput" placeholder="' + esc(opts.placeholder || '') + '" ' +
              'style="min-height:' + (opts.rows ? opts.rows * 24 : 120) + 'px">' + esc(opts.value || '') + '</textarea>' +
            (opts.hint ? '<p class="muted" style="margin:8px 2px 0">' + esc(opts.hint) + '</p>' : '') +
            '<div class="row" style="gap:10px;margin-top:14px"><button class="btn ghost grow" data-act="dlg:no">取消</button>' +
            '<button class="btn primary grow" data-act="dlg:ok">保存</button></div>',
          onMount: function () {
            const ta = document.getElementById('dlgInput');
            ta.focus();
            ta.setSelectionRange(ta.value.length, ta.value.length);
          }
        });
      });
    }
  };

  /* =========================================================
   * 选择题答案：大写字母点选（可多选）  v1.26.0
   * ======================================================= */
  const CHOICE_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
  function isChoiceType(t) { return /选择/.test(String(t || '')); }

  /** 手机端判断（v1.30.0）：讲评页在手机上只做增删题，生成讲评包留给电脑端 */
  function isPhoneUi() {
    try {
      const ua = navigator.userAgent || '';
      if (/Android|iPhone|iPod|Mobile|HarmonyOS/i.test(ua)) return true;
      // 窄窗口的电脑不算手机：必须同时是触屏（粗指针）且屏幕窄
      const mm = window.matchMedia;
      if (!mm) return false;
      return mm('(pointer: coarse)').matches && mm('(max-width: 640px)').matches;
    } catch (e) { return false; }
  }
  /** 答案里已有的字母（去重、全大写） */
  function choiceLettersOf(ans) {
    return String(ans || '').toUpperCase().replace(/[^A-F]/g, '').split('')
      .filter(function (v, i, a) { return v && a.indexOf(v) === i; });
  }
  /** 点一个字母：有就取消、没有就加上；结果按 A→F 排序、全大写。
   *  答案里还写了别的内容（如「A. 12厘米」）时只做保守追加/删除，不破坏原文。 */
  function choiceToggle(ans, L) {
    const cur = String(ans == null ? '' : ans);
    const letters = choiceLettersOf(cur);
    const rest = cur.replace(/[A-Fa-f]/g, '').replace(/[\s、,，;；.．:：/]+/g, '');
    const has = letters.indexOf(L) >= 0;
    if (rest) {
      if (has) return cur.replace(new RegExp('\\s*' + L + '\\s*', 'g'), '').replace(/^[\s、,，;；.．:：/]+|[\s、,，;；.．:：/]+$/g, '') || '';
      return (cur.trim() ? cur.trim() + ' ' : '') + L;
    }
    const next = has ? letters.filter(function (x) { return x !== L; }) : letters.concat(L);
    next.sort();
    return next.join('');
  }
  /** 字母按钮组：data-act 由调用方给，容器 id 由调用方给（便于原地刷新） */
  function choicePickHtml(cur, act, attrs, id) {
    const on = choiceLettersOf(cur);
    return '<div class="ans-pick"' + (id ? ' id="' + id + '"' : '') + '>' +
      CHOICE_LETTERS.map(function (L) {
        return '<button class="ans-pick-b' + (on.indexOf(L) >= 0 ? ' active' : '') + '" data-act="' + act + '"' +
          (attrs || '') + ' data-v="' + L + '">' + L + '</button>';
      }).join('') +
      '<span class="ans-pick-t">可多选</span></div>';
  }
  /** 原地刷新一组字母按钮的选中态 */
  function choicePickRefresh(id, ans) {
    const box = document.getElementById(id);
    if (!box) return;
    const on = choiceLettersOf(ans);
    box.querySelectorAll('.ans-pick-b').forEach(function (b) {
      b.classList.toggle('active', on.indexOf(b.dataset.v) >= 0);
    });
  }

  /* =========================================================
   * 判断题答案：√ / × 单选 + 判错原因（选填）  v1.62.0
   * ======================================================= */
  function isJudgeType(t) { return /判断/.test(String(t || '')); }
  function judgeNorm(ans) {
    const s = String(ans == null ? '' : ans).trim();
    if (/^[√✓对是正确T]$/i.test(s)) return '√';
    if (/^[×✗错否错误F]$/i.test(s)) return '×';
    return s;
  }
  /** 判断题 √× 单选按钮组；判错（×）时才让调用方显示「错误原因」输入框 */
  function judgePickHtml(cur, act, attrs, id) {
    const v = judgeNorm(cur);
    return '<div class="ans-pick judge-pick"' + (id ? ' id="' + id + '"' : '') + '>' +
      ['√', '×'].map(function (m) {
        return '<button class="ans-pick-b judge-b' + (v === m ? ' active' : '') + '" data-act="' + act + '"' +
          (attrs || '') + ' data-v="' + m + '">' + m + '</button>';
      }).join('') +
      '<span class="ans-pick-t">√ 对 / × 错（单选）</span></div>';
  }
  function judgePickRefresh(id, ans) {
    const box = document.getElementById(id);
    if (!box) return;
    const v = judgeNorm(ans);
    box.querySelectorAll('.ans-pick-b').forEach(function (b) {
      b.classList.toggle('active', v === b.dataset.v);
    });
  }

  /* =========================================================
   * 数学键盘（v1.26.0）：大写字母 + 常用数学符号
   *   连续打 A′B′C′D′ 这种图形命名：点 A → 点 ′ → 点 B … 一路连着按，
   *   不用来回切输入法；插入到光标处，原输入框的 input 事件照常触发（草稿照常写回）。
   * ======================================================= */
  const KB_QUICK = ['′', '∠', '△', '○', '□', '∥', '⊥', '°', '²', '×', '÷', '（', '）'];
  const KB_GROUPS = [
    { t: '运算', keys: ['+', '−', '×', '÷', '=', '≠', '≈', '<', '>', '≤', '≥', '±', '√', '%', '·', '/', '（', '）', '[', ']'] },
    { t: '图形与角', keys: ['′', '″', '∠', '△', '○', '□', '◇', '▭', '⌒', '∥', '⊥', '°', '△ABC', 'AB', 'CD'] },
    { t: '单位／常用字', keys: ['厘米', '分米', '米', '千米', '平方厘米', '平方米', '立方厘米', '克', '千克', '吨', '升', '毫升', '元', '角', '分'] }
  ];
  function kbTargetOk(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === 'textarea') return true;
    if (tag !== 'input') return false;
    const t = (el.getAttribute('type') || 'text').toLowerCase();
    return ['text', 'search', 'tel', 'url', 'email', ''].indexOf(t) >= 0;
  }
  function ensureKbDom() {
    if (document.getElementById('mathKb')) return;
    const wrap = document.createElement('div');
    wrap.id = 'mathKb';
    wrap.className = 'mathkb';
    wrap.innerHTML =
      '<div class="kb-h"><b>数学键盘</b><span class="muted">点符号 = 插到光标处</span>' +
        '<button class="x" data-act="kb:close">收起</button></div>' +
      '<div class="kb-quick">' + KB_QUICK.map(function (k) {
        return '<button data-act="kb:key" data-t="' + esc(k) + '">' + esc(k) + '</button>';
      }).join('') + '</div>' +
      '<div class="kb-letters">' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(function (c) {
        return '<button data-act="kb:key" data-t="' + c + '">' + c + '</button>';
      }).join('') + '</div>' +
      '<div class="kb-rows">' +
        '<button data-act="kb:more">符号 ▾</button>' +
        '<button data-act="kb:space">空格</button>' +
        '<button data-act="kb:back">⌫ 退格</button>' +
        '<button data-act="kb:close">收起</button>' +
      '</div>' +
      '<div class="kb-more">' + KB_GROUPS.map(function (g) {
        return '<div class="kb-g"><div class="kb-g-t">' + esc(g.t) + '</div><div class="kb-g-k">' +
          g.keys.map(function (k) { return '<button data-act="kb:key" data-t="' + esc(k) + '">' + esc(k) + '</button>'; }).join('') +
          '</div></div>';
      }).join('') + '</div>';
    document.body.appendChild(wrap);
    // 点键盘不要抢走输入框焦点
    wrap.addEventListener('mousedown', function (e) { e.preventDefault(); });
    wrap.addEventListener('touchstart', function (e) { if (e.target.closest('[data-act="kb:key"]')) e.preventDefault(); }, { passive: false });
  }
  function kbOpen(el) {
    ensureKbDom();
    if (kbTargetOk(el)) S.kb.target = el;
    S.kb.open = true;
    document.getElementById('mathKb').classList.add('show');
    document.body.classList.add('kb-open');
    kbKeepVisible();
  }
  function kbClose() {
    S.kb.open = false;
    S.kb.more = false;
    const el = document.getElementById('mathKb');
    if (el) { el.classList.remove('show', 'more'); }
    document.body.classList.remove('kb-open');
  }
  /** 手机上系统键盘弹起时，把面板贴到可视区域底部（不至于被系统键盘挡住） */
  function kbKeepVisible() {
    const el = document.getElementById('mathKb');
    if (!el || !S.kb.open) return;
    const vv = window.visualViewport;
    if (!vv) return;
    const gap = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    el.style.bottom = gap + 'px';
  }
  /** 在光标处插入文字（替换选区），并触发 input 让原有写回逻辑生效 */
  function kbInsert(txt) {
    const el = S.kb.target;
    if (!el || !document.body.contains(el)) { UI.toast('先点一下要填写的框'); return; }
    const s = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length;
    const e = typeof el.selectionEnd === 'number' ? el.selectionEnd : s;
    el.value = el.value.slice(0, s) + txt + el.value.slice(e);
    try { el.selectionStart = el.selectionEnd = s + txt.length; } catch (err) {}
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function kbBackspace() {
    const el = S.kb.target;
    if (!el || !document.body.contains(el)) return;
    const s = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length;
    const e = typeof el.selectionEnd === 'number' ? el.selectionEnd : s;
    if (s !== e) {
      el.value = el.value.slice(0, s) + el.value.slice(e);
      el.selectionStart = el.selectionEnd = s;
    } else if (s > 0) {
      el.value = el.value.slice(0, s - 1) + el.value.slice(s);
      el.selectionStart = el.selectionEnd = s - 1;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /* =========================================================
   * 路由
   * ======================================================= */
  const MAIN_PAGES = ['home', 'bank', 'review', 'settings'];

  /** 顶栏的一键撤销 / 恢复（题库、全部题目页共用） */
  function undoBtnsHtml() {
    const st = Undo.state();
    return '<button class="tb-btn mini" data-act="undo:do" aria-label="撤销"' +
        ' title="' + (st.canUndo ? '撤销：' + esc(st.undoLabel) : '还没有可撤销的操作') + '">↶</button>' +
      '<button class="tb-btn mini" data-act="undo:redo" aria-label="恢复"' +
        ' title="' + (st.canRedo ? '恢复：' + esc(st.redoLabel) : '还没有可恢复的操作') + '">↷</button>';
  }

  async function navigate(page, params, replace) {
    // 确认页未入库就离开：先问要不要存草稿
    if (S.page === 'confirm' && page !== 'confirm' && S.session && S.drafts.length) {
      const choice = await askDraftChoice();
      if (choice === null) return;              // 留在本页
      if (choice === 'save') storeDraft();
      else clearDraftStore();
    }
    if (!replace) {
      if (MAIN_PAGES.indexOf(page) >= 0) S.stack = [];
      else if (S.page !== page) S.stack.push({ page: S.page, params: S.params });
    }
    S.page = page;
    S.params = params || {};
    S.inlineEdit = null;
    S.solEdit = null;
    S.solEditQ = null;
    await render();
    window.scrollTo(0, 0);
  }

  async function back() {
    if (S.page === 'confirm' && S.session && S.drafts.length) {
      const choice = await askDraftChoice();
      if (choice === null) return;
      if (choice === 'save') storeDraft();
      else clearDraftStore();
    }
    const prev = S.stack.pop();
    if (prev) {
      S.page = prev.page;
      S.params = prev.params;
      await render();
    } else {
      await navigate('home', {}, true);
    }
  }

  /** 学生投屏页（?dcalc=1，v1.28.0）：教室大屏打开链接，学生只看到今天的题目和倒计时 */
  function dcStudentHtml() {
    const dc = dcalcBuild();
    let head = '', body = '';
    if (!dc || dc.state === 'setup') {
      body = '<div class="empty"><b>老师还没发布今日计算</b>请在老师设备上完成「每日计算」设置，保存后这里会自动出现今天的题目。</div>';
    } else if (dc.state === 'pending') {
      const d = new Date(dc.planStart + 'T00:00:00');
      body = '<div class="empty"><b>今日计算还没开始</b>' + (d.getMonth() + 1) + '月' + d.getDate() + '日（周' + '日一二三四五六'[d.getDay()] + '）开始发布，每天 ' + dc.perDay + ' 题。</div>';
    } else if (dc.state === 'weekDone') {
      body = '<div class="empty"><b>本周计划已完成</b>等老师确认下一周后继续。</div>';
    } else {
      const d = new Date(dc.dateKey + 'T00:00:00');
      head = '<p class="muted" style="margin-bottom:8px">' + esc(dc.grade) + ' · 第 ' + dc.week + ' 周' + (dc.unit ? ' · ' + esc(dc.unit) : '') + ' · 共 ' + dc.qs.length + ' 题</p>';
      body = dc.qs.map(function (g, i) {
        return '<div class="dc-q"><span><span class="dc-num">' + (i + 1) + '</span>' + esc(g.q) + '</span>' +
          '<span class="dc-ans" style="display:none">答案：' + esc(g.a) + '</span></div>';
      }).join('') +
        '<button class="btn primary block dc-stu-timer mt12" data-act="dcalc:timer"><span id="dcTime" class="dc-time">' + dcFmtSec(dcTimerSecs()) + '</span></button>' +
        '<div class="row mt8" style="gap:8px">' +
          '<button class="btn soft grow" data-act="dcalc:reset">↺ 重置</button>' +
          '<button class="btn soft grow" data-act="dcalc:restore">恢复</button>' +
        '</div>' +
        '<button class="btn soft block mt8" data-act="dcalc:ans">对答案</button>' +
        '<div class="stu-zoom">' +
          '<button class="stu-zoom-btn" data-act="dcalc:zoom" data-d="0.1" title="放大">＋</button>' +
          '<span class="stu-zoom-pct"></span>' +
          '<button class="stu-zoom-btn" data-act="dcalc:zoom" data-d="-0.1" title="缩小">－</button>' +
        '</div>';
    }
    return '<section class="card" style="border-left:3px solid var(--brand)">' +
      '<button class="stu-exit" data-act="dcalc:stuExit" title="回到完整版">退出</button>' +
      '<div class="card-h"><h3>每日计算' + (dc && dc.state === 'active' ? ' · ' + dc.wd + '（' + (new Date(dc.dateKey + 'T00:00:00').getMonth() + 1) + '月' + new Date(dc.dateKey + 'T00:00:00').getDate() + '日）' : '') + '</h3></div>' +
      head + body +
    '</section>';
  }

  /* v1.42.0：学生页缩放 —— 右侧 ＋/－ 调整题目字号比例（0.5~2，存 localStorage，刷新不丢） */
  function dcStuZoomGet() {
    let z = 1;
    try { z = parseFloat(localStorage.getItem('tiku:dcStuZoom')) || 1; } catch (e) {}
    return Math.min(2, Math.max(0.5, z));
  }
  function dcStuZoomApply() {
    const wrap = document.querySelector('.stu-wrap');
    if (!wrap) return;
    wrap.style.setProperty('--dc-zoom', S.dcStuZoom);
    const lbl = document.querySelector('.stu-zoom-pct');
    if (lbl) lbl.textContent = Math.round(S.dcStuZoom * 100) + '%';
  }

  function renderStudentDcalc() {
    S.dcStuZoom = dcStuZoomGet();
    topbar.innerHTML = '';
    topbar.classList.add('hidden');
    document.body.dataset.tab = 'off';
    const fab = document.getElementById('kbFab');
    if (fab) fab.style.display = 'none';
    view.innerHTML = '<div class="stu-wrap">' + dcStudentHtml() + '</div>';
    dcStuZoomApply();
  }

  async function render() {
    if (S.studentMode) { renderStudentDcalc(); return; }   // 学生投屏页：只出题目和倒计时
    const page = PAGES[S.page];
    if (!page) return;
    document.body.dataset.tab = page.tab === false ? 'off' : 'on';
    if (page.load) await page.load(S.params);
    topbar.innerHTML = page.topbar ? page.topbar(S.params) : '';
    topbar.classList.toggle('hidden', !page.topbar);
    view.innerHTML = page.html(S.params);
    if (page.after) page.after(S.params);
    // 删除/编辑后回到原位置：S._scrollAnchor 记录的是操作前那张卡的页面纵坐标
    if (typeof S._scrollAnchor === 'number') {
      const maxY = document.documentElement.scrollHeight - window.innerHeight;
      window.scrollTo(0, Math.max(0, Math.min(S._scrollAnchor, maxY)));
      S._scrollAnchor = null;
    }
    // 确认页内容有变化时自动存草稿（编辑中随时可恢复）
    if (S.page === 'confirm' && S.session && S.drafts.length) storeDraft();
    updateUndoSaveBar();   // v1.53.0：入库撤销条跟随页面刷新（有 lastSave 才显示）
    document.querySelectorAll('.tab').forEach(function (b) {
      const to = b.dataset.to || (b.dataset.act === 'cap:start' ? 'capture' : '');
      const activeMap = { home: 'home', bank: 'bank', point: 'bank', review: 'review', settings: 'settings' };
      b.classList.toggle('active', activeMap[S.page] === to);
    });
  }

  /* =========================================================
   * 共用片段
   * ======================================================= */
  const ARROW = '<svg class="arrow" viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>';

  function backBtn(label) {
    return '<button class="tb-btn" data-act="back" aria-label="返回">' +
      '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button>';
  }

  function heroStats(s) {
    return '<div class="hero-stats">' +
      '<div><b>' + s.questions + '</b><span>题目</span></div>' +
      '<div><b>' + s.points + '</b><span>考点</span></div>' +
      '<div><b>' + s.needsConfirm + '</b><span>待确认</span></div>' +
      '</div>';
  }

  function optionsHtml(q) {
    if (!q.options || !q.options.length) return '';
    return '<p class="qtext opt" style="padding-top:4px">' + q.options.map(esc).join('<br>') + '</p>';
  }

  /** 点配图放大：黑底浮层显示大图，再点一下恢复原样
   *  v1.27.0：带 qid/k 时右上角有「✎ 构图」，直接对这张题图旋转/镜像/裁剪
   *  v1.28.0：草稿（未入库）的图带 draft/k 也能放大后构图，改完同步换掉图形池里同一张 */
  function openImgLight(src, opt) {
    let box = document.getElementById('imgLight');
    if (!box) {
      box = document.createElement('div');
      box.id = 'imgLight';
      box.innerHTML = '<button class="il-edit" type="button">✎ 构图</button>' +
        '<img alt="题目图形"><div class="il-hint">点一下图片就恢复</div>';
      box.addEventListener('click', function () { box.classList.remove('show'); });
      document.body.appendChild(box);
    }
    const im = box.querySelector('img');
    const btn = box.querySelector('.il-edit');
    const isDraft = opt && opt.draft !== undefined && opt.draft !== null;
    const canEdit = (isDraft || (opt && opt.qid !== undefined && opt.qid !== null)) && opt.k !== undefined && opt.k !== null;
    btn.style.display = canEdit ? 'block' : 'none';
    btn.onclick = function (e) {
      e.stopPropagation();
      box.classList.remove('show');
      if (isDraft) editDraftImage(opt.draft, +opt.k);
      else editQImage(opt.qid, +opt.k);
    };
    im.src = src;
    box.classList.add('show');
  }

  /** 改一道已入库题里的第 k 张配图：点图放大 → 构图 → 保存替换（可撤销） */
  async function editQImage(qid, k) {
    const q = await DB.get('questions', qid);
    if (!q || !q.images || !q.images[k]) { UI.toast('这张图已经不在了'); return; }
    openImgEditor(q.images[k], async function (next) {
      const fresh = await DB.get('questions', qid);
      if (!fresh || !fresh.images || !fresh.images[k]) return;
      const before = await Undo.begin([qid]);
      fresh.images[k] = next;
      await Store.Questions.update(qid, { images: fresh.images });
      await Undo.end('配图构图', before);
      S.imgSel = {};
      UI.toast('已保存构图（可撤销）', 2200);
      await refreshQImgsSheet();
      await render();
    });
  }

  /** 改一条草稿（还没入库）里的第 k 张配图：点图放大 → 构图 → 保存替换（v1.28.0）
   *  同一张图也出现在图形池 / 其他草稿里时一起替换（跟 dpi:edit 的口径一致） */
  function editDraftImage(di, k) {
    const draft = S.drafts && S.drafts[di];
    if (!draft || !draft.images || !draft.images[k]) { UI.toast('这张图已经不在了'); return; }
    const old = draft.images[k];
    openImgEditor(old, function (next) {
      const cur = S.drafts && S.drafts[di];
      if (cur && cur.images && cur.images[k] === old) cur.images[k] = next;
      else if (cur && cur.images) { const j = cur.images.indexOf(old); if (j >= 0) cur.images[j] = next; }
      const s = S.session;
      if (s && s.imgPool) { const pi = s.imgPool.indexOf(old); if (pi >= 0) s.imgPool[pi] = next; }
      (S.drafts || []).forEach(function (dd) {
        if (!dd || !dd.images) return;
        let x = dd.images.indexOf(old);
        while (x >= 0) { dd.images[x] = next; x = dd.images.indexOf(old, x + 1); }
      });
      UI.toast('已保存构图', 2200);
      render();
    });
  }

  /** 改课时弹层「放大看题」：白卡片浮层展示题目全文（点遮罩或按钮关闭，原弹层不动） */
  function openQTextLight(q) {
    if (!q) return;
    let box = document.getElementById('qTextLight');
    if (!box) {
      box = document.createElement('div');
      box.id = 'qTextLight';
      box.innerHTML = '<div class="qtl-card"><div class="qtl-head"><b class="qtl-title"></b>' +
        '<button class="btn ghost sm" data-qtl-close>关闭</button></div>' +
        '<div class="qtl-body"></div>' +
        '<div class="il-hint">点空白处也能关闭</div></div>';
      box.addEventListener('click', function (e) {
        if (e.target === box || e.target.closest('[data-qtl-close]')) box.classList.remove('show');
      });
      document.body.appendChild(box);
    }
    box.querySelector('.qtl-title').textContent = '题目全文';
    const parts = [];
    parts.push('<p class="qtext" style="padding:0">' + esc(String(q.text || '')) + '</p>');
    if (q.options && q.options.length) parts.push(optionsHtml(q));
    if (q.images && q.images.length) {
      parts.push('<div class="dimg-list mt8">' + q.images.map(function (im) {
        return '<div class="dimg-item" data-act="img:zoom" data-src="' + esc(im.src || im) + '">' +
          '<img src="' + esc(im.src || im) + '" alt="配图" style="cursor:zoom-in"></div>';
      }).join('') + '</div>');
    }
    if (q.answer) parts.push('<div class="answer-line" style="margin-top:8px"><b>答案：</b>' + esc(isJudgeType(q.type) ? judgeNorm(q.answer) : q.answer) + '</div>');
    if (q.wrongReason) parts.push('<div class="muted" style="font-size:13px;margin-top:6px;line-height:1.6"><b>错误原因：</b>' + esc(q.wrongReason) + '</div>');
    if (q.solution) parts.push('<div class="muted" style="font-size:13px;margin-top:6px;line-height:1.6"><b>思路：</b>' + esc(q.solution) + '</div>');
    box.querySelector('.qtl-body').innerHTML = parts.join('');
    box.classList.add('show');
  }

  /** 入库题卡片里改思路（带撤销） */
  async function saveQSolution(id, text) {
    const q = await DB.get('questions', id);
    if (!q) return;
    if ((q.solution || '') === text) return;
    const before = await Undo.begin([id]);
    await Store.Questions.update(id, { solution: text });
    await Undo.end('修改解题思路', before);
  }


  /** 配图缩略图区：1 张整宽；≥2 张自动分列（2 列起随张数上调，最多 3 排）
   *  opts: { del:'删除动作', id, i, clean, tag }
   *  v1.43.0：带 del（可编辑场景）时支持长按拖动排序，data-reord 存保存动作 */
  function imgGridHtml(imgs, opts) {
    opts = opts || {};
    const n = imgs.length;
    const cols = n <= 1 ? 1 : Math.min(4, Math.max(2, Math.ceil(n / 3)));
    const wrapCls = 'dimg-list ' + (cols > 1 ? 'grid' : 'single') + ' mt8' + (opts.del ? ' dimg-reord' : '');
    const wrapStyle = cols > 1 ? ' style="grid-template-columns:repeat(' + cols + ',minmax(0,1fr))"' : '';
    const reordAct = opts.del === 'q:imgDel' ? 'q:imgReorder' : 'draft:imgReorder';
    return '<div class="' + wrapCls + '"' + wrapStyle +
      (opts.del ? ' data-reord="' + reordAct + '"' + (opts.id ? ' data-id="' + opts.id + '"' : '') +
        (opts.i !== undefined && opts.i !== null ? ' data-i="' + opts.i + '"' : '') : '') + '>' +
      imgs.map(function (src, k) {
        return '<div class="dimg-item"' + (opts.noZoom ? '' : ' data-act="img:zoom"') +
          (opts.id ? ' data-id="' + opts.id + '"' : '') +
          (opts.draft !== undefined && opts.draft !== null ? ' data-draft="' + opts.draft + '"' : '') +
          ' data-k="' + k + '">' +
          '<img src="' + src + '" alt="题目图形" loading="lazy" draggable="false">' +
          (opts.del
            ? '<button class="dimg-x" data-act="' + opts.del + '"' +
                (opts.id ? ' data-id="' + opts.id + '"' : '') +
                (opts.i !== undefined && opts.i !== null ? ' data-i="' + opts.i + '"' : '') +
                ' data-k="' + k + '" aria-label="移除图形">✕</button>'
            : '') +
          '</div>';
      }).join('') +
      (cols > 1 ? '<div class="dimg-count" style="grid-column:1/-1">共 ' + n + ' 张配图 · 点任意一张放大' + (opts.del && n > 1 ? ' · 长按拖动排序' : '') + '</div>' : '') +
      '</div>';
  }

  /** 入库题卡片上的解题思路：有思路 → 深蓝标签，点开才显示正文；没思路 → 「可添加」标签 */
  function bankSolHtml(q) {
    const openSol = S.openSol[q.id] === true;
    if (!q.solution) {
      return '<div class="sol-row">' +
        '<button class="sol-chip add" data-act="q:solAdd" data-id="' + q.id + '">＋ 可添加解题思路</button>' +
        (S.solEditQ === q.id ? solEditBox(q.id, 'qsSol', '', 'q:solClear', 'q:solSave', 'q:solCancel') : '') +
        '</div>';
    }
    return '<div class="sol-row">' +
      '<button class="sol-chip" data-act="q:solToggle" data-id="' + q.id + '">💡 解题思路' + (openSol ? ' ▾' : ' ▸') + '</button>' +
      '</div>' +
      (openSol
        ? (S.solEditQ === q.id
          ? solEditBox(q.id, 'qsSol', q.solution, 'q:solClear', 'q:solSave', 'q:solCancel')
          : '<div class="solution-box tap" data-act="q:solEdit" data-id="' + q.id + '" title="点一下直接改思路">' + esc(q.solution) + '</div>')
        : '');
  }

  /** 思路的原地编辑框（浅色卡片里，带清空/取消/完成）
   *  extra：附加属性（如确认页的 data-i="0"），会加到三个按钮上 */
  function solEditBox(id, taId, text, clearAct, saveAct, cancelAct, extra) {
    extra = extra || '';
    const own = (id ? ' data-id="' + id + '"' : '') + extra;
    return '<div class="solution-box sol-edit">' +
      '<textarea class="textarea" id="' + taId + '" style="min-height:84px">' + esc(text || '') + '</textarea>' +
      '<div class="row mt8" style="gap:8px">' +
        '<button class="btn ghost grow" data-act="' + clearAct + '"' + own + '>清空思路</button>' +
        '<button class="btn ghost grow" data-act="' + cancelAct + '"' + extra + '>取消</button>' +
        '<button class="btn primary grow" data-act="' + saveAct + '"' + own + '>完成</button>' +
      '</div></div>';
  }

  function questionCard(q, opts) {
    opts = opts || {};
    const open = !!S.open[q.id];
    const url = S.imgUrls[q.id];
    const batch = !!opts.batch;
    const selSet = opts.selSet || S.batch.set;
    const selAct = opts.selAct || 'batch:sel';
    const sel = batch && !!selSet[q.id];
    const clean = !!opts.clean;          // 讲评观课模式：不显示标签、不显示编辑类按钮
    // 标签 = 考点（主考点，多考点显示 +N） + 单元名 + 课时名
    const pts = qPointsOf(q);
    const mainUnit = qUnitsOf(q)[0] || '';
    // 课时按「这道题实际所属的单元」取：题目单元没有时用考点自带的单元（考点名后缀「·第N单元」）
    const lessonUnit = lessonUnitOf(q) || mainUnit;
    const lessonListCard = qLessonListOf(q, lessonUnit);
    const mainLesson = lessonListCard[0] || qLessonOf(q, lessonUnit) || (q.lesson || '');
    // 卡片标签随时点都能直接编辑（批量模式除外——点卡片是勾选题目）
    return '<article class="card" data-id="' + q.id + '"' + (batch ? ' data-act="' + selAct + '"' : '') + '>' +
      (clean && !batch ? '' :
      '<div class="row between wrap" style="gap:6px;margin-bottom:8px">' +
        '<div class="row wrap" style="gap:6px">' +
          (batch ? '<span class="bcheck' + (sel ? ' on' : '') + '"></span>' : '') +
          (opts.showNo && q.no ? '<span class="chip gray">第' + esc(q.no) + '题</span>' : '') +
          (opts.hidePoint ? '' : '<span' + (batch ? ' class="chip brand"' : ' class="chip tap" data-act="q:point" data-id="' + q.id + '" title="点击修改考点"') + '>' + esc(pts[0].name || '未分类') + (pts.length > 1 ? ' +' + (pts.length - 1) : '') + '</span>') +
          /* v1.30.0：待确认的题挂个黄标签，点一下就确认（不用再进改考点弹层） */
          (q.needsConfirm
            ? (batch
              ? '<span class="chip" style="background:#fff6e5;color:#a15c00">待确认</span>'
              : '<span class="chip tap" data-act="q:ok" data-id="' + q.id + '" title="点一下确认考点" style="background:#fff6e5;color:#a15c00">待确认 · 点一下确认</span>')
            : '') +
          (mainUnit && mainUnit !== '未归类' ? '<span class="chip gray">📖 ' + esc(mainUnit) + '</span>' : '') +
          (batch
            ? (mainLesson ? '<span class="chip gray">⏱ ' + esc(mainLesson) + '</span>' : '')
            : '<span class="chip gray tap" data-act="q:lessonSel" data-id="' + q.id + '" title="点击选课时">⏱ ' +
              (mainLesson ? esc(mainLesson) + (lessonListCard.length > 1 ? ' +' + (lessonListCard.length - 1) : '') : '<span style="color:var(--warn)">课时待确认</span>') + '</span>') +
          '<span' + (batch ? ' class="chip gray"' : ' class="chip gray tap" data-act="q:typeSel" data-id="' + q.id + '" title="点击修改题型"') + '>' + esc(q.type) + '</span>' +
          '<span' + (batch ? ' class="chip gray"' : ' class="chip gray tap" data-act="q:diffSel" data-id="' + q.id + '" title="点击修改难度"') + '>难度 ' + q.difficulty + '</span>' +
        '</div>' +
      '</div>') +
      '<p class="qtext" style="padding:0">' + esc(q.text) + '</p>' +
      optionsHtml(q) +
      /* 配图区：多张自动分列（最多三排），点图放大；有配图的题默认打开（可收起），观课模式纯展示 */
      (!(q.images && q.images.length)
        ? ''
        : (clean
          ? imgGridHtml(q.images, {})
          : (S.openImg[q.id] !== false
            ? imgGridHtml(q.images, { del: 'q:imgDel', id: q.id, noZoom: batch }) +
              '<div class="row between" style="margin-top:4px"><p class="muted" style="font-size:12px">↑ 题目图形（点 ✕ 移除，点「配图」可增删）</p>' +
              '<button class="small muted" data-act="q:imgToggle" data-id="' + q.id + '">收起配图</button></div>'
            : '<div class="row between mt8"><span class="chip gray">📐 ' + q.images.length + ' 张配图</span>' +
              '<button class="small muted" data-act="q:imgToggle" data-id="' + q.id + '">展开配图</button></div>'))) +
      /* 解题思路：默认折叠，只露深蓝标签 */
      bankSolHtml(q) +
      (open
        ? (q.answer
            ? '<div class="solution-box" style="margin:10px 12px;background:var(--ok-soft);border-color:#c9efdb">' +
                '<div class="answer-line" style="margin-top:0"><b>答案：</b>' + esc(isJudgeType(q.type) ? judgeNorm(q.answer) : q.answer) + '</div>' +
                (q.wrongReason ? '<div class="muted" style="font-size:12.5px;margin-top:4px"><b>错误原因：</b>' + esc(q.wrongReason) + '</div>' : '') + '</div>'
            : '') +
          (q.assetId
            ? '<div class="mt8" style="margin:0 12px;border-radius:10px;overflow:hidden;border:1px solid var(--line)">' +
                (url ? '<img src="' + url + '" style="width:100%;display:block">'
                     : '<div class="empty small" style="padding:18px">原图加载中…</div>') + '</div>'
            : '<p class="muted mt8" style="margin:0 12px">（没有保存原图）</p>') +
        sameBox(q)
        : '') +
      (batch ? '' :
      '<div class="qops" style="padding:10px 0 0">' +
        '<button data-act="q:toggle" data-id="' + q.id + '">' + (open ? '收起' : (clean ? '看答案 / 思路' : '展开思路/原图')) + '</button>' +
        (clean ? '' : '<button data-act="q:edit" data-id="' + q.id + '">编辑</button>') +
        (clean ? '' : '<button data-act="q:imgs" data-id="' + q.id + '">配图</button>') +
        (clean ? '' : '<button data-act="q:basket" data-id="' + q.id + '">' + (Paper.has(q.id) ? '✓ 已入卷' : '加入组卷') + '</button>') +
        (clean ? '' : '<button data-act="q:point" data-id="' + q.id + '">改考点</button>') +
        (clean ? '' : '<button data-act="q:jp" data-id="' + q.id + '">' + (jpHas(q.id) ? '✓ 在讲评单' : '讲评') + '</button>') +
        (opts.extraOps || '') +
        (clean ? '' : '<button class="del" data-act="q:del" data-id="' + q.id + '">删除</button>') +
      '</div>') +
    '</article>';
  }

  /** 批量分配 / 修改课时：两种模式
   *  「按题目」：列出每道题的题干（看得出是哪题），勾选一批后点课时一次改；
   *  「按考点整批」：还没课时的点课时归入，已分好的点课时可改。 */
  function lessonAssignSheet(unit) {
    S._lassUnit = unit;
    const unitQs = (S.cache.bankQ || []).filter(function (q) {
      return qUnitsOf(q).indexOf(unit) >= 0;
    });
    const lessons = lessonChoices(unit);
    const lessonOfIn = function (q) { return qLessonListOf(q, unit); };
    const pendingQs = unitQs.filter(function (q) { return unassignedOf(q, unit); });
    const mode = S._lassMode || 'q';
    const modeChips = '<div class="chips" style="margin-bottom:10px">' +
      '<button class="tag' + (mode === 'q' ? ' active' : '') + '" data-act="bank:lassMode" data-v="q" data-unit="' + esc(unit) + '">按题目选</button>' +
      '<button class="tag' + (mode === 'point' ? ' active' : '') + '" data-act="bank:lassMode" data-v="point" data-unit="' + esc(unit) + '">按考点整批</button>' +
      '</div>';
    /* 已有课时=深蓝（active），没选的=灰（off），一眼能分出来 */
    const chipHtml = function (act, v, on, extra) {
      return '<button class="tag ' + (on ? 'active' : 'off') + '" data-act="' + act + '" data-v="' + esc(v) + '"' + (extra || '') + '>' +
        (on ? '✓ ' : '') + esc(v) + '</button>';
    };
    const pickLabel = function (pick) {
      if (!pick.length) return '清空课时';
      return pick.slice(0, 3).join('、') + (pick.length > 3 ? ' 等 ' + pick.length + ' 个' : '');
    };

    /* ---------- 按题目：勾题 → 多选课时 → 点保存 ---------- */
    if (mode === 'q') {
      /* v1.34.0：一进来就自动勾上第一道「还没分课时」的题（老师点「分配课时」就是来补它的），
         未分课时的题也排在列表最前面，不用自己翻 */
      const selCount = Object.keys(S._lassSel || {}).filter(function (id) { return S._lassSel[id]; }).length;
      if (!selCount) {
        const first = pendingQs[0] || unitQs[0];
        if (first) S._lassSel = (function () { const o = {}; o[first.id] = 1; return o; })();
      }
      const sel = S._lassSel || {};
      const selIds = Object.keys(sel).filter(function (id) { return sel[id]; });
      /* 课时多选：勾的题变了才按这些题现有的课时重新初始化（点标签时不重置，免得刚选的被冲掉） */
      const key = selIds.slice().sort().join(',');
      if (S._lassPickKey !== key) {
        S._lassPickKey = key;
        const init = [];
        selIds.forEach(function (id) {
          const q = unitQs.find(function (x) { return x.id === id; });
          if (!q) return;
          lessonOfIn(q).forEach(function (L) { if (L && L !== '无' && init.indexOf(L) < 0) init.push(L); });
        });
        S._lassPick = init;
      }
      const pick = S._lassPick || [];
      const ordered = pendingQs.concat(unitQs.filter(function (q) { return !unassignedOf(q, unit); }));
      const firstPendingId = pendingQs.length ? pendingQs[0].id : '';
      const rows = ordered.map(function (q) {
        const cur = lessonOfIn(q);
        const text = String(q.text || '').replace(/\s+/g, ' ').trim();
        return '<div class="lass-row' + (sel[q.id] ? ' on' : '') + '"' + (q.id === firstPendingId ? ' data-lass-first="1"' : '') +
          ' data-act="bank:lassSel" data-id="' + q.id + '">' +
          '<span class="bcheck' + (sel[q.id] ? ' on' : '') + '"></span>' +
          '<div class="lass-main">' +
            '<div class="lass-text">' + esc(text.slice(0, 90)) + (text.length > 90 ? '…' : '') + '</div>' +
            '<div class="lass-foot">' +
              '<div class="lass-meta">' + esc(qPointsOf(q).map(function (p) { return p.name; }).join('、') || '未分类') +
                ' · ' + (cur.length ? '课时 ' + esc(cur.join('、')) : '<span style="color:var(--warn)">未分课时</span>') + '</div>' +
              '<button class="lass-zoom" data-act="bank:lassZoom" data-id="' + q.id + '">🔍 放大看题</button>' +
            '</div>' +
          '</div></div>';
      }).join('');
      const lessonBtns = lessons.map(function (L) { return chipHtml('bank:lassPick', L, pick.indexOf(L) >= 0); }).join('') +
        chipHtml('bank:lassPick', '无', pick.indexOf('无') >= 0);
      const bottom = lessons.length
        ? '<div class="lass-bar">' +
            '<div class="row between" style="margin-bottom:8px">' +
              '<span class="small" style="font-weight:600">已勾 ' + selIds.length + ' 题</span>' +
              '<span class="row" style="gap:8px">' +
                '<button class="small" style="color:var(--brand);font-weight:600" data-act="bank:lassAll" data-unit="' + esc(unit) + '" data-v="1">全选</button>' +
                '<button class="small" style="color:var(--ink-3)" data-act="bank:lassAll" data-unit="' + esc(unit) + '" data-v="">清空</button>' +
              '</span>' +
            '</div>' +
            '<p class="muted small" style="margin:0 0 8px">课时<b>可以多选</b>：已有课时是深蓝（再点一下取消），灰色是没选的。选完点下面「保存」。</p>' +
            '<div class="chips wrapv" style="margin:0">' + lessonBtns + '</div>' +
            '<button class="btn primary block mt8" data-act="bank:lassSave"' + (selIds.length ? '' : ' disabled') + '>' +
              '✓ 保存：' + (selIds.length ? selIds.length + ' 题' : '先勾题') + ' → ' + esc(pickLabel(pick)) + '</button>' +
          '</div>'
        : '<div class="empty" style="padding:14px 0">这个单元还没配课时——去「我的 → 设置 → 每单元的课时」里配好，这里就能按课时改了<br>' +
          '<button class="btn soft sm" style="margin-top:10px" data-act="bank:lessonEdit" data-unit="' + esc(unit) + '">＋ 现在给这个单元加课时</button></div>';
      const body =
        '<p class="muted" style="margin-bottom:8px">「' + esc(unitLabelOf(unit)) + '」共 ' + unitQs.length + ' 题，' + pendingQs.length + ' 题还没分课时。' +
          (pendingQs.length ? '已经帮你勾上第一道没分课时的题（列表最上面那道），选课时后点保存就到下一道。' : '勾选要改的题（可多选），再选课时。') + '</p>' +
        modeChips +
        (unitQs.length ? rows : '<div class="empty">这个单元还没有题目</div>') +
        bottom;
      UI.sheet({ title: '分配课时 · ' + unitLabelOf(unit), body: body });
      return;
    }

    /* ---------- 按考点整批：每个考点一行，可放大看题、课时多选、单独保存 ---------- */
    const byPoint = {};
    unitQs.forEach(function (q) {
      qPointsOf(q).forEach(function (p) {
        const k = p.id || 'n:' + p.name;
        const e = byPoint[k] || (byPoint[k] = { key: k, name: p.name, qs: [] });
        e.qs.push(q);
      });
    });
    S._lassPt = S._lassPt || {};
    S._lassOpen = S._lassOpen || {};
    const pKeys = Object.keys(byPoint).sort(function (a, b) {
      const na = byPoint[a].qs.filter(function (q) { return unassignedOf(q, unit); }).length;
      const nb = byPoint[b].qs.filter(function (q) { return unassignedOf(q, unit); }).length;
      if (na !== nb) return nb - na;                     // 还有未分课时的考点排前面
      return byPoint[a].name.localeCompare(byPoint[b].name, 'zh');
    });
    const rows = pKeys.map(function (k) {
      const g = byPoint[k];
      const pend = g.qs.filter(function (q) { return unassignedOf(q, unit); });
      if (!S._lassPt[k]) {
        const init = [];
        g.qs.forEach(function (q) {
          qLessonListOf(q, unit).forEach(function (L) { if (L && L !== '无' && init.indexOf(L) < 0) init.push(L); });
        });
        S._lassPt[k] = init;
      }
      const pick = S._lassPt[k] || [];
      const curTxt = [];
      g.qs.forEach(function (q) {
        qLessonListOf(q, unit).forEach(function (L) { if (curTxt.indexOf(L) < 0) curTxt.push(L); });
      });
      const open = !!S._lassOpen[k];
      const chips = lessons.map(function (L) {
        return chipHtml('bank:lassPtPick', L, pick.indexOf(L) >= 0, ' data-k="' + esc(k) + '"');
      }).join('') + chipHtml('bank:lassPtPick', '无', pick.indexOf('无') >= 0, ' data-k="' + esc(k) + '"');
      const qLines = open ? g.qs.map(function (q) {
        const text = String(q.text || '').replace(/\s+/g, ' ').trim();
        const cur = qLessonListOf(q, unit);
        return '<div class="lass-row" style="padding:6px 8px">' +
          '<div class="lass-main">' +
            '<div class="lass-text">' + esc(text.slice(0, 80)) + (text.length > 80 ? '…' : '') + '</div>' +
            '<div class="lass-foot">' +
              '<div class="lass-meta">' + (cur.length ? '课时 ' + esc(cur.join('、')) : '<span style="color:var(--warn)">未分课时</span>') + '</div>' +
              '<button class="lass-zoom" data-act="bank:lassZoom" data-id="' + q.id + '">🔍 放大看题</button>' +
            '</div>' +
          '</div></div>';
      }).join('') : '';
      return '<div class="list-item" style="flex-wrap:wrap;align-items:flex-start">' +
        '<div class="li-main"><div class="li-t">' + esc(g.name) + '</div>' +
          '<span class="muted" style="font-size:12px">' + g.qs.length + ' 题' +
            (pend.length ? ' · <span style="color:var(--warn)">' + pend.length + ' 题未分课时</span>' : '') +
            ' · 当前：' + esc(curTxt.join('、') || '未标') + '，选课时后点保存：</span>' +
          '<div class="chips wrapv" style="margin-top:6px">' + chips + '</div>' +
          '<div class="row" style="gap:8px;margin-top:8px;align-items:center;flex-wrap:wrap">' +
            '<button class="small" style="color:var(--brand);font-weight:600" data-act="bank:lassPtOpen" data-k="' + esc(k) + '">' +
              (open ? '▲ 收起题目' : '🔍 看这 ' + g.qs.length + ' 题（可放大）') + '</button>' +
            '<button class="btn soft sm" data-act="bank:lassPtSave" data-k="' + esc(k) + '">✓ 保存这 ' + g.qs.length + ' 题 → ' + esc(pickLabel(pick)) + '</button>' +
          '</div>' +
          qLines +
        '</div></div>';
    }).join('');
    const body = '<p class="muted" style="margin-bottom:8px">按考点整批改「' + esc(unitLabelOf(unit)) + '」的课时：课时<b>可以多选</b>（深蓝=已选，灰=没选），一个考点的题一次改完；点「看这 N 题」能逐题放大核对。</p>' +
      modeChips +
      (rows || '<div class="empty">这个单元还没有题目</div>');
    UI.sheet({ title: '分配课时 · ' + unitLabelOf(unit), body: body });
  }

  /** v1.34.0：一题在某单元下可以同时挂多个课时（写 lessons[第一个] + lessonsByUnit[单元]=全部） */
  async function setLessonArrayForQuestions(ids, unit, arr) {
    const clean = [];
    (arr || []).forEach(function (x) {
      const v = String(x || '').trim();
      if (v && clean.indexOf(v) < 0) clean.push(v);
    });
    for (const id of (ids || [])) {
      const q = await DB.get('questions', id);
      if (!q) continue;
      const us = qUnitsOf(q);
      const i = us.indexOf(unit);
      if (i < 0) continue;
      const ls = qLessonsOf(q);
      ls[i] = clean[0] || '';
      const lbu = Object.assign({}, q.lessonsByUnit || {});
      if (clean.length) lbu[unit] = clean.slice(); else delete lbu[unit];
      await Store.Questions.update(id, {
        lessons: ls, lessonsByUnit: lbu,
        lesson: ls.filter(function (x) { return x && x !== '无'; })[0] || ls[0] || ''
      });
    }
  }

  /** 把一批题在某个单元下的课时统一改成 v（v='无' 表示明确不按课时分） */
  async function setLessonForQuestions(ids, unit, v) {
    for (const id of (ids || [])) {
      const q = await DB.get('questions', id);
      if (!q) continue;
      const us = qUnitsOf(q);
      const i = us.indexOf(unit);
      if (i < 0) continue;
      const ls = qLessonsOf(q);
      ls[i] = v;
      await Store.Questions.update(id, { lessons: ls, lesson: ls.filter(function (x) { return x && x !== '无'; })[0] || ls[0] || '' });
    }
  }

  /* =========================================================
   * 课时选择弹层（题库题卡 / 录入草稿通用）
   * 选项来源 = 这道题所属单元的课时（教材目录 + 题库里用过的）
   * 没有单元时按关键字新建；有关键字也能直接新建到该单元下
   * ======================================================= */
  function lessonChipsHtml() {
    const st = S._lp;
    if (!st) return '';
    const unit = st.unit || '';
    const kwRaw = String(st.kw || '').trim();
    const kw = kwRaw.toLowerCase();
    const sbj = st.subject || S.defaults.subject;
    const gd = st.grade || S.defaults.grade;
    const catAll = unit ? Catalog.lessonsOf(sbj, gd, S.defaults.term, S.defaults.version, unit) : [];
    const all = lessonChoices(unit, sbj, gd);
    const usedOnly = all.filter(function (L) { return catAll.indexOf(L) < 0; });
    const hit = function (L) { return !kw || String(L).toLowerCase().indexOf(kw) >= 0; };
    /* v1.34.0：课时改成多选——已有课时深蓝（再点取消），没选的灰色，选完点保存 */
    const pickList = Array.isArray(st.multi) ? st.multi : (st.cur ? [String(st.cur)] : []);
    const chip = function (v) {
      const on = pickList.indexOf(v) >= 0;
      return '<button class="tag ' + (on ? 'active' : 'off') +
        '" data-act="lesson:pick" data-v="' + esc(v) + '">' + (on ? '✓ ' : '') + esc(v) + '</button>';
    };
    let html = '';
    const catHit = catAll.filter(hit);
    const usedHit = usedOnly.filter(hit);
    if (catHit.length) html += '<div class="sec-title">本单元课时</div><div class="chips wrapv">' + catHit.map(chip).join('') + '</div>';
    if (usedHit.length) html += '<div class="sec-title">题库里用过的</div><div class="chips wrapv">' + usedHit.map(chip).join('') + '</div>';
    if (!catHit.length && !usedHit.length) {
      html += '<p class="muted" style="margin:2px 0 8px">' +
        (kwRaw ? '没有匹配「' + esc(kwRaw) + '」的课时。' : (unit ? '这个单元还没配课时。' : '这道题还没归单元，也就没有现成课时。')) +
        '直接在下面的框里输入课时名，点「新建」就能用。</p>';
    }
    if (kwRaw) {
      const exists = all.some(function (L) { return String(L).toLowerCase() === kw; });
      if (!exists) {
        html += '<button class="btn soft block mt12" data-act="lesson:new" data-v="' + esc(kwRaw) + '">＋ 新建课时「' + esc(kwRaw) + '」' +
          (unit ? '（记到「' + esc(unit) + '」下）' : '（先当课时名用）') + '</button>';
      }
    }
    html += '<div class="chips" style="margin-top:14px"><button class="tag ' + (pickList.length ? 'off' : 'active') +
      '" data-act="lesson:pick" data-v="">' + (pickList.length ? '清空重选' : '暂不标课时') + '</button></div>';
    return html;
  }

  function lessonPickBody() {
    const st = S._lp;
    if (!st) return '';
    const unit = st.unit || '';
    const preview = String(st.text || '').replace(/\s+/g, ' ').trim();
    return '<p class="qtext" style="padding:0 0 8px;font-size:13.5px;color:var(--ink-2)">' +
        esc(preview.slice(0, 70)) + (preview.length > 70 ? '…' : '') + '</p>' +
      '<p class="muted" style="margin-bottom:8px">' +
        (unit
          ? '单元：<b>' + esc(unitLabelOf(unit, st.subject, st.grade)) + '</b>' + (st.unitFrom ? '（按考点「' + esc(st.unitFrom) + '」所属单元）' : '')
          : '这道题还没归单元，所以没有现成课时——可以直接输入课时名；想以后自动列课时，先在题目考点里选好单元。') +
        (st.cur ? '　当前：<b>' + esc(st.cur) + '</b>' : '') + '</p>' +
      '<div class="field"><label>找课时 / 新建（输入关键字过滤）</label>' +
        '<input class="input" id="lpKw" placeholder="如：三角形、第2课时" value="' + esc(st.kw || '') + '" autocomplete="off"></div>' +
      '<div id="lpChips">' + lessonChipsHtml() + '</div>' +
      '<div id="lpSelInfo">' + lessonSelInfoHtml() + '</div>' +
      '<div class="row mt12" style="gap:8px">' +
        '<button class="btn ghost grow" data-act="sheet:close">取消</button>' +
        '<button class="btn primary grow" data-act="lesson:save">✓ 保存课时</button>' +
      '</div>';
  }
  /** 已选课时提示（课时标签多选，保存才生效） */
  function lessonSelInfoHtml() {
    const st = S._lp;
    const pick = (st && Array.isArray(st.multi)) ? st.multi : [];
    return '<p class="muted" style="margin:10px 2px 0;font-size:12.5px">' +
      (pick.length
        ? '已选 <b>' + pick.length + '</b> 个：' + esc(pick.join('、')) + '　（点标签可加/减，选完点「保存课时」）'
        : '还没选课时。可以一次选多个；不选就点「保存课时」＝清空') + '</p>';
  }

  /** 把一组题设成「复习自这些单元」（按目录顺序存，去重） */
  function applyReviewUnits(drafts, units) {
    const s = S.session;
    if (!s) return [];
    const cat = Catalog.get(s.subject, s.grade, S.defaults.term, S.defaults.version);
    const ordered = cat.filter(function (u) { return (units || []).indexOf(u) >= 0; });
    (drafts || []).forEach(function (d) {
      if (!d) return;
      d.reviewUnits = ordered.slice();
      d.reviewManual = true;
      d.reviewAuto = false;
      // 课时也跟着单元走：被去掉的单元不再留课时
      if (d.lessonsByUnit) {
        const keep = {};
        Object.keys(d.lessonsByUnit).forEach(function (u) {
          if (ordered.indexOf(u) >= 0) keep[u] = d.lessonsByUnit[u];
        });
        d.lessonsByUnit = keep;
      }
      // 原来选的课时若不在新单元的课时表里，清掉，免得归到错课时上
      const first = ordered[0] || '';
      if (d.lesson && first) {
        const ch = lessonChoices(first, s.subject, s.grade);
        if (ch.length && ch.indexOf(d.lesson) < 0) d.lesson = '';
      }
    });
    return ordered;
  }

  /** 复习单元选择弹层：每道题单独选、可多选；i < 0 = 批量（先勾单元，再决定应用给哪些题） */
  function reviewPickSheet(i) {
    const s = S.session;
    if (!s) return;
    const batch = i < 0 || !S.drafts[i];
    const cat = Catalog.get(s.subject, s.grade, S.defaults.term, S.defaults.version);
    const sel = {};
    if (!batch) draftReviewUnits(S.drafts[i]).forEach(function (u) { if (cat.indexOf(u) >= 0) sel[u] = 1; });
    S._rv = { i: i, sel: sel };

    function bodyHtml() {
      const st = S._rv;
      const picked = Object.keys(st.sel);
      const n = picked.length;
      const noPick = S.drafts.filter(function (d) { return !draftReviewUnits(d).length; }).length;
      const head = batch
        ? '<p class="muted" style="margin-bottom:8px">先勾选单元（<b>可多选</b>），再决定应用给哪些题。复习题会同时归到「' + esc(s.unit) + '」和这里勾的单元。</p>'
        : '<p class="muted" style="margin-bottom:8px">这道题是哪些单元的复习？<b>可以多选</b>（入库后同时归到这几个单元）。不选也行——考点带「·第N单元」后缀会自动归过去。</p>';
      const chips = '<div class="chips wrapv">' + cat.map(function (u) {
        const on = !!st.sel[u];
        return '<button class="tag' + (on ? ' active' : '') + '" data-act="rv:toggle" data-v="' + esc(u) + '">' + (on ? '✓ ' : '') + esc(u) + '</button>';
      }).join('') + '</div>';
      const count = '<p class="muted mt8" style="font-size:12.5px">已选 ' + n + ' 个' + (n ? '：' + esc(picked.join('、')) : '（不选＝按考点后缀自动归）') + '</p>';
      const btns = batch
        ? '<div class="row mt12" style="gap:8px">' +
            '<button class="btn ghost grow" data-act="rv:clear">清空</button>' +
            '<button class="btn primary grow" data-act="rv:okBatch"' + (n ? '' : ' disabled') + '>应用到没选的（' + noPick + ' 题）</button></div>' +
          '<button class="btn ghost block mt8" data-act="rv:okAll"' + (n ? '' : ' disabled') + '>应用到全部（' + S.drafts.length + ' 题）</button>'
        : '<div class="row mt12" style="gap:8px">' +
            '<button class="btn ghost grow" data-act="rv:clear">清空</button>' +
            '<button class="btn primary grow" data-act="rv:ok">确定</button></div>' +
          '<button class="btn ghost block mt8" data-act="rv:okBatch">应用到本批还没选的题（' + noPick + '）</button>';
      return head + chips + count + btns;
    }

    function draw() {
      const d = S.drafts[i] || {};
      UI.sheet({
        title: batch ? '批量指定复习单元' : ('第 ' + (d.no || (i + 1)) + ' 题 · 复习单元'),
        body: bodyHtml()
      });
    }
    S._rv.draw = draw;
    draw();
  }

  /* ---- 复习课时（v1.23.0）：一题可以同时进多个课时的题库 ---- */
  /** 这道题有没有设过课时 */
  function draftHasLesson(d) {
    if (!d) return false;
    const map = d.lessonsByUnit || {};
    for (const k in map) if (Array.isArray(map[k]) && map[k].length) return true;
    return !!d.lesson;
  }
  /** 这道题该按哪些单元设课时：复习单元优先，没选就按考点推 */
  function draftLessonUnits(d, s) {
    let us = draftReviewUnits(d);
    if (!us.length) { const u0 = draftPointUnit(d, s); if (u0) us = [u0]; }
    return us;
  }
  /** 把选中的课时写到草稿：sel = { 单元: { 课时: 1 } } */
  function applyReviewLessons(drafts, sel) {
    let n = 0;
    (drafts || []).forEach(function (d) {
      if (!d) return;
      const us = draftLessonUnits(d, S.session);
      const map = Object.assign({}, d.lessonsByUnit || {});
      let touched = false;
      us.forEach(function (u) {
        if (!sel[u]) return;
        const arr = Object.keys(sel[u] || {}).filter(function (L) { return sel[u][L]; });
        if (arr.length) { map[u] = arr; touched = true; }
        else if (map[u]) { delete map[u]; touched = true; }
      });
      if (!touched) return;
      d.lessonsByUnit = map;
      const keys = Object.keys(map).filter(function (k) { return map[k] && map[k].length; });
      d.lesson = keys.length ? map[keys[0]][0] : '';
      n++;
    });
    return n;
  }

  /** 复习课时弹层：每道题（或整批）按它自己的复习单元列出课时，可多选 */
  function reviewLessonSheet(i) {
    const s = S.session;
    if (!s) return;
    const batch = i < 0 || !S.drafts[i];
    const src = batch ? S.drafts.slice() : [S.drafts[i]];
    const units = [];
    src.forEach(function (d) {
      draftLessonUnits(d, s).forEach(function (u) { if (u && units.indexOf(u) < 0) units.push(u); });
    });
    if (!units.length) { UI.toast('这些题还没归单元——先点 🔁 选复习单元（或先把考点选到单元上）'); return; }
    const cat = Catalog.get(s.subject, s.grade, S.defaults.term, S.defaults.version);
    units.sort(function (a, b) { return cat.indexOf(a) - cat.indexOf(b); });
    const sel = {};
    units.forEach(function (u) { sel[u] = {}; });
    src.forEach(function (d) {
      draftLessonUnits(d, s).forEach(function (u) {
        if (!sel[u]) return;
        draftLessonsOf(d, u).forEach(function (L) { sel[u][L] = (sel[u][L] || 0) + 1; });
      });
    });
    S._rl = { i: i, batch: batch, units: units, sel: sel };

    function bodyHtml() {
      const st = S._rl;
      let html = '<p class="muted" style="margin-bottom:8px">' +
        (st.batch
          ? '勾选课时（<b>可多选</b>）：勾了几个，题就同时进这几个课时的题库。'
          : '这道题要在哪些课时下出现？<b>可多选</b>，勾几个就进几个课时的题库。') + '</p>';
      st.units.forEach(function (u) {
        const ls = lessonChoices(u, s.subject, s.grade);
        html += '<div class="field" style="margin-bottom:10px"><label>' + esc(unitLabelOf(u, s.subject, s.grade)) + '</label>' +
          (ls.length
            ? '<div class="chips wrapv">' + ls.map(function (L) {
                const on = !!(st.sel[u] && st.sel[u][L]);
                return '<button class="tag' + (on ? ' active' : '') + '" data-act="rl:toggle" data-u="' + esc(u) + '" data-v="' + esc(L) + '">' +
                  (on ? '✓ ' : '') + esc(L) + '</button>';
              }).join('') + '</div>'
            : '<p class="muted" style="font-size:12px;margin:0">这个单元还没配课时，去「我的 → 设置 → 每单元的课时」配好再来。</p>') +
          '</div>';
      });
      const pickedN = st.units.reduce(function (n, u) { return n + Object.keys(st.sel[u] || {}).length; }, 0);
      const todo = S.drafts.filter(function (d) { return !draftHasLesson(d); }).length;
      html += '<p class="muted mt8" style="font-size:12.5px">已勾 ' + pickedN + ' 个课时' +
        (pickedN ? '：' + esc(st.units.map(function (u) { return Object.keys(st.sel[u] || {}).join('、'); }).filter(Boolean).join('、')) : '') + '</p>' +
        '<div class="row mt12" style="gap:8px">' +
          '<button class="btn ghost grow" data-act="rl:clear">清空</button>' +
          '<button class="btn primary grow" data-act="rl:ok"' + (pickedN ? '' : ' disabled') + '>' +
            (st.batch ? '应用到全部（' + S.drafts.length + ' 题）' : '确定') + '</button></div>' +
        (st.batch ? '<button class="btn ghost block mt8" data-act="rl:okTodo"' + (pickedN ? '' : ' disabled') + '>只补还没设课时的（' + todo + ' 题）</button>' : '');
      return html;
    }
    function draw() {
      const d = S.drafts[i] || {};
      UI.sheet({
        title: batch ? '批量设课时（可多选）' : ('第 ' + (d.no || (i + 1)) + ' 题 · 课时'),
        body: bodyHtml()
      });
    }
    S._rl.draw = draw;
    draw();
  }

  function lessonPickSheet(opt) {
    S._lp = Object.assign({ kw: '' }, opt || {});
    // v1.34.0：多选课时——已有课时默认就选中（深蓝），点标签加减，最后点保存
    if (!Array.isArray(S._lp.multi)) {
      S._lp.multi = (Array.isArray(opt && opt.multi) && opt.multi.length)
        ? opt.multi.slice()
        : (String(S._lp.cur || '').trim() ? [String(S._lp.cur).trim()] : []);
    }
    UI.sheet({
      title: opt && opt.mode === 'draft' ? '给这道题选课时' : '改课时',
      body: lessonPickBody(),
      onMount: function (root) {
        const inp = root.querySelector('#lpKw');
        if (!inp) return;
        inp.addEventListener('input', function () {
          if (S._lp) S._lp.kw = inp.value;
          const box = document.getElementById('lpChips');
          if (box) box.innerHTML = lessonChipsHtml();
        });
        if (window.innerWidth > 520) setTimeout(function () { try { inp.focus(); } catch (e) {} }, 80);
      }
    });
  }

  /** 落地：把多选出来的课时写到题（题库）或草稿（确认页）  v1.34.0 支持一次多个课时 */
  async function applyLessonList(list0) {
    const st = S._lp;
    if (!st) return;
    const list = [];
    (list0 || []).forEach(function (x) {
      const v = String(x || '').trim();
      if (v && list.indexOf(v) < 0) list.push(v);
    });
    const val = list[0] || '';
    if (st.mode === 'draft') {
      const d = S.drafts[st.i];
      const unit = st.unit || '';
      if (d) {
        d.lesson = val;
        if (unit) {
          d.lessonsByUnit = Object.assign({}, d.lessonsByUnit || {});
          if (list.length) d.lessonsByUnit[unit] = list.slice(); else delete d.lessonsByUnit[unit];
        }
      }
      UI.close();
      UI.toast(list.length ? ('课时已存成「' + list.join('、') + '」') : '已清空课时');
      await render();
      return;
    }
    const q = await DB.get('questions', st.id);
    if (!q) { UI.close(); return; }
    const unit = st.unit || lessonUnitOf(q) || '';
    const us = qUnitsOf(q).filter(function (u) { return u && u !== '未归类'; });
    const idx = us.indexOf(unit);
    const before = await Undo.begin([q.id]);
    if (!us.length || idx < 0) {
      const patch = { lesson: val, lessons: val ? [val] : [] };
      if (list.length && unit) patch.lessonsByUnit = Object.assign({}, q.lessonsByUnit || {}, (function () { const m = {}; m[unit] = list.slice(); return m; })());
      if (val && unit) { patch.unit = unit; patch.units = us.concat([unit]); }
      await Store.Questions.update(q.id, patch);
    } else {
      await setLessonArrayForQuestions([q.id], unit, list);
    }
    await Undo.end('改课时', before);
    UI.close();
    UI.toast(list.length ? ('课时已存成「' + list.join('、') + '」（可撤销）') : '已清空课时（可撤销）');
    await render();
  }
  /** 老的单课时入口（别的调用方 / 老测试还在用）：等价于「只选这一个课时」 */
  async function applyLessonChoice(v) {
    const st = S._lp;
    if (!st) return;
    const val = String(v || '').trim();
    if (Array.isArray(st.multi)) st.multi = val ? [val] : [];
    return applyLessonList(val ? [val] : []);
  }

  /** 编辑某单元的课时列表（设置页「每单元的课时」→ ✎）：一行一个，可拖动排序 / 改名 / 删 / 加 */
  function lessonRowHtml(name, i) {
    return '<div class="row between" data-les="' + esc(name) + '" style="padding:7px 2px;border-bottom:0.5px solid var(--line);align-items:center;gap:6px">' +
      '<span class="drag-h" title="按住拖动排序">⋮⋮</span>' +
      '<span class="pt-idx muted" style="flex:none;width:15px;font-size:12px;text-align:right">' + (i + 1) + '</span>' +
      '<input class="input ls-name" value="' + esc(name) + '" style="flex:1;font-size:14px;padding:6px 8px">' +
      '<button class="small" style="color:#b3261e;font-weight:600" data-act="lesson:del">删除</button></div>';
  }

  function lessonRenumber(box) {
    if (!box) return;
    Array.prototype.slice.call(box.querySelectorAll('[data-les] .pt-idx')).forEach(function (sp, i) {
      sp.textContent = String(i + 1);
    });
    const empty = box.querySelector('.lesson-empty');
    if (empty && box.querySelector('[data-les]')) empty.remove();
    if (!box.querySelector('[data-les]') && !box.querySelector('.lesson-empty')) {
      box.insertAdjacentHTML('beforeend', '<div class="empty small lesson-empty" style="padding:12px">这个单元还没有课时，在下面添加</div>');
    }
  }

  function lessonWireDrag(root) {
    const box = root && root.querySelector('#lessonRows');
    if (!box) return;
    box.querySelectorAll('.drag-h').forEach(function (h) {
      h.addEventListener('pointerdown', function (ev) {
        if (ev.button != null && ev.button !== 0) return;
        ev.preventDefault();
        const row = h.closest('[data-les]');
        if (!row) return;
        const sb = root.querySelector('.sheet-b');
        const startScroll = sb ? sb.scrollTop : 0;
        row.classList.add('dragging');
        try { h.setPointerCapture(ev.pointerId); } catch (e) { /* 老浏览器忽略 */ }
        const move = function (e) {
          e.preventDefault();
          const rows = Array.prototype.slice.call(box.querySelectorAll('[data-les]')).filter(function (r) { return r !== row; });
          let target = null;
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i].getBoundingClientRect();
            if (e.clientY < r.top + r.height / 2) { target = rows[i]; break; }
          }
          if (target) { if (row.nextSibling !== target) box.insertBefore(row, target); }
          else if (box.lastElementChild !== row) box.appendChild(row);
        };
        const up = function () {
          document.removeEventListener('pointermove', move);
          document.removeEventListener('pointerup', up);
          document.removeEventListener('pointercancel', up);
          row.classList.remove('dragging');
          lessonRenumber(box);
          if (sb) sb.scrollTop = startScroll;
          UI.toast('顺序已调整，点「保存并自动归类」生效', 2000);
        };
        document.addEventListener('pointermove', move, { passive: false });
        document.addEventListener('pointerup', up);
        document.addEventListener('pointercancel', up);
      });
    });
  }

  /** 弹层里当前课时顺序（列表模式读输入框，批量粘贴模式读 textarea）；去空去重，保持顺序 */
  function lessonNamesFromSheet() {
    const box = document.getElementById('lessonRows');
    let arr = null;
    if (box) {
      arr = Array.prototype.slice.call(box.querySelectorAll('[data-les] .ls-name')).map(function (inp) { return inp.value; });
    } else {
      const t = document.getElementById('unitLessonText');
      arr = Catalog.fromText(t ? t.value : '');
    }
    const out = [];
    (arr || []).forEach(function (v) {
      v = String(v || '').trim();
      if (v && out.indexOf(v) < 0) out.push(v);
    });
    return out;
  }

  function lessonEditSheet(unit) {
    const cv2 = S._catVersion || S.defaults.version;
    const ls = Catalog.lessonsOf(S.defaults.subject, S.defaults.grade, S.defaults.term, cv2, unit);
    UI.sheet({
      title: '「' + unit + '」的课时',
      body: '<p class="muted" style="margin-bottom:8px">一行一个课时（如：第1课时、三角形的面积）。<b>按住 ⋮⋮ 上下拖可自定义顺序</b>（录题时的课时选项、题库的课时筛选都按这个顺序）；名字直接点进去改，右侧可删。保存后系统会按考点自动把该单元没课时的题归到对应课时；全部删空表示这个单元不按课时分。</p>' +
        '<div id="lessonRows">' +
          (ls.length ? ls.map(lessonRowHtml).join('')
                     : '<div class="empty small lesson-empty" style="padding:12px">这个单元还没有课时，在下面添加</div>') +
        '</div>' +
        '<div class="row mt12" style="gap:8px">' +
          '<input class="input" id="lessonNew" placeholder="新课时名，如：第3课时" style="flex:1">' +
          '<button class="btn primary" data-act="lesson:add" style="white-space:nowrap">＋ 添加</button>' +
        '</div>' +
        '<button class="btn ghost block mt8" data-act="lesson:bulk" data-unit="' + esc(unit) + '">批量粘贴（一行一个）</button>' +
        '<div class="row mt8" style="gap:8px">' +
          '<button class="btn ghost grow" data-act="sheet:close">取消</button>' +
          '<button class="btn primary grow" data-act="settings:lessonsSave" data-unit="' + esc(unit) + '">保存并自动归类</button></div>',
      onMount: function (root) { lessonWireDrag(root); }
    });
  }

  /** 批量粘贴课时（保留原来的文本框方式，一次贴多行） */
  function lessonBulkSheet(unit) {
    const cv2 = S._catVersion || S.defaults.version;
    const ls = Catalog.lessonsOf(S.defaults.subject, S.defaults.grade, S.defaults.term, cv2, unit);
    UI.sheet({
      title: '「' + unit + '」的课时 · 批量粘贴',
      body: '<p class="muted" style="margin-bottom:8px">每行一个课时，粘贴后保存；顺序就是这里从上到下的顺序（之后想调顺序可在列表里拖）。清空表示这个单元不按课时分。</p>' +
        '<textarea class="textarea" id="unitLessonText" style="min-height:150px" placeholder="第1课时&#10;第2课时">' + esc(Catalog.toText(ls)) + '</textarea>' +
        '<div class="row mt12" style="gap:8px">' +
          '<button class="btn ghost grow" data-act="lesson:back" data-unit="' + esc(unit) + '">返回列表</button>' +
          '<button class="btn primary grow" data-act="settings:lessonsSave" data-unit="' + esc(unit) + '">保存并自动归类</button></div>'
    });
  }

  /** 同类题（同考点历史题目，标明日期与来源练习） */
  function sameBox(q) {
    const list = (S.cache.same && S.cache.same[q.id]) || [];
    if (!list.length) return '<p class="muted mt8">暂无同考点历史题目</p>';
    return '<div class="same-box mt8">' +
      '<b>同类题 · ' + list.length + ' 道</b>' +
      list.map(function (x) {
        return '<div class="same-item" data-act="q:same" data-id="' + x.id + '">' +
          '<span class="same-date">' + batchDateStr(x) + (x.batch ? ' · ' + esc(x.batch) : '') + '</span>' +
          '<p>' + esc(Util.cut(x.text, 40)) + '</p></div>';
      }).join('') +
      '</div>';
  }

  /* =========================================================
   * 讲评：把课上要讲的题收进讲评单（localStorage 持久化），
   * 讲评时可一键调出题库里同考点 / 同题型的题，并排对比分析。
   * ======================================================= */
  const PAGES = {};
  const JP_KEY = 'tiku.jp.ids';

  function jpLoad() {
    try { return JSON.parse(localStorage.getItem(JP_KEY) || '[]') || []; } catch (e) { return []; }
  }
  function jpSave(ids) {
    try { localStorage.setItem(JP_KEY, JSON.stringify(ids.slice(0, 100))); } catch (e) {}
    // v1.30.0：讲评单也两端同步（手机加题 / 电脑生成讲评包）
    try { Catalog.bumpStamp('jp', Date.now()); } catch (e) {}
    try { scheduleSyncPush(1200); } catch (e) {}
  }
  function jpHas(id) { return jpLoad().indexOf(id) >= 0; }

  /** 讲评 / 对比里的一块题目（含考点·单元·课时·题型标签、配图、答案与思路） */
  function jpCmpBox(q, label) {
    if (!q) return '<div class="cmp-box"><b>' + esc(label) + '</b><p class="muted">题目不存在</p></div>';
    const pts = qPointsOf(q);
    const mainUnit = qUnitsOf(q)[0] || '';
    const mainLesson = qLessonOf(q, mainUnit);
    const imgs = (q.images && q.images.length)
      ? '<div class="dimg-list mt8">' + q.images.map(function (src) {
          return '<div class="dimg-item"><img src="' + src + '" alt="题目图形"></div>';
        }).join('') + '</div>'
      : '';
    return '<div class="cmp-box">' +
      '<b>' + esc(label) + '</b>' +
      '<div class="row wrap" style="gap:6px;margin:8px 0 4px">' +
        (pts[0].name ? '<span class="chip brand">' + esc(pts[0].name || '未分类') + (pts.length > 1 ? ' +' + (pts.length - 1) : '') + '</span>' : '') +
        (mainUnit && mainUnit !== '未归类' ? '<span class="chip gray">📖 ' + esc(mainUnit) + '</span>' : '') +
        (mainLesson ? '<span class="chip gray">⏱ ' + esc(mainLesson) + '</span>' : '') +
        '<span class="chip gray">' + esc(q.type || '') + '</span>' +
        '<span class="chip gray">难度 ' + esc(q.difficulty) + '</span>' +
      '</div>' +
      '<p class="cmp-text">' + esc(q.text) + '</p>' +
      ((q.options && q.options.length) ? '<p class="cmp-text opt">' + q.options.map(esc).join('<br>') + '</p>' : '') +
      imgs +
      (q.answer ? '<div class="answer-line"><b>答案：</b>' + esc(isJudgeType(q.type) ? judgeNorm(q.answer) : q.answer) + '</div>' : '') +
      (q.wrongReason ? '<div class="muted" style="font-size:12.5px;margin-top:4px"><b>错误原因：</b>' + esc(q.wrongReason) + '</div>' : '') +
      (q.solution ? '<div class="solution-box mt8"><b>解题思路</b>' + esc(q.solution) + '</div>' : '') +
    '</div>';
  }

  /* ---- 考点名相似度（v1.14.0）：共同文字越多越「类似」 ---- */
  /** 两个考点名最长的一段共同文字（去掉「的、与、和」这类虚词再比） */
  function pointCommon(a, b) {
    const A = String(a || '').replace(/[\s的与和及了之其、，,·（）()“”"']/g, '');
    const B = String(b || '').replace(/[\s的与和及了之其、，,·（）()“”"']/g, '');
    let best = '';
    const dp = [];
    for (let x = 0; x <= A.length; x++) dp.push(new Array(B.length + 1).fill(0));
    for (let x = 1; x <= A.length; x++) {
      for (let y = 1; y <= B.length; y++) {
        if (A.charAt(x - 1) === B.charAt(y - 1)) {
          const n = dp[x - 1][y - 1] + 1;
          dp[x][y] = n;
          if (n > best.length) best = A.substr(x - n, n);
        }
      }
    }
    return best;
  }
  /** 题与题的考点相似度：取最像的一对考点名（共同文字越长越像） */
  function pointSimOf(a, b) {
    const an = qPointsOf(a).map(function (p) { return p.name; }).filter(Boolean);
    const bn = qPointsOf(b).map(function (p) { return p.name; }).filter(Boolean);
    let best = { score: 0, common: '', name: '' };
    an.forEach(function (x) {
      bn.forEach(function (y) {
        const c = pointCommon(x, y);
        if (c.length > best.score) best = { score: c.length, common: c, name: y };
      });
    });
    return best;
  }
  /** 2 个字以上相同才算「类似」，避免「数」「图」这类单字到处命中 */
  const SIM_MIN = 2;

  /** 同类对比：同考点 → 类似考点（共同文字多的靠前）→ 同题型 */
  async function jpCmpSheet(qid) {
    const q = await DB.get('questions', qid);
    if (!q) return;
    S._jpCmpId = qid;
    const all = await Store.Questions.list({ type: q.type });
    const myPts = qPointsOf(q).map(p => p.id).filter(Boolean);
    const myNames = qPointsOf(q).map(p => p.name).filter(Boolean);
    const others = all.filter(function (x) { return x.id !== q.id; });
    const exact = [], sim = [], typeOnly = [];
    others.forEach(function (x) {
      const xp = qPointsOf(x);
      const isExact = xp.some(function (p) { return (p.id && myPts.indexOf(p.id) >= 0) || myNames.indexOf(p.name) >= 0; });
      if (isExact) { exact.push(x); return; }
      const sr = pointSimOf(q, x);
      if (sr.score >= SIM_MIN) { sim.push({ q: x, score: sr.score, common: sr.common }); return; }
      typeOnly.push(x);
    });
    sim.sort(function (a, b) { return b.score - a.score || (b.q.createdAt || 0) - (a.q.createdAt || 0); });

    const rowHtml = function (x, extra) {
      const pts = qPointsOf(x);
      return '<div class="list-item" data-act="jp:cmpShow" data-id="' + x.id + '">' +
        '<div class="li-main"><div class="li-t">' + esc(Util.cut(x.text, 36)) + '</div>' +
        '<div class="li-s">' + (extra ? extra + ' · ' : '') + esc(pts[0].name || '未分类') + ' · ' + esc(x.type || '') + ' · 难度 ' + esc(x.difficulty) + '</div></div>' +
        ARROW + '</div>';
    };
    const body =
      '<p class="muted" style="margin-bottom:8px">当前考点：<b>' + esc(myNames[0] || '未分类') + '</b>，题型：<b>' + esc(q.type || '') + '</b>。点一道题，和讲评题并排对比分析。</p>' +
      (exact.length
        ? '<div class="sec-title">同考点 · ' + exact.length + ' 道</div>' + exact.slice(0, 20).map(function (x) { return rowHtml(x); }).join('')
        : '<div class="sec-title">同考点 · 0 道</div><div class="empty small" style="padding:10px 0">题库里还没有同考点的其他题</div>') +
      (sim.length
        ? '<div class="sec-title">类似考点 · ' + sim.length + ' 道（共同文字越多越靠前）</div>' +
          sim.slice(0, 20).map(function (e) { return rowHtml(e.q, '共同「' + esc(e.common) + '」'); }).join('')
        : '') +
      (typeOnly.length
        ? '<div class="sec-title">同题型 · ' + typeOnly.length + ' 道</div>' + typeOnly.slice(0, 20).map(function (x) { return rowHtml(x); }).join('')
        : '');
    UI.sheet({ title: '同类对比 · 选一道题', body: body });
  }

  /* =========================================================
   * 讲评包（v1.13.0）
   * 把讲评单里的题 + 同考点/同题型候选题，打包成一条链接（推到自己的
   * GitHub Pages）或一个自包含 HTML 文件。链接页打开一次即离线可用。
   * ======================================================= */
  const PACK_SVC_KEY = 'tiku.pack.svc';
  const PACK_KEEP_KEY = 'tiku.pack.keep';

  function packServiceUrl() {
    const v = localStorage.getItem(PACK_SVC_KEY) || (CONFIG.pack && CONFIG.pack.serviceUrl) || 'http://127.0.0.1:8787';
    return String(v).replace(/\/+$/, '');
  }
  function packKeepDays() {
    const n = Number(localStorage.getItem(PACK_KEEP_KEY));
    return n > 0 ? n : ((CONFIG.pack && CONFIG.pack.keepDays) || 7);
  }

  function packItemOf(q, role) {
    const us = qUnitsOf(q);
    const u = us[0] || '';
    return {
      role: role,
      id: q.id,
      text: q.text || '',
      options: (q.options || []).slice(),
      answer: q.answer || '',
      solution: q.solution || '',
      type: q.type || '',
      difficulty: q.difficulty || '',
      unit: (u && u !== '未归类') ? u : '',
      lesson: qLessonOf(q, u) || '',
      points: qPointsOf(q).map(function (p) { return p.name; }).filter(Boolean),
      images: (q.images || []).slice()
    };
  }

  /** 组包：讲评单的题当主体，再补每道的同考点/同题型候选（最多 3 道/题，总数封顶） */
  async function buildPack() {
    const mains = (S.cache.jpQs || []).slice();
    if (!mains.length) throw new Error('讲评单是空的，先在题库里点题目卡下面的「讲评」把题加进来');
    const seen = {};
    mains.forEach(function (q) { seen[q.id] = 1; });
    const all = await Store.Questions.list({});
    const sameMax = (CONFIG.pack && CONFIG.pack.sameMax) || 30;
    const picks = [];
    mains.forEach(function (q) {
      const pts = qPointsOf(q).map(function (p) { return p.name; }).filter(Boolean);
      const rank = function (x) {
        const xp = qPointsOf(x).map(function (p) { return p.name; });
        if (pts.length && xp.some(function (n) { return pts.indexOf(n) >= 0; })) return 0;
        const s2 = pointSimOf(q, x).score;
        if (s2 >= SIM_MIN) return 1 + (20 - Math.min(20, s2));   // 共同文字多的靠前
        return 30;
      };
      const pool = all.filter(function (x) {
        if (seen[x.id]) return false;
        return rank(x) < 30 || x.type === q.type;
      }).sort(function (a, b) {
        return rank(a) - rank(b) || (b.createdAt || 0) - (a.createdAt || 0);
      }).slice(0, 3);
      pool.forEach(function (x) {
        if (seen[x.id] || picks.length >= sameMax) return;
        seen[x.id] = 1;
        picks.push(x);
      });
    });
    const items = mains.map(function (q) { return packItemOf(q, 'main'); })
      .concat(picks.map(function (q) { return packItemOf(q, 'same'); }));
    const first = mains[0];
    let unit = qUnitsOf(first)[0] || '';
    if (unit === '未归类') unit = '';
    return {
      title: (unit ? unitLabelOf(unit) + ' · ' : '') + '讲评包',
      subject: first.subject || '',
      grade: first.grade || '',
      unit: unit,
      items: items,
      mainCount: mains.length,
      sameCount: picks.length
    };
  }

  function packBytes(p) {
    let n = 0;
    p.items.forEach(function (it) {
      n += (it.text || '').length + (it.answer || '').length + (it.solution || '').length;
      (it.images || []).forEach(function (src) { n += String(src).length; });
    });
    return n;
  }

  async function packSheet() {
    /* v1.31.0：手机上也能生成讲评包（手边没电脑的场合），但先提醒一句：电脑上配图更全、更适合打印 */
    if (isPhoneUi()) {
      const pick = await UI.choose({
        title: '建议在电脑上生成讲评包',
        text: '电脑上配图更全、排版更适合打印投屏。手边没电脑也可以直接在手机上生成，缺配图的题会只有文字和思路。',
        opts: [
          { label: '就在手机上生成', value: 'go', kind: 'primary' },
          { label: '先不了，回电脑再生成', value: 'no' }
        ]
      });
      if (pick !== 'go') return;
    }
    /* 生成前先看讲评题有没有配图：别的设备同步来的题 / 有原图却没图形的，先提醒手动同步再打包 */
    const miss = [];
    for (const id of jpLoad()) {
      const q = await DB.get('questions', id);
      if (q && !(q.images && q.images.length) && (q.fromSync || q.assetId)) miss.push(q);
    }
    if (miss.length) {
      const pick = await UI.choose({
        title: '有讲评题缺配图',
        text: '有 ' + miss.length + ' 道讲评题在本机没有配图（配图不跟着云同步走，多半是手机 / 另一台设备上加的题）。\n' +
          '建议先点「我的 → 立即同步一次」把电脑上的题目连配图一起拉下来，再生成讲评包；否则这些题在讲评包里只有文字和思路。',
        opts: [
          { label: '先去手动同步（推荐）', value: 'sync', kind: 'primary' },
          { label: '仍然生成（这些题只有文字）', value: 'go' }
        ]
      });
      if (pick === 'sync') { await ACTIONS['sync:now'](); return; }
      if (pick !== 'go') return;
    }
    let p;
    try { p = await buildPack(); } catch (e) { UI.toast(e.message, 2600); return; }
    S._pack = p;
    const imgs = p.items.reduce(function (n, it) { return n + (it.images || []).length; }, 0);
    const bytes = packBytes(p);
    const mb = bytes / 1048576;
    const keep = packKeepDays();
    const keepChips = [3, 7, 15].map(function (d) {
      return '<button class="tag' + (keep === d ? ' active' : '') + '" data-act="pack:keep" data-v="' + d + '">' + d + ' 天</button>';
    }).join('');
    const body = '' +
      '<p class="muted" style="margin-bottom:10px">讲评题 <b>' + p.mainCount + '</b> 道 · 同类题 <b>' + p.sameCount +
        '</b> 道 · 配图 <b>' + imgs + '</b> 张 · 约 <b>' + (mb >= 1 ? mb.toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB') + '</b></p>' +
      '<div class="field"><label>标题（显示在页面顶部）</label>' +
        '<input class="input" id="packTitle" value="' + esc(p.title) + '"></div>' +
      '<div class="field"><label>保留多久（到期自动从线上清掉）</label><div class="chips">' + keepChips + '</div></div>' +
      '<button class="btn primary block" data-act="pack:link">🔗 生成链接（含二维码）</button>' +
      '<p class="muted" style="margin:6px 0 14px">需要电脑上的题库服务在运行（本机 8787）。生成后教室电脑/手机打开链接，打开一次就会缓存，之后断网也能讲。</p>' +
      '<button class="btn ghost block" data-act="pack:file">💾 导出单文件 HTML（离线兜底）</button>' +
      '<p class="muted" style="margin:6px 0 0">手机或不方便开服务时用这个：一个 HTML 文件，用微信发到教室电脑，双击就能看，断网也不影响。</p>';
    UI.sheet({ title: '生成讲评包', body: body });
  }

  function qrSvg(text) {
    try {
      if (typeof qrcode !== 'function') return '';
      const q = qrcode(0, 'M');
      q.addData(text);
      q.make();
      return q.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
    } catch (e) { return ''; }
  }

  function packResultSheet(res) {
    const url = res.url || '';
    const when = res.expiresAt ? PackView.fmt(res.expiresAt) : '';
    const body = '' +
      '<p class="muted" style="margin-bottom:8px">教室电脑或手机打开这条链接：</p>' +
      '<input class="input code" id="packUrl" readonly value="' + esc(url) + '">' +
      '<div class="row" style="gap:8px;margin:10px 0 6px">' +
        '<button class="btn primary grow" data-act="pack:copy">复制链接</button>' +
        '<a class="btn ghost grow" href="' + esc(url) + '" target="_blank" rel="noopener" style="text-align:center">现在打开</a>' +
      '</div>' +
      (qrSvg(url) ? '<div class="qr-wrap">' + qrSvg(url) + '<p class="muted">手机扫这个也能进</p></div>' : '') +
      '<p class="muted" style="margin-top:10px">· 线上共 ' + res.packs + ' 个包，占用约 ' + res.sizeMB + ' MB' +
        (when ? '，本包保留到 ' + when : '') + '</p>' +
      '<p class="muted">· GitHub Pages 需要 30–90 秒生效，刚生成就打不开是正常的，等一会儿刷新。</p>' +
      '<p class="muted">· 课前在教室电脑上打开一次，页面就会缓存，课上断网也能翻。</p>';
    UI.sheet({ title: '讲评包已生成', body: body });
  }

  async function packExportFile() {
    const p = S._pack;
    if (!p) { UI.toast('先点「生成讲评包」'); return; }
    const t = document.getElementById('packTitle');
    if (t && t.value.trim()) p.title = t.value.trim();
    let src = '';
    try { src = await (await fetch('js/packview.js')).text(); } catch (e) { src = ''; }
    const html = window.PackView && PackView.standalone
      ? PackView.standalone(p, src)
      : '<!doctype html><meta charset="utf-8"><h1>' + esc(p.title) + '</h1><p>打包失败</p>';
    Util.download('讲评包-' + (p.unit || '本课') + '-' + Util.fmtDate(Date.now()) + '.html', html);
    UI.toast('已导出，用微信发到教室电脑双击打开', 3000);
  }

  /* =========================================================
   * 数据码同步（手机 ↔ 电脑，免同一 Wi-Fi）
   * 一端把题库（含考点/组卷/配图）压成一串文字码，微信发给自己，
   * 另一端粘贴导入合并。数据只存各自本机；只有讲评包上云。
   * ======================================================= */
  const DCODE_PREFIX = 'TK1.';

  function dcodeEncode(data) {
    return DCODE_PREFIX + LZString.compressToEncodedURIComponent(JSON.stringify(data));
  }

  function dcodeDecode(text) {
    let s = String(text || '').trim();
    if (!s) throw new Error('请先粘贴数据码');
    if (s[0] === '{') {   // 兼容直接粘贴 JSON 备份
      const d = JSON.parse(s);
      if (!d || !Array.isArray(d.questions)) throw new Error('不是题点的数据');
      return d;
    }
    const i = s.indexOf(DCODE_PREFIX);
    if (i < 0) throw new Error('不是有效的数据码（应以 TK1. 开头）');
    s = s.slice(i + DCODE_PREFIX.length).replace(/\s+/g, '');
    const json = LZString.decompressFromEncodedURIComponent(s);
    if (!json) throw new Error('数据码不完整：发送时可能被折断，重新复制粘贴试试');
    const d = JSON.parse(json);
    if (!d || !Array.isArray(d.questions)) throw new Error('数据码内容不正确');
    return d;
  }

  function dcodeGenDraw() {
    const st = S._dc;
    const daysChips = [{ v: 0, l: '全部' }, { v: 3, l: '最近 3 天' }, { v: 7, l: '最近 7 天' }].map(function (o) {
      return '<button class="tag' + (st.days === o.v ? ' active' : '') + '" data-act="dcode:opt" data-k="days" data-v="' + o.v + '">' + o.l + '</button>';
    }).join('');
    let result = '';
    if (st.code) {
      const kb = Math.round(st.code.length / 1024);
      result = '<div class="field" style="margin-top:12px"><label>数据码（' + st.n + ' 题 · 配图 ' + st.imgs + ' 张 · 约 ' +
        (kb >= 1024 ? (kb / 1024).toFixed(1) + ' MB' : kb + ' KB') + '）</label>' +
        '<textarea class="input" id="dcodeOut" readonly rows="7" style="word-break:break-all" onclick="this.select()">' + esc(st.code) + '</textarea></div>' +
        '<button class="btn primary block" data-act="dcode:copy">📋 复制数据码</button>' +
        (st.code.length > 300000
          ? '<p class="muted" style="margin:6px 0 0">码比较长，微信发长文本可能被折断。建议改成「只传文字」重新生成，或改用「导出全部数据（JSON）」发文件。</p>'
          : '<p class="muted" style="margin:6px 0 0">复制后用微信/QQ 发给自己（或文件传输助手），另一台设备在「粘贴数据码导入」里粘贴即可。</p>');
    }
    UI.sheet({ title: '生成数据码', body:
      '<p class="muted" style="margin-bottom:10px">把题库打包成一串文字，另一台设备粘贴导入即合并，不用连同一 Wi-Fi、不用上传云端。</p>' +
      '<div class="field"><label>范围</label><div class="chips">' + daysChips + '</div></div>' +
      '<div class="field"><label>配图</label><div class="chips">' +
        '<button class="tag' + (st.withImg ? ' active' : '') + '" data-act="dcode:opt" data-k="withImg" data-v="1">含配图（码大）</button>' +
        '<button class="tag' + (!st.withImg ? ' active' : '') + '" data-act="dcode:opt" data-k="withImg" data-v="0">只传文字（码小）</button></div></div>' +
      '<button class="btn ghost block mt8" data-act="dcode:make">生成数据码</button>' + result });
  }

  async function dcodeGenSheet() {
    S._dc = { withImg: true, days: 0, code: '', n: 0, imgs: 0 };
    dcodeGenDraw();
  }

  /* ---- 导出分版本（新增/全部）+ 草稿随包 ---- */
  function draftForExport(stripImgs) {
    const d = readDraftStore();
    if (!d || !(d.drafts || []).length) return null;
    if (!stripImgs) return d;
    const c = JSON.parse(JSON.stringify(d));
    (c.drafts || []).forEach(function (x) { x.images = []; });
    c.pool = [];
    return c;
  }

  /** 导入时合并草稿：本机没草稿直接用；都有则把导入的接在后面（按文本+答案去重） */
  function mergeImportedDraft(dr) {
    if (!dr || !Array.isArray(dr.drafts) || !dr.drafts.length) return 0;
    const local = readDraftStore();
    if (!local || !Array.isArray(local.drafts) || !local.drafts.length) {
      try { localStorage.setItem(DRAFT_KEY, JSON.stringify(dr)); } catch (e) { return 0; }
      return dr.drafts.length;
    }
    const seen = {};
    local.drafts.forEach(function (x) { seen[(x.text || '').slice(0, 60) + '|' + (x.answer || '')] = 1; });
    let n = 0, nextNo = local.drafts.length + 1;
    dr.drafts.forEach(function (x) {
      const k = (x.text || '').slice(0, 60) + '|' + (x.answer || '');
      if (seen[k]) return;
      seen[k] = 1;
      x.no = nextNo++;
      local.drafts.push(x);
      n++;
    });
    local.savedAt = Date.now();
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(local)); } catch (e) { return 0; }
    return n;
  }

  async function exportSheet() {
    const data = await Store.exportAll();
    const last = Number(localStorage.getItem('tiku.lastExportAt') || 0);
    const imgs = data.questions.reduce(function (n, q) { return n + (q.images || []).length; }, 0);
    const newQs = last ? data.questions.filter(function (q) { return (q.createdAt || 0) > last; }) : [];
    S._exp = { data: data, last: last };
    const when = last
      ? new Date(last).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '';
    const draftN = (function () { const d = readDraftStore(); return d && d.drafts ? d.drafts.length : 0; })();
    let body = '<p class="muted" style="margin-bottom:10px">本机现有 <b>' + data.questions.length + '</b> 道题 · <b>' +
      data.points.length + '</b> 个考点 · 配图 <b>' + imgs + '</b> 张' +
      (draftN ? ' · 未入库草稿 <b>' + draftN + '</b> 道' : '') +
      (last ? '<br>上次导出：' + esc(when) + '，之后新增 <b>' + newQs.length + '</b> 道题' : '<br>还没有导出过') + '</p>';
    if (last && newQs.length) {
      body += '<button class="btn primary block" data-act="data:doExport" data-mode="inc">只导出上次之后新增的（' + newQs.length + ' 题）</button>' +
        '<p class="muted" style="margin:6px 0 10px">推荐：另一端导入时相同的题不会重复进。</p>';
    }
    body += '<button class="btn ' + (last && newQs.length ? 'ghost' : 'primary') + ' block" data-act="data:doExport" data-mode="all">导出全部（' + data.questions.length + ' 题）</button>' +
      '<p class="muted" style="margin:6px 0 0">导出文件里带上草稿（另一端导入后可在首页继续编辑入库）。导出后会记录「本次导出时间」，下次默认只导新增。</p>';
    UI.sheet({ title: '导出数据', body: body });
  }

  /** v1.55.0：导入前的数量核对——题少 / 图少 / 版本旧的导入包默认只合并不覆盖，
   *  界面上把本机和导入包的题数、配图数都摊开，不能让老师「导入了少的还不知情」。 */
  async function importCheck(data, what) {
    const pv = await Store.previewImport(data);
    const l = pv.local, i = pv.incoming;
    const sizeText = '本机 ' + l.questions + ' 题 / ' + l.images + ' 张配图；导入包 ' + i.questions + ' 题 / ' + i.images + ' 张配图';
    const oldText = pv.old ? '；其中 ' + pv.old + ' 道题的导入版本更早' : '';
    if (pv.smaller || pv.old) {
      const pick = await UI.choose({
        title: '导入数据比本机少，先确认',
        text: what + '：' + sizeText + oldText + '。默认只补充本机没有的题，已有题和配图保持本机版本——确要用导入包盖掉本机更多的题/图，再选第二项。',
        opts: [
          { label: '只合并不覆盖（推荐）', value: 'safe', kind: 'primary' },
          { label: '仍然用导入包覆盖（有风险）', value: 'force' }
        ]
      });
      if (pick === null) return null;
      return { force: pick === 'force', pv: pv, sizeText: sizeText };
    }
    const ok = await UI.confirm(what + '：' + sizeText + '；新增 ' + pv.add + ' 题、更新 ' + pv.up + ' 题。继续导入？');
    return ok ? { force: false, pv: pv, sizeText: sizeText } : null;
  }

  function dcodeImportSheet() {
    UI.sheet({ title: '粘贴数据码导入', body:
      '<p class="muted" style="margin-bottom:10px">把另一台设备生成的数据码整段粘贴到下面（微信里长按 → 复制，到这里长按 → 粘贴），点「检查并导入」确认合并。</p>' +
      '<textarea class="input" id="dcodeIn" rows="8" placeholder="粘贴 TK1. 开头的数据码（也支持直接粘贴备份 JSON）"></textarea>' +
      '<button class="btn primary block mt8" data-act="dcode:doImport">检查并导入</button>' +
      '<p class="muted" style="margin:6px 0 0">合并规则：考点按名字归到本机已有考点；题目按编号，新的加入、已有的用码里的版本覆盖。导入的数据只存在本机浏览器里，不上云。</p>' });
  }

  /* =========================================================
   * 云端文字快照同步（只同步文字/考点/删除记录，配图不同步）
   * ======================================================= */
  const SYNC_CURSOR_KEY = 'tiku.sync.cursor';
  const SYNC_HASH_KEY = 'tiku.sync.hash';

  function syncReady() { return !!(window.CloudSync && window.CloudSync.originOk()); }
  function readSyncCursor() {
    try { return JSON.parse(localStorage.getItem(SYNC_CURSOR_KEY) || '{}'); } catch (e) { return {}; }
  }
  function writeSyncCursor(c) {
    try { localStorage.setItem(SYNC_CURSOR_KEY, JSON.stringify(c)); } catch (e) {}
  }

  async function buildSyncPayload() {
    const data = await Store.exportAll();
    /* v1.55.0：配图本身不进云端，但张数要带上去——各设备一眼看出谁的图更多，少盖多时才有依据 */
    const imageCount = Store.imageCount(data.questions);
    const qs = data.questions.map(function (q) {
      const c = Object.assign({}, q);
      delete c.images;      // 配图不进云端
      delete c.assetId;
      return c;
    });
    const stamps = Catalog.stamps();
    const delAt = {};
    (Store.deletionsDetailed ? Store.deletionsDetailed() : []).forEach(function (e) { if (e && e.id) delAt[e.id] = e.at || 0; });
    return { questions: qs, points: data.points, papers: data.papers, imageCount: imageCount, deleted: Store.deletions(), deletedAt: delAt,
      /* v1.34.0：考点删除也进云端（带时间戳），另一台设备不会再把它推回来 */
      deletedPoints: (Store.pointDeletions ? Store.pointDeletions() : []),
      savedAt: Date.now(),
      /* v1.25.0：教材目录 / 每单元课时 / 练习类型 也进云端（原来只存本机，换设备就丢）
         v1.28.0：每日计算配置也进云端（教室浏览器打开链接直接看到当天的题）
         v1.30.0：讲评单（题号列表）也进云端——手机加题，电脑上直接生成讲评包 */
      settings: {
        catalog: Catalog.customMap(),
        lessons: Catalog.lessonsMap(),
        ptypes: PracticeTypes.list(),
        dcalc: readDcalcCfg(),
        dcalcPlan: readDcalcPlanDraft(),   // v1.54.0：一周预览草稿（含手动改过的答案/式子）也进云端
        jp: jpLoad(),
        stamps: {
          catalog: stamps.catalog || 0,
          lessons: stamps.lessons || 0,
          ptypes: stamps.ptypes || 0,
          dcalc: stamps.dcalc || 0,
          dcalcPlan: stamps.dcalcPlan || 0,
          jp: stamps.jp || 0
        }
      } };
  }

  let syncPushTimer = null, syncRetry = 0, syncPushing = false, syncPulling = false, syncFailTold = false;
  function scheduleSyncPush(delay) {
    if (!syncReady()) return;
    clearTimeout(syncPushTimer);
    syncPushTimer = setTimeout(function () { syncPushNow(); }, delay == null ? 2500 : delay);
  }

  async function syncPushNow(quiet) {
    if (!syncReady()) return false;
    // 上传和拉取互斥，但「另一件事正忙」绝不能把这次改动丢掉——排到 3 秒后重试
    if (syncPushing || syncPulling) { scheduleSyncPush(3000); return false; }
    syncPushing = true;
    try {
      let payload = await buildSyncPayload();
      /* v1.31.0 少不覆盖多：本机题明显比云端少（差 10 题以上）时先拦一下，
         防止某台旧设备 / 刚清过数据的设备用少的数据把云端多的覆盖掉 */
      try {
        const docs = await window.CloudSync.pull();
        let remoteN = 0, remoteImg = 0;
        (docs || []).forEach(function (d) {
          const p = d && d.payload;
          const c = p && Array.isArray(p.questions) ? p.questions.length : 0;
          if (c > remoteN) remoteN = c;
          const ic = Number(p && p.imageCount) || 0;   // v1.55.0：旧快照没有这个字段，按 0 处理
          if (ic > remoteImg) remoteImg = ic;
        });
        const localImg = Number(payload.imageCount) || 0;
        /* v1.55.0：题少 >=10 或配图更少，都不让少的数据悄悄盖掉多的 */
        const lessQ = remoteN - payload.questions.length >= 10;
        const lessImg = remoteImg > localImg;
        if (lessQ || lessImg) {
          const why = (lessQ ? '题目 云端 ' + remoteN + ' / 本机 ' + payload.questions.length : '') +
            (lessQ && lessImg ? '；' : '') +
            (lessImg ? '配图 云端 ' + remoteImg + ' 张 / 本机 ' + localImg + ' 张' : '');
          if (quiet) {
            // 自动同步不弹窗：暂停这次上传，把原因写进同步状态，等老师手动处理
            S.syncMsg = '云端数据更多（' + why + '），已暂停上传以防覆盖；请点「立即同步一次」处理';
            if (!syncFailTold) { syncFailTold = true; UI.toast('云端题目/配图更多，自动上传已暂停以防覆盖；请手动点「立即同步一次」', 4800); }
            return false;
          }
          const pick = await UI.choose({
            title: '云端数据更多，先合并再上传？',
            text: why + '。现在上传等于用较少的数据覆盖较多的。云端配图本身不存，合并只能补文字；配图请从图多的那台设备「导出 / 导入」搬过来。',
            opts: [
              { label: '先合并云端再上传（推荐）', value: 'merge', kind: 'primary' },
              { label: '仍然上传（以本机为准）', value: 'go' }
            ]
          });
          if (pick !== 'go') {
            const me = window.CloudSync.deviceId();
            for (const d of (docs || [])) {
              if (!d || d.device === me) continue;
              await applySyncDoc(d);       // 逐题按「谁改得晚听谁的」合并，不会丢本机新改的
            }
            payload = await buildSyncPayload();   // 合并完重新打包
            S.cache.homeDraft = null;
            await render();
          }
        }
      } catch (e) { /* 拉不到云端快照就按原样推，不阻塞正常同步 */ }
      const raw = JSON.stringify(payload);
      S.syncSize = Math.round(raw.length / 1024);
      const h = window.CloudSync.hashOf(raw);
      if (localStorage.getItem(SYNC_HASH_KEY) === h) { S.syncMsg = '内容没变化'; syncRetry = 0; return true; }
      await window.CloudSync.push(payload, h);
      localStorage.setItem(SYNC_HASH_KEY, h);
      /* v1.34.0：删除记录不再传完就清空——清掉后另一台设备的旧快照会把删掉的题/考点推回来。
         现在留 30 天（db.js 里自动过期），每次上传都带着，谁想复活都拦得住。 */
      S.syncMsg = '已上传 ' + payload.questions.length + ' 题（' + new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + '）';
      syncRetry = 0;
      syncFailTold = false;
      return true;
    } catch (e) {
      S.syncMsg = '上传失败：' + (e.message || e);
      S.syncErr = String(e.message || e);
      if (!quiet) {
        // 第一次失败就冒个泡（以前只写在设置页里，手机上根本看不到，以为同步好了）
        if (!syncFailTold) {
          syncFailTold = true;
          UI.toast('云同步上传失败：' + (e.message || e) + '（会自动重试，也可到「我的」手动同步）', 4200);
        }
      }
      // 网络抖动 / 桥没加载好：退避重试（5s、15s、45s…，最多 6 次），切回页面时也会再试
      if (syncRetry < 6) {
        const wait = 5000 * Math.pow(3, syncRetry);
        syncRetry++;
        scheduleSyncPush(wait);
      }
      return false;
    } finally {
      syncPushing = false;
    }
  }

  /** 把另一台设备的文字快照并到本机：文字覆盖，配图保留本机的 */
  async function applySyncDoc(doc) {
    const payload = doc && doc.payload;
    if (!payload || !Array.isArray(payload.questions)) return 0;
    const remoteAt = doc.updated_at || 0;

    // 1) 考点：同 norm 复用本机，不重复建；本机删过的（有墓碑）不再从云端加回来
    const localPts = await DB.all('points');
    const byNorm = {};
    localPts.forEach(function (p) { byNorm[p.subject + '|' + p.grade + '|' + (p.norm || p.name)] = p; });
    const delPts = (Store.pointDeletions ? Store.pointDeletions() : []);
    const tombOf = function (id, key, ver) {
      for (const e of delPts) {
        if (e.id && id && e.id === id && (e.at || 0) >= ver) return e;
        if (e.key && key && e.key === key && (e.at || 0) >= ver) return e;
      }
      return null;
    };
    const remap = {};
    const toAdd = [];
    let buried = 0;
    (payload.points || []).forEach(function (p) {
      if (!p || !p.id) return;
      const key = p.subject + '|' + p.grade + '|' + (p.norm || p.name);
      const ver = p.updatedAt || p.createdAt || 0;
      const tomb = tombOf(p.id, key, ver);
      if (tomb) {
        // 本机（或另一台）已经删过这个考点，且删除时间不早于它 → 不加回来
        buried++;
        return;
      }
      if (byNorm[key]) remap[p.id] = byNorm[key].id;
      else { byNorm[key] = p; toAdd.push(p); }
    });
    if (toAdd.length) await DB.bulkPut('points', toAdd);
    /* v1.34.0：另一端删掉的考点，本机也删（带时间戳，谁删得晚听谁的） */
    let buriedLocal = 0;
    for (const e of (payload.deletedPoints || [])) {
      if (!e || (!e.id && !e.key)) continue;
      const at = e.at || 0;
      const hit = localPts.filter(function (p) {
        if (e.id && p.id === e.id) return true;
        return !!(e.key && (p.subject + '|' + p.grade + '|' + (p.norm || p.name)) === e.key);
      });
      for (const p of hit) {
        if ((p.updatedAt || p.createdAt || 0) > at) continue;   // 本机的更新（比如后来改过名）保留
        await DB.del('points', p.id);
        Store.addDeletedPoint({ id: p.id, key: e.key, at: at, name: p.name });
        buriedLocal++;
      }
    }

    // 2) 题目：本机更新过的不动；其余用远端文字覆盖，配图保留
    const local = await DB.all('questions');
    const byId = {};
    local.forEach(function (q) { byId[q.id] = q; });
    /* v1.34.0：本机删过的题不再从云端回来（原来只在 push 时清空删除记录，另一台旧快照能把它推回来） */
    const qTomb = {};
    (Store.deletionsDetailed ? Store.deletionsDetailed() : []).forEach(function (e) { if (e && e.id) qTomb[e.id] = e.at || 0; });
    let n = 0, keptDeleted = 0;
    for (const rq of payload.questions) {
      if (!rq || !rq.id) continue;
      if (qTomb[rq.id] && qTomb[rq.id] >= (rq.updatedAt || 0)) { keptDeleted++; continue; }
      const lq = byId[rq.id];
      if (lq && (lq.updatedAt || 0) > (rq.updatedAt || 0)) continue;   // 本机的新，别覆盖
      const next = Object.assign({}, rq);
      if (next.pointId && remap[next.pointId]) next.pointId = remap[next.pointId];
      if (Array.isArray(next.points)) {
        next.points = next.points.map(function (p) {
          return p && remap[p.id] ? Object.assign({}, p, { id: remap[p.id] }) : p;
        });
      }
      next.images = (lq && lq.images) || [];        // 图只认本机的
      next.assetId = (lq && lq.assetId) || '';
      next.fromSync = true;                          // 标记：配图没跟着来
      await DB.put('questions', next);
      n++;
    }

    // 3) 删除记录：另一台删掉的题，本机也删（本机改得更晚的保留）
    for (const id of (payload.deleted || [])) {
      const lq = byId[id];
      if (!lq) continue;
      const at = (payload.deletedAt && payload.deletedAt[id]) || remoteAt;
      if ((lq.updatedAt || 0) > at) continue;
      await DB.del('questions', id);
      n++;
    }
    if (buried || buriedLocal || keptDeleted) {
      S.syncMsg = '已按删除记录跳过 ' + (buried + keptDeleted) + ' 个云端回来的题/考点' + (buriedLocal ? '，同步删掉 ' + buriedLocal + ' 个' : '');
    }

    // 4) 设置（教材目录 / 每单元课时 / 练习类型）：分项比时间戳，谁的改动晚就听谁的；
    //    v1.31.0 再加一道规模保护：远端内容明显比本机少时不套用，防旧/少的数据覆盖多的
    const st = payload.settings;
    if (st && st.stamps) {
      const loc = Catalog.stamps();
      const rs = st.stamps;
      const skipped = [];
      /* 课时的「规模」= 已配课时的单元数 */
      const lessonUnits = function (m) {
        let c = 0;
        Object.keys(m || {}).forEach(function (k) { c += Object.keys((m[k] || {})).length; });
        return c;
      };
      if ((rs.lessons || 0) > (loc.lessons || 0) && st.lessons && typeof st.lessons === 'object') {
        const ru = lessonUnits(st.lessons), lu = lessonUnits(Catalog.lessonsMap());
        if (lu - ru >= 3 && ru < lu * 0.6) {
          skipped.push('课时（云端 ' + ru + ' 单元 / 本机 ' + lu + ' 单元）');
        } else {
          Catalog.setLessonsMap(st.lessons, rs.lessons); n++;
        }
      }
      /* 自定义目录的「规模」= 有自定义目录的教材数 */
      const catBooks = function (m) {
        let c = 0;
        Object.keys(m || {}).forEach(function (k) { if (Array.isArray(m[k]) && m[k].length) c++; });
        return c;
      };
      if ((rs.catalog || 0) > (loc.catalog || 0) && st.catalog && typeof st.catalog === 'object') {
        const rb = catBooks(st.catalog), lb = catBooks(Catalog.customMap());
        if (lb - rb >= 3 && rb < lb * 0.6) {
          skipped.push('教材目录（云端 ' + rb + ' 本 / 本机 ' + lb + ' 本）');
        } else {
          Catalog.setCustomMap(st.catalog, rs.catalog); n++;
        }
      }
      if ((rs.ptypes || 0) > (loc.ptypes || 0) && Array.isArray(st.ptypes) && st.ptypes.length) {
        /* v1.31.0：练习类型改并集合并——两端保留的都留下，谁也不会被谁的旧清单清掉 */
        const merged = PracticeTypes.list().slice();
        st.ptypes.forEach(function (t) { t = String(t || '').trim(); if (t && merged.indexOf(t) < 0) merged.push(t); });
        PracticeTypes.save(merged);              // save 会把本机时间戳顶到 now
        Catalog.bumpStamp('ptypes', rs.ptypes);  // 再拨回远端时间戳，保持口径一致
        n++;
      }
      if (skipped.length) {
        S.syncMsg = '为防旧数据覆盖，已跳过：' + skipped.join('、') + '（远端比本机少）。请在改动多的那台设备上再同步一次';
        try { UI.toast(S.syncMsg, 5200); } catch (e) {}
      }
      /* v1.28.0：每日计算配置跟着时间戳走（教室浏览器 / 备用手机都能看到同一份设置和题目） */
      if ((rs.dcalc || 0) > (loc.dcalc || 0) && st.dcalc && typeof st.dcalc === 'object' && st.dcalc.grade) {
        try { localStorage.setItem(DCALC_KEY, JSON.stringify(st.dcalc)); } catch (e) {}
        Catalog.bumpStamp('dcalc', rs.dcalc || 0);
        S.cache.dcalc = null;                    // 首页重建时按新配置生成
        n++;
      }
      /* v1.54.0：一周预览草稿跟着时间戳走（含手动改过的答案/式子）——另一台设备打开就按改过的题出。
         草稿为 null 时（本机已确认计划/作废）也照时间戳清掉，免得旧草稿被拉回来盖掉新计划。 */
      if ((rs.dcalcPlan || 0) > (loc.dcalcPlan || 0) && Object.prototype.hasOwnProperty.call(st, 'dcalcPlan')) {
        try {
          if (st.dcalcPlan && typeof st.dcalcPlan === 'object') localStorage.setItem(DCALC_PLAN_KEY, JSON.stringify(st.dcalcPlan));
          else localStorage.removeItem(DCALC_PLAN_KEY);
        } catch (e) {}
        Catalog.bumpStamp('dcalcPlan', rs.dcalcPlan || 0);
        S.cache.dcalc = null;
        n++;
      }
      /* v1.30.0：讲评单跟着时间戳走（手机上加题 → 电脑上生成讲评包） */
      if ((rs.jp || 0) > (loc.jp || 0) && Array.isArray(st.jp)) {
        try { localStorage.setItem(JP_KEY, JSON.stringify(st.jp.slice(0, 100))); } catch (e) {}
        Catalog.bumpStamp('jp', rs.jp || 0);
        S.cache.jpQs = null;
        n++;
      }
    }

    n += await sanitizeOrphanPointRefs();   // v1.35.0：合并进来的数据也可能带孤儿引用，顺手清掉
    n += await autoAssignUnitsBySuffix();   // v1.37.0：合并进来的没归单元考点，按名字后缀自动归位
    await Store.Points.recount();
    return n;
  }

  /* v1.35.0 孤儿考点引用清理：
     考点删掉后，题上还挂着「只写名字、id 已失效」的引用（以前测试脚本留下的垃圾就这样），
     列表按题上的名字一分组，删掉的考点就像「复活」了。
     这里统一剥掉：引用必须 id 存在于考点表，或名字能对上一个现存考点；
     顺带删掉老测试脚本留下的垃圾题（「A单元第N题」开头）。启动和每次同步合并后都会跑一遍。 */
  async function sanitizeOrphanPointRefs() {
    let nRef = 0, nQDel = 0;
    try {
      const pts = await DB.all('points');
      const ids = new Set();
      const norms = new Set();
      pts.forEach(function (p) { ids.add(p.id); if (p.norm) norms.add(p.norm); });
      const qs = await DB.all('questions');
      for (const q of qs) {
        /* 老测试脚本的垃圾题（文本以「A单元第N题」开头）：整题删除（带删除记录，两端一起删） */
        if (/^A\s*单元第\d+题/.test(String(q.text || '').trim())) {
          await Store.Questions.remove(q.id);
          nQDel++;
          continue;
        }
        let dirty = false;
        const before = (q.points || []).length;
        const kept = (q.points || []).filter(function (x) {
          if (!x) return false;
          if (x.id) return ids.has(x.id);
          return norms.has(Normalize.norm(x.name || ''));
        });
        if (kept.length !== before) { q.points = kept; dirty = true; }
        if (q.pointId && !ids.has(q.pointId)) { q.pointId = null; dirty = true; }
        const firstP = kept[0];
        if (!firstP) { if (q.pointName) { q.pointName = ''; dirty = true; } }
        else if (q.pointName !== firstP.name) { q.pointName = firstP.name; dirty = true; }
        if (dirty) { await DB.put('questions', q); nRef++; }
      }
      if (nRef) await Store.Points.recount();
      if (nRef || nQDel) scheduleSyncPush();   // 清干净的结果也推上云，别的设备跟着自愈
    } catch (e) { console.error('sanitizeOrphanPointRefs', e); }
    return nRef + nQDel;
  }

  /* v1.37.0 名字后缀自动归单元（写库）：
     考点名末尾写着「·第N单元 / 某单元名」的，直接把那个单元写进 units——
     之前只在展示/分组时按名字猜，选考点弹层等处只看库里存的 units，就显示成「未归入单元」。
     只处理「还没归单元」的考点；老师手动改过/标了无单元的不动。 */
  async function autoAssignUnitsBySuffix() {
    let n = 0;
    try {
      const pts = await DB.all('points');
      for (const p of pts) {
        if (p.noUnit || (p.units || []).length) continue;
        const u = pointSuffixUnitOf(p.name, p.subject, p.grade) || unitFromPointName(p.name, p.subject, p.grade);
        if (u) { p.units = [u]; await DB.put('points', p); n++; }
      }
      if (n) { await Store.Points.recount(); scheduleSyncPush(); }
    } catch (e) { console.error('autoAssignUnitsBySuffix', e); }
    return n;
  }

  async function syncPullNow(silent) {
    if (!syncReady()) return 0;
    if (syncPulling || syncPushing) return 0;
    let docs;
    syncPulling = true;
    try {
      docs = await window.CloudSync.pull();
    } catch (e) {
      S.syncMsg = '拉取失败：' + (e.message || e);
      S.syncErr = String(e.message || e);
      return 0;
    } finally {
      syncPulling = false;
    }
    const cursor = readSyncCursor();
    const me = window.CloudSync.deviceId();
    let applied = 0, newest = 0;
    for (const doc of docs) {
      if (!doc || doc.device === me) continue;
      if ((doc.updated_at || 0) <= (cursor[doc.device] || 0)) continue;
      try {
        applied += await applySyncDoc(doc);
        cursor[doc.device] = doc.updated_at || 0;
        newest = Math.max(newest, doc.updated_at || 0);
      } catch (e) {
        S.syncMsg = '合并失败：' + (e.message || e);
      }
    }
    writeSyncCursor(cursor);
    if (newest) S.syncMsg = '已从另一台设备同步（' + new Date(newest).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + '）';
    if (applied) {
      if (!silent) UI.toast('已同步 ' + applied + ' 处改动', 2600);
      S.cache.homeDraft = null;
      await render();
    }
    return applied;
  }

  /* =========================================================
   * v1.56.0 教室消息球（手机 ⇄ 教室桌面）：独立云端行，不走题库同步
   * ---------------------------------------------------------
   * 教室投屏页本机题库是空的，若走题库快照会被「少不盖多」拦住、甚至用空题库盖掉云端；
   * 所以消息单独存一行 CloudSync 记录（device = tiku.room.tag），两端都读写这一行。
   * 本地缓存 tiku.room.msgs，合并按 id + (to|by|kind) 去重，谁先写都不丢。
   * ======================================================= */
  const ROOM_CLOUD_KEY = 'tiku.room.tag';
  const ROOM_LOCAL_KEY = 'tiku.room.msgs';
  const ROOM_SEEN_KEY = 'tiku.room.seen';
  const ROOM_LDEL_KEY = 'tiku.room.ldel';     // 本机删除的消息 id
  const ROOM_GDEL_KEY = 'tiku.room.gdel';     // 教师「同步删除」的消息 id（两端都删）
  const ROOM_DESKTOP_KEY = 'tiku.room.desktop'; // 本机作为教室桌面（普通页也显示 ✉ 球）
  const ROOM_DOCK_POS_KEY = 'tiku.room.dockPos'; // v1.60.0 桌面球窗口内小球的自定义位置 {x,y}
  const ROOM_MAX = 200;
  const ROOM_POLL_MS = 2500;                 // v1.57.0：拉取间隔 6 秒 → 2.5 秒
  const ROOM_RECORD_PAGE = 3;                // 消息记录一次只显示 3 条

  function roomLoad() {
    try {
      const a = JSON.parse(localStorage.getItem(ROOM_LOCAL_KEY) || '[]');
      return Array.isArray(a) ? a.slice(-ROOM_MAX) : [];
    } catch (e) { return []; }
  }
  function roomSave(msgs) {
    const a = (msgs || []).slice(-ROOM_MAX);
    try { localStorage.setItem(ROOM_LOCAL_KEY, JSON.stringify(a)); } catch (e) {}
    S.room.msgs = a;
    updateRoomFab();
    return a;
  }
  function roomLDel() {
    try { const a = JSON.parse(localStorage.getItem(ROOM_LDEL_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
  }
  function roomGDel() { return S.room.gdel || []; }
  function roomSetGDel(list) {
    const a = (list || []).slice(-ROOM_MAX);
    S.room.gdel = a;
    try { localStorage.setItem(ROOM_GDEL_KEY, JSON.stringify(a)); } catch (e) {}
  }
  /** 合并两端消息：按 id 去重；确认/回复按 to+by+kind 去重（同一台学生设备只算一次） */
  function roomMerge(local, remote) {
    const out = [];
    const ids = {}, act = {};
    ([]).concat(local || [], remote || []).forEach(function (m) {
      if (!m || !m.id) return;
      if (m.kind === 'ack' || m.kind === 'reply') {
        const k = (m.to || '') + '|' + (m.by || m.did || '') + '|' + m.kind;
        if (act[k]) return;
        act[k] = 1;
      }
      if (ids[m.id]) return;
      ids[m.id] = 1;
      out.push(m);
    });
    out.sort(function (a, b) { return (a.at || 0) - (b.at || 0); });
    return out.slice(-ROOM_MAX);
  }
  /** 删除墓碑合并：按 id 取最新的 at（本机删 / 教师同步删 互不覆盖） */
  function roomMergeDels(local, remote) {
    const m = {};
    ([]).concat(local || [], remote || []).forEach(function (d) {
      if (!d || !d.id) return;
      m[d.id] = { id: d.id, at: Math.max(m[d.id] ? (m[d.id].at || 0) : 0, d.at || 0) };
    });
    return Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) { return a.at - b.at; }).slice(-ROOM_MAX);
  }
  /** 本机可见消息：滤掉本机删除 + 教师同步删除的 */
  function roomVisible(msgs) {
    const ld = {}, gd = {};
    roomLDel().forEach(function (id) { ld[id] = 1; });
    roomGDel().forEach(function (d) { gd[d.id] = 1; });
    // 原文被删后，它的确认/回复反馈也不该再冒出来（反馈靠 to 指回原文）
    return (msgs || []).filter(function (m) {
      return m && m.id && !ld[m.id] && !gd[m.id] && !ld[m.to] && !gd[m.to];
    });
  }
  /** v1.57.0：已确认的消息只留当天；过天自动从云端清掉（未确认的一直留） */
  function roomPrune(list, now) {
    const L = list || [], t = now || Date.now();
    const day = function (x) { const d = new Date(x || 0); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
    const done = {};
    L.forEach(function (m) { if (m && (m.kind === 'ack' || m.kind === 'reply') && m.to) done[m.to] = 1; });
    const old = {};
    L.forEach(function (m) {
      if (m && m.role === 'teacher' && m.kind === 'text' && done[m.id] && day(m.at) !== day(t)) old[m.id] = 1;
    });
    const out = L.filter(function (m) { return m && !old[m.id] && !(m.to && old[m.to]); });
    return { list: out, changed: out.length !== L.length };
  }
  /** v1.57.0：到点的定时消息自动转正 */
  function roomDue(list, now) {
    const t = now || Date.now();
    let changed = false;
    const out = (list || []).map(function (m) {
      if (m && m.scheduled && m.sendAt && m.sendAt <= t) {
        changed = true;
        const n = Object.assign({}, m, { scheduled: false, at: m.sendAt });
        delete n.sendAt;
        return n;
      }
      return m;
    });
    return { list: out, changed: changed };
  }
  /** 教室球上的数字：老师发出、未确认、且定时已到（或未定时）的消息 */
  function roomPending(msgs) {
    const list = roomVisible(msgs || S.room.msgs || []);
    const done = {}, now = Date.now();
    list.forEach(function (m) { if (m && (m.kind === 'ack' || m.kind === 'reply') && m.to) done[m.to] = 1; });
    return list.filter(function (m) {
      return m && m.role === 'teacher' && m.kind === 'text' && !done[m.id] &&
        !(m.scheduled && m.sendAt > now);
    }).length;
  }
  /** 手机上的数字：学生反馈（确认/回复）里，上次打开之后新到的 */
  function roomFeedbackNew(msgs) {
    const list = roomVisible(msgs || S.room.msgs || []);
    let seen = 0;
    try { seen = Number(localStorage.getItem(ROOM_SEEN_KEY)) || 0; } catch (e) {}
    return list.filter(function (m) {
      return m && m.role === 'student' && (m.at || 0) > seen;
    }).length;
  }
  function roomMarkSeen() {
    try { localStorage.setItem(ROOM_SEEN_KEY, String(Date.now())); } catch (e) {}
    updateRoomFab();
  }
  function roomIsStudent() { return !!(S.studentMode || S.room.desktop); }
  function roomMine() {
    let did = '', name = '';
    try { did = window.CloudSync.deviceId(); name = window.CloudSync.deviceName(); } catch (e) {}
    return { did: did || 'local', name: name || (roomIsStudent() ? '教室' : '手机') };
  }
  function roomNew(kind, text, to, extra) {
    const me = roomMine();
    return Object.assign({
      id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      role: roomIsStudent() ? 'student' : 'teacher',
      kind: kind, text: String(text || '').slice(0, 500), to: to || '',
      at: Date.now(), by: me.name, did: me.did
    }, extra || {});
  }
  /** 删除：local=只删本机；sync=教师同步删（两端都删，写云端墓碑） */
  function roomDel(id, sync) {
    if (!id) return;
    const ld = roomLDel();
    if (ld.indexOf(id) < 0) ld.push(id);
    try { localStorage.setItem(ROOM_LDEL_KEY, JSON.stringify(ld.slice(-ROOM_MAX))); } catch (e) {}
    if (sync) { roomSetGDel(roomMergeDels(roomGDel(), [{ id: id, at: Date.now() }])); scheduleRoomPush(); }
    roomSave((S.room.msgs || []).filter(function (m) { return m.id !== id; }));
    roomSheet();
    UI.toast(sync ? '已删除，学生端的这条记录也会同步删掉' : '已从本机删除这条记录');
  }
  /** 从云端行拉消息并合到本地；过天的已确认消息自动清掉 */
  async function roomPull(silent) {
    if (!window.CloudSync || !window.CloudSync.pullOne) return 0;
    let doc;
    try { doc = await window.CloudSync.pullOne(ROOM_CLOUD_KEY); } catch (e) { return 0; }
    const p = doc && doc.payload;
    const incoming = (p && Array.isArray(p.msgs)) ? p.msgs : [];
    const old = roomLoad();
    let merged = roomMerge(old, incoming);
    const pr = roomPrune(merged, Date.now());
    const du = roomDue(pr.list, Date.now());
    merged = du.list;
    roomSetGDel(roomMergeDels(roomGDel(), (p && Array.isArray(p.gdel)) ? p.gdel : []));
    if (JSON.stringify(old) !== JSON.stringify(merged) || pr.changed || du.changed) {
      roomSave(merged);
      if (pr.changed || du.changed) scheduleRoomPush();   // 把清理结果写回云端
      // 有正在输入的框时别重绘，免得把学生写到一半的回复 / 老师定时内容冲掉
      const typing = ['dlgInput', 'roomText', 'roomAt', 'roomReplyText', 'roomSchedText'].some(function (id) { return !!document.getElementById(id); });
      if (S.room.open && sheetRoot.classList.contains('show') && !typing) roomSheet();
      if (!silent) UI.toast('收到 ' + Math.max(0, merged.length - old.length) + ' 条新消息');
    }
    return merged.length - old.length;
  }
  /** 本地消息推到云端独立行；推之前先拉一次合并，避免覆盖另一端刚发的 */
  async function roomPush() {
    if (!window.CloudSync || !window.CloudSync.pushAs || !syncReady()) return false;
    try {
      const doc = await window.CloudSync.pullOne(ROOM_CLOUD_KEY);
      const p = doc && doc.payload;
      const remote = (p && Array.isArray(p.msgs)) ? p.msgs : [];
      let merged = roomMerge(roomLoad(), remote);
      const pr = roomPrune(merged, Date.now());
      merged = roomDue(pr.list, Date.now()).list;
      roomSetGDel(roomMergeDels(roomGDel(), (p && Array.isArray(p.gdel)) ? p.gdel : []));
      roomSave(merged);
      await window.CloudSync.pushAs(ROOM_CLOUD_KEY, {
        app: 'tiku-room-v2', msgs: merged, gdel: roomGDel(), stamp: Date.now(), from: roomMine().name
      });
      S.room.err = '';
      return true;
    } catch (e) {
      S.room.err = String(e && e.message || e);
      UI.toast('消息上传失败：' + S.room.err + '（会自动重试）', 3200);
      return false;
    }
  }
  function roomAdd(m) {
    roomSave(roomMerge(roomLoad(), [m]));
    scheduleRoomPush();
  }
  let roomPushTimer = null;
  function scheduleRoomPush() {
    clearTimeout(roomPushTimer);
    roomPushTimer = setTimeout(function () { roomPush(); }, 700);
  }
  /** 悬浮球：教室（投屏页或设为教室桌面）显示 ✉ + 待确认数；老师手机显示 📢 + 新反馈数 */
  function updateRoomFab() {
    let el = document.getElementById('roomFab');
    if (!el) {
      el = document.createElement('button');
      el.id = 'roomFab';
      el.className = 'room-fab noprint';
      el.setAttribute('data-act', 'room:open');
      el.setAttribute('aria-label', '教室消息');
      (document.body || document.documentElement).appendChild(el);
      if (S.room.dock) dockBindDrag(el);
    }
    const stu = roomIsStudent(), n = stu ? roomPending() : roomFeedbackNew();
    el.innerHTML = '<span class="rf-ico">' + (stu ? '✉' : '📢') + '</span>' +
      (n ? '<span class="rf-badge">' + (n > 99 ? '99+' : n) + '</span>' : '');
    el.title = stu ? ('教室消息 · ' + n + ' 条待确认') : ('给教室发消息' + (n ? ' · ' + n + ' 条新反馈' : ''));
    // v1.60.0 桌面球：有消息才放大闪烁（视觉弹出），平时安静小圆点
    if (S.room.dock) {
      el.classList.toggle('has-msg', n > 0);
      el.classList.toggle('dock-quiet', n === 0);
    }
    el.style.display = '';
  }
  /** v1.60.0：dock 窗口内拖动小球，位置存本机，下次打开恢复。拖动不误触点击。 */
  function dockBindDrag(el) {
    let sx = 0, sy = 0, ox = 0, oy = 0, moved = false, dragging = false;
    try {
      const p = JSON.parse(localStorage.getItem(ROOM_DOCK_POS_KEY) || 'null');
      if (p && typeof p.x === 'number' && typeof p.y === 'number') {
        el.style.left = p.x + 'px'; el.style.top = p.y + 'px';
        el.style.right = 'auto'; el.style.bottom = 'auto';
      }
    } catch (e) {}
    el.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      dragging = true; moved = false;
      sx = e.clientX; sy = e.clientY;
      const r = el.getBoundingClientRect(); ox = r.left; oy = r.top;
      el.setPointerCapture && el.setPointerCapture(e.pointerId);
      el.classList.add('dragging');
    });
    el.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) + Math.abs(dy) > 6) moved = true;
      if (!moved) return;
      const maxX = Math.max(0, window.innerWidth - el.offsetWidth);
      const maxY = Math.max(0, window.innerHeight - el.offsetHeight);
      const nx = Math.min(maxX, Math.max(0, ox + dx));
      const ny = Math.min(maxY, Math.max(0, oy + dy));
      el.style.left = nx + 'px'; el.style.top = ny + 'px';
      el.style.right = 'auto'; el.style.bottom = 'auto';
    });
    function end() {
      if (!dragging) return;
      dragging = false; el.classList.remove('dragging');
      if (moved) {
        try { localStorage.setItem(ROOM_DOCK_POS_KEY, JSON.stringify({ x: parseFloat(el.style.left) || 0, y: parseFloat(el.style.top) || 0 })); } catch (e) {}
        // 抑制拖动结束后的那一次 click，避免误开消息弹层
        el.dataset.suppressClick = '1';
        setTimeout(function () { delete el.dataset.suppressClick; }, 250);
      }
    }
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }
  function roomFeedbackRows(msgs) {
    const byTo = {};
    (msgs || S.room.msgs || []).forEach(function (m) {
      if (m && (m.kind === 'ack' || m.kind === 'reply') && m.to) (byTo[m.to] = byTo[m.to] || []).push(m);
    });
    return byTo;
  }
  /** v1.57.0：学生页默认只列未确认（含正在回复的）；确认过的收进「消息记录」，一次 3 条 */
  function roomSheet() {
    const stu = roomIsStudent();
    const view = S.room.view || 'main';
    const showRec = view === 'records';
    const all = roomVisible(S.room.msgs || []);
    const feedback = roomFeedbackRows(all);
    const isDone = function (id) { return !!(feedback[id] && feedback[id].length); };
    const teacherTexts = all.filter(function (m) { return m && m.role === 'teacher' && m.kind === 'text'; });
    const now = Date.now();
    const scheduled = teacherTexts.filter(function (m) { return m.scheduled && m.sendAt && m.sendAt > now; });
    // 未到点的定时消息只在「待发送」区出现一次；到点后 roomDue 转正，才进正常消息列表
    const availTexts = teacherTexts.filter(function (m) { return !(m.scheduled && m.sendAt && m.sendAt > now); });
    const recList = availTexts.filter(function (m) { return isDone(m.id); }).slice().reverse();
    const mainList = stu
      ? availTexts.filter(function (m) { return !isDone(m.id) || S.room.replyingTo === m.id; }).slice().reverse()
      : availTexts.slice().reverse();
    const limit = S.room.recordLimit || ROOM_RECORD_PAGE;
    const list = showRec ? recList.slice(0, limit) : mainList;

    const card = function (m) {
      const fb = (feedback[m.id] || []).map(function (f) {
        return '<div class="rf-fb">' + esc(f.by || '学生') + ' · ' + (f.kind === 'ack' ? '✓ 已确认收到' : '↩ 回复：' + esc(f.text)) +
          ' <span class="muted" style="font-size:11px">' + new Date(f.at || 0).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + '</span></div>';
      }).join('');
      const done = isDone(m.id);
      const sched = m.scheduled && m.sendAt && m.sendAt > now;
      // 未确认卡：把原「待确认」标签换成「确认收到」+「回复」；消息记录里不再出现这两个按钮
      const ops = (stu && !showRec && !done && !sched)
        ? '<span class="rf-ops"><button class="btn soft sm" data-act="room:ack" data-id="' + m.id + '">✓ 确认收到</button>' +
          '<button class="btn ghost sm" data-act="room:reply" data-id="' + m.id + '">✎ 回复</button></span>'
        : '';
      const replyBox = (stu && !showRec && S.room.replyingTo === m.id)
        ? '<div class="rf-reply mt8"><textarea class="textarea" id="roomReplyText" rows="2" placeholder="回复老师…">' + esc(S.room.replyDraft || '') + '</textarea>' +
          '<div class="row mt8" style="gap:8px"><button class="btn ghost grow" data-act="room:replyCancel">取消</button>' +
          '<button class="btn primary grow" data-act="room:replySend" data-id="' + m.id + '">发送回复</button></div></div>'
        : '';
      return '<div class="rf-msg' + (done ? ' done' : '') + '">' +
        '<div class="rf-when">' + new Date(m.at || 0).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) +
          ' · ' + esc(m.by || (m.role === 'teacher' ? '老师' : '学生')) +
          (sched ? ' <span class="chip warn">⏰ 定时 ' + new Date(m.sendAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + '</span>' : '') +
          (done ? ' <span class="chip ok">已确认</span>' : '') + ops + '</div>' +
        '<div class="rf-text">' + esc(m.text) + '</div>' + replyBox + fb +
        '<div class="row mt8" style="gap:8px;justify-content:flex-end">' +
          (sched ? '<button class="small" data-act="room:schedCancel" data-id="' + m.id + '">✕ 取消定时</button>' : '') +
          '<button class="small del" data-act="room:del" data-id="' + m.id + '">🗑 删除</button>' +
          (!stu ? '<button class="small" data-act="room:delSync" data-id="' + m.id + '">⇩ 同步删除（学生端也删）</button>' : '') +
        '</div></div>';
    };

    const body =
      (stu
        ? (showRec ? '<p class="muted" style="margin-bottom:10px">已确认的消息只留当天，过天自动从云端清掉。点「返回消息」看待确认的。</p>'
                   : '<p class="muted" style="margin-bottom:10px">老师发来的消息：点「确认收到」或「回复」；确认过的会收进「消息记录」。</p>')
        : '<p class="muted" style="margin-bottom:8px">发给教室的消息，学生会点「确认收到」或回复，反馈会显示在这里。</p>' +
          '<div class="field"><label>消息内容</label><textarea class="textarea" id="roomText" rows="3" placeholder="如：下课留 3 分钟讲第 3 题"> </textarea></div>' +
          '<button class="btn primary block" data-act="room:send">发送 → 教室</button>' +
          '<button class="btn soft block mt8" data-act="room:schedOpen">⏰ 定时消息（选时间发送）</button>' +
          (scheduled.length ? '<div class="sec-title mt12">待发送（' + scheduled.length + '）</div>' + scheduled.map(card).join('') : '')) +
      '<div class="sec-title" style="margin-top:12px">' + (showRec ? '消息记录（' + recList.length + '）' : (stu ? '待确认消息（' + mainList.length + '）' : '消息（' + mainList.length + '）')) + '</div>' +
      (list.length ? list.map(card).join('') : '<div class="empty small" style="padding:16px">' +
        (showRec ? '还没有已确认的记录' : (stu ? '没有待确认的消息' : '还没发过消息，在上面输入后点发送')) + '</div>') +
      (showRec && recList.length > list.length
        ? '<button class="btn ghost block mt8" data-act="room:more">▼ 更多消息记录（还有 ' + (recList.length - list.length) + ' 条）</button>' : '') +
      '<div class="row mt12" style="gap:8px">' +
        '<button class="btn ghost grow" data-act="room:refresh">↻ 刷新消息</button>' +
        '<button class="btn soft grow" data-act="room:view">' + (showRec ? '← 返回消息' : '📜 消息记录') + '</button>' +
      '</div>' +
      (S.room.err ? '<p class="small" style="color:var(--warn);margin-top:8px">上次上传失败：' + esc(S.room.err) + '</p>' : '');
    UI.sheet({
      title: stu ? '教室消息（' + roomPending() + ' 条待确认）' : '给教室发消息',
      body: body,
      onMount: function () {
        if (!stu) roomMarkSeen();
        else if (S.room.replyingTo) { const t = document.getElementById('roomReplyText'); if (t) t.focus(); }
        else setTimeout(roomMarkSeen, 1200);
      }
    });
    S.room.open = true;
  }
  function roomStart() {
    let dock = false;
    try { dock = new URLSearchParams(location.search).get('dock') === '1'; } catch (e) {}
    S.room.dock = dock;
    if (dock) {
      // 桌面球窗口：隐藏题库界面，只留小球；body 打标供 CSS 控制
      try { document.body.setAttribute('data-dock', '1'); } catch (e) {}
    }
    try {
      S.room.desktop = localStorage.getItem(ROOM_DESKTOP_KEY) === '1' ||
        new URLSearchParams(location.search).get('room') === '1' || dock;
    } catch (e) {}
    if (new URLSearchParams(location.search).get('room') === '1' || dock) {
      try { localStorage.setItem(ROOM_DESKTOP_KEY, '1'); } catch (e) {}
    }
    try { const a = JSON.parse(localStorage.getItem(ROOM_GDEL_KEY) || '[]'); S.room.gdel = Array.isArray(a) ? a : []; } catch (e) { S.room.gdel = []; }
    const pr = roomPrune(roomLoad(), Date.now());
    S.room.msgs = roomDue(pr.list, Date.now()).list;
    if (pr.changed) roomSave(S.room.msgs);
    updateRoomFab();
    if (!window.CloudSync || !syncReady()) return;
    roomPull(true);
    // v1.57.0：页面可见时每 2.5 秒拉一次（题库同步仍 60 秒，互不干扰）
    setInterval(function () { if (!document.hidden) roomPull(true); }, ROOM_POLL_MS);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { roomPull(true); updateRoomFab(); }
    });
  }

  /** v1.58.0：希沃一体机免键盘自启脚本。
   *  老办法要 Win+R → shell:startup → 手动拖文件，触屏一体机很难做。
   *  现在下载后只要「点两下」：脚本自己复制进 Startup，并立刻打开消息球；
   *  下次开机它从 Startup 运行，就直接开球（不再弹安装提示）。内容全 ASCII，避开 VBS 中文编码坑。 */
  function roomAutostartVbs(url) {
    const u = String(url || '').replace(/"/g, '""');
    return [
      'Set ws = CreateObject("WScript.Shell")',
      'Set fso = CreateObject("Scripting.FileSystemObject")',
      'url = "' + u + '"',
      "' One tap install: copy itself to Startup, then open the ball. No keyboard needed.",
      'Function Q(s)',
      '  Q = """" & Replace(s, """", """""") & """"',
      'End Function',
      "' Return the first path that actually exists, else empty string.",
      'Function FirstExisting(p1, p2, p3)',
      '  FirstExisting = ""',
      '  If fso.FileExists(p1) Then FirstExisting = p1 : Exit Function',
      '  If fso.FileExists(p2) Then FirstExisting = p2 : Exit Function',
      '  If fso.FileExists(p3) Then FirstExisting = p3 : Exit Function',
      'End Function',
      "' Locate a browser and OPEN THE BALL FIRST (before any modal MsgBox), so closing the dialog can never block it.",
      "' Registry App Paths first, then real install paths (classroom PCs often lack the registry keys).",
      'chrome = ""',
      'edge = ""',
      'On Error Resume Next',
      'chrome = ws.RegRead("HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe\\")',
      'If chrome = "" Then chrome = ws.RegRead("HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe\\")',
      'edge = ws.RegRead("HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\msedge.exe\\")',
      'If edge = "" Then edge = ws.RegRead("HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\msedge.exe\\")',
      'On Error GoTo 0',
      "' If the registry value is stale/missing, probe the standard install folders.",
      'If chrome = "" Then chrome = FirstExisting("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", ws.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\\Google\\Chrome\\Application\\chrome.exe")',
      'If edge = "" Then edge = FirstExisting("C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe", ws.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\\Microsoft\\Edge\\Application\\msedge.exe")',
      "' Edge is preferred (the classroom PC's default browser); Chrome is only a fallback. Small frameless app window = desktop ball.",
      'winArgs = " --app=" & Q(url) & " --window-size=340,420 --window-position=40,40 --no-first-run"',
      'If edge <> "" Then',
      '  ws.Run Q(edge) & winArgs, 1, False',
      'ElseIf chrome <> "" Then',
      '  ws.Run Q(chrome) & winArgs, 1, False',
      'Else',
      '  ws.Run "rundll32.exe url.dll,FileProtocolHandler " & Q(url), 1, False',
      'End If',
      "' Now register the autostart copy and show the result message.",
      'startupDir = ws.ExpandEnvironmentStrings("%APPDATA%") & "\\Microsoft\\Windows\\Start Menu\\Programs\\Startup"',
      'installed = startupDir & "\\tiku-room-auto.vbs"',
      'If StrComp(WScript.ScriptFullName, installed, vbTextCompare) <> 0 Then',
      '  On Error Resume Next',
      '  fso.CopyFile WScript.ScriptFullName, installed, True',
      '  n = Err.Number',
      '  On Error GoTo 0',
      '  If n = 0 Then',
      '    MsgBox "Installed. The classroom ball is opening now. It will also open at every login.", 64, "Classroom ball"',
      '  Else',
      '    MsgBox "Could not copy to Startup. The ball is still opening now.", 48, "Classroom ball"',
      '  End If',
      'End If'
    ].join('\r\n');
  }

  /* v1.52.0：新设备首屏同步状态条。
     以前换新教室打开链接，页面先空 5~7 秒（云桥要现加载），老师以为「没同步上」；
     现在拉取期间明确挂条，成功/失败都有交代，失败直接给「立即重试 / 同步自检」按钮。 */
  function bootSyncBanner(state, msg) {
    try {
      let el = document.getElementById('syncBoot');
      if (!el) {
        el = document.createElement('div');
        el.id = 'syncBoot';
        el.className = 'sync-boot';
        const anchor = document.getElementById('topbar');
        (anchor && anchor.parentNode ? anchor.parentNode : document.body).insertBefore(el, anchor || document.body.firstChild);
      }
      el.className = 'sync-boot' + (state === 'ok' ? ' ok' : state === 'err' ? ' err' : '');
      if (state === 'loading') {
        el.innerHTML = '<span class="sb-ico">☁</span><div><b>正在从云端同步题目和每日计算…</b>' +
          '<span>新教室首次打开要几秒，请稍候</span></div>';
      } else if (state === 'ok') {
        el.innerHTML = '<span class="sb-ico">✓</span><div><b>题目和每日计算已从云端同步' + esc(msg || '') + '</b><span>可以开始使用了</span></div>';
        setTimeout(function () { if (el && el.parentNode) el.parentNode.removeChild(el); }, 3200);
      } else if (state === 'err') {
        el.innerHTML = '<span class="sb-ico">!</span><div><b>云端同步失败，题目可能还没下载</b>' +
          '<span>' + esc(msg || '请检查网络，或换 Chrome / Safari 打开') + '</span>' +
          '<span class="sb-acts"><button class="sb-btn" data-act="sync:now">立即重试</button>' +
          '<button class="sb-btn ghost" data-act="sync:diag">同步自检</button></span></div>';
      } else if (state === 'clear') {
        if (el && el.parentNode) el.parentNode.removeChild(el);
      }
    } catch (e) {}
  }

  /* v1.53.0：入库撤销条（替代原来浮在屏幕中央的 toast 按钮）。
     原来「已入库 · ↶ 撤销」是 toast 按钮，3.6 秒就消失、还会被下一次 toast 覆盖，
     而且正好浮在题卡编辑区上方——改下一题题干点「完成」时经常误触成撤销上一题入库。
     现在改成顶栏下方的持久细条：不遮挡编辑区、不自动消失，点一次撤销一次，✕ 可关闭。 */
  function updateUndoSaveBar() {
    /* v1.54.0：撤销按钮从顶部持久条移到每张题卡按钮栏最右边（data-act="undo:saveOne" 在 qops 里渲染），
       原来那条已不再显示，避免两处重复、也不用再点顶部。这里只负责把旧条清掉。 */
    try {
      const old = document.getElementById('undoSaveBar');
      if (old && old.parentNode) old.parentNode.removeChild(old);
    } catch (e) {}
  }

  /* ===== v1.61.0：确认页通用撤销/恢复栈 =====
     覆盖这一页所有会改草稿的动作：编辑、题干/答案/思路、拆分、合并、删除、配图、题型难度、入库。
     每个历史节点 = 一份操作「前」的草稿深拷贝；draft 里没有 blob（blob 在 session.images），可安全 JSON 拷贝。
     node.qid/node.doc 仅「保存并入库」有值：撤销时删掉题库那道题，恢复时按 doc 原样写回（id 不变）。 */
  const HIST_MAX = 60;
  function histSnap(qid, doc) {
    return {
      drafts: JSON.parse(JSON.stringify(S.drafts || [])),
      session: S.session ? JSON.parse(JSON.stringify(S.session)) : null,
      qid: qid || '', doc: doc || null
    };
  }
  function histReset() { S.hist.undo = []; S.hist.redo = []; S.hist.docs = {}; }
  function histPush(qid, doc) {
    S.hist.undo.push(histSnap(qid, doc));
    if (S.hist.undo.length > HIST_MAX) S.hist.undo.shift();
    S.hist.redo = [];   // 新动作后，原先的「恢复」链作废（标准 undo/redo 语义）
  }
  function histApply(node) {
    S.drafts = JSON.parse(JSON.stringify(node.drafts || []));
    if (node.session) S.session = JSON.parse(JSON.stringify(node.session));
    try { storeDraft(); } catch (e) {}
  }
  async function histUndo() {
    if (!S.hist.undo.length) { UI.toast('没有可撤销的操作'); return; }
    const node = S.hist.undo.pop();
    // 当前状态压入 redo（带上被撤销动作的 qid/doc，供恢复时重建题库题）
    const curQid = node.qid || '';
    const curDoc = node.qid ? (S.hist.docs[node.qid] || node.doc) : null;
    const cur = histSnap(curQid, curDoc);
    S.hist.redo.push(cur);
    // 撤销入库：删掉刚入库的那道题
    if (node.qid) { try { await Store.Questions.remove(node.qid); } catch (e) {} }
    histApply(node);
    UI.toast('已撤销上一步', 1400);
    await render();
  }
  async function histRedo() {
    if (!S.hist.redo.length) { UI.toast('没有可恢复的操作'); return; }
    const node = S.hist.redo.pop();
    // 当前状态压回 undo
    const curQid = node.qid || '';
    const curDoc = node.qid ? (S.hist.docs[node.qid] || node.doc) : null;
    const cur = histSnap(curQid, curDoc);
    S.hist.undo.push(cur);
    // 恢复入库：把那道题按原 id 写回题库
    if (node.qid && node.doc) {
      try {
        const exists = await DB.get('questions', node.qid);
        if (!exists) await DB.put('questions', node.doc);
      } catch (e) {}
    }
    histApply(node);
    UI.toast('已恢复上一步', 1400);
    await render();
  }

  function syncStatusHtml() {
    const cs = window.CloudSync;
    if (!cs) return '<p class="muted">同步组件没加载</p>';
    if (localStorage.getItem('tiku.nosync') === '1') {
      return '<p class="small" style="color:var(--ink-3);line-height:1.7;margin:0 0 8px">' +
        '云同步已关闭：题库不再读写云数据库，<b>不消耗云资源</b>。<br>' +
        '手机和电脑之间改用下面「备份本机数据到电脑 / 从电脑恢复」「生成数据码」「导出 JSON」手动搬题。</p>';
    }
    if (!cs.originOk()) {
      return '<p class="small" style="color:var(--warn);line-height:1.7;margin:0 0 8px">' +
        '自动同步需要联网、并从线上地址打开题库（当前是从本地文件打开的，浏览器不允许跨域请求）。<br>' +
        '改用平时打开题库的那个线上链接即可自动同步。</p>';
    }
    const st = cs.status || {};
    const err = S.syncErr || '';
    const bridgeHint = (err && /桥接|超时|拦截/.test(err))
      ? '<br><span style="color:var(--warn)">桥接被拦了：请用手机自带浏览器（Safari / Chrome）打开，微信里打开的内置浏览器常拦跨站请求。</span>'
      : '';
    return '<p class="small" style="line-height:1.9;margin:0 0 8px">' +
      '设备：<b>' + esc(cs.deviceName()) + '</b>（' + esc(cs.deviceId()) + '）' +
      '<br>通道：' + (cs.sameOrigin ? '直连云端' : '经云桥中转') +
      (S.syncSize ? '<br>上传体积：' + S.syncSize + ' KB（不含配图）' : '') +
      (st.lastPush ? '<br>上次上传：' + esc(new Date(st.lastPush).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })) : '<br>本机还没成功上传过') +
      (st.lastPull ? '<br>上次拉取：' + esc(new Date(st.lastPull).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })) : '') +
      (S.syncMsg ? '<br>' + esc(S.syncMsg) : '') + bridgeHint + '</p>';
  }

  PAGES.jp = {
    tab: false,
    topbar() {
      const n = (S.cache.jpQs || []).length;
      const on = S.jpSel.on;
      const sel = Object.keys(S.jpSel.set).length;
      return backBtn() + '<div class="tb-title">讲评<div class="tb-sub">' +
          (on ? '批量选择 · 已选 ' + sel + ' 题' : n + ' 道待讲评') + '</div></div>' +
        (on ? '<button class="tb-btn text" data-act="jp:batch">退出</button>' : '') +
        (!on && n ? '<button class="tb-btn text" data-act="jp:batch">批量</button>' : '') +
        (!on && n ? '<button class="tb-btn text" data-act="jp:tags">' + (S.jpTags ? '隐藏标签' : '显示标签') + '</button>' : '') +
        (!on && n ? '<button class="tb-btn text" data-act="pack:open">生成包</button>' : '');
    },
    async load() {
      const ids = jpLoad();
      const qs = [];
      for (const id of ids) {
        const q = await DB.get('questions', id);
        if (q) qs.push(q);
      }
      if (qs.length !== ids.length) jpSave(qs.map(x => x.id));   // 清掉已删除的题
      S.cache.jpQs = qs;
    },
    html() {
      const qs = S.cache.jpQs || [];
      const last = S.jpLast
        ? '<div class="row between" style="margin:14px 4px 0"><span class="muted" style="font-size:12.5px">刚标了 ' + S.jpLast.ids.length + ' 道已讲评</span>' +
            '<button class="small" style="color:var(--brand);font-weight:600" data-act="jp:undone">↩ 撤回</button></div>'
        : '';
      if (!qs.length) {
        return '<section class="card">' +
          '<div class="empty"><b>还没有要讲评的题</b>在题库 / 全部题目里点题目卡下方的「讲评」按钮加入' +
          (S.jpLast ? '<br>上一批已讲评 ' + S.jpLast.ids.length + ' 道，点下面可以撤回' : '') + '</div>' +
          '<button class="btn primary block mt12" data-act="goto" data-to="bank">去题库选题</button>' +
          (S.jpLast ? '<button class="btn ghost block mt12" data-act="jp:undone">↩ 撤回上次讲评</button>' : '') +
        '</section>';
      }
      const batch = S.jpSel.on;
      const phone = isPhoneUi();
      /* 只统计「本来有图、但本机没有」的题：别的设备同步过来的（fromSync）或带原图（assetId）却没图形 */
      const noImg = qs.filter(function (q) { return !(q.images && q.images.length) && (q.fromSync || q.assetId); }).length;
      const hint = phone
        ? '<p class="muted" style="margin:2px 4px 10px">手机上只做「加题 / 移出讲评」；生成讲评包请到电脑上打开题库（会自动同步讲评单）。</p>'
        : (noImg
          ? '<p style="margin:2px 4px 10px;font-size:12.5px;line-height:1.6;color:#a15c00;background:#fff6e5;border-radius:10px;padding:8px 10px">' +
            '有 <b>' + noImg + '</b> 道讲评题在本机没有配图（配图不跟着云同步走，多半是手机上加的题）。生成讲评包前请先在「我的 → 立即同步一次」把电脑上的题目拉下来，否则这些题在讲评包里只有文字。</p>'
          : '');
      return hint + (batch
          ? '<p class="muted" style="margin:2px 4px 10px">勾选这一课已经讲完的题（可多选），点底部「标为已讲评」一次移出讲评单。</p>'
          : '') +
        qs.map(function (q) {
          return questionCard(q, {
            batch: batch, selSet: S.jpSel.set, selAct: 'jp:sel',
            clean: !batch && !S.jpTags,
            extraOps: '<button data-act="jp:cmp" data-id="' + q.id + '">同类对比</button>' +
              '<button class="del" data-act="jp:rm" data-id="' + q.id + '">移出讲评</button>'
          });
        }).join('') +
        (batch
          ? '<div class="bottombar">' +
              '<div class="bb-info">已选<br>' + Object.keys(S.jpSel.set).length + ' 题</div>' +
              '<button class="btn ghost sm" data-act="jp:all">' +
                (qs.length && qs.every(function (q) { return S.jpSel.set[q.id]; }) ? '取消全选' : '全选') + '</button>' +
              '<button class="btn primary sm" data-act="jp:markDone"' + (Object.keys(S.jpSel.set).length ? '' : ' disabled') + '>标为已讲评</button>' +
            '</div>'
          : '<div class="row between wrap" style="margin:16px 4px 0;gap:8px"><span class="muted" style="font-size:12.5px">共 ' + qs.length + ' 道待讲评</span>' +
              '<span class="row" style="gap:10px">' +
                '<button class="small" style="color:var(--ink-3)" data-act="jp:clear">清空讲评单</button>' +
              '</span></div>' + last);
    }
  };

  /* =========================================================
   * 首页
   * ======================================================= */

  PAGES.home = {
    tab: true,
    topbar() {
      return '<div class="tb-title">' + CONFIG.app.name + '<div class="tb-sub">拍照 → 识别 → 按考点归类</div></div>' +
        '<button class="tb-btn" data-act="goto" data-to="settings" aria-label="设置">' +
        '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/></svg></button>';
    },
    async load() {
      const [stats, recent, unitQs] = await Promise.all([
        Store.stats(),
        Store.Questions.list({}),
        Store.Questions.list({ subject: S.defaults.subject, grade: S.defaults.grade })
      ]);
      const units = {};
      unitQs.forEach(function (q) { qUnitsOf(q).forEach(function (u) { units[u] = (units[u] || 0) + 1; }); });
      S.cache.home = { stats: stats, recent: recent.slice(0, 4), total: recent.length, units: units };
      // 讲评单数量（首页卡片显示）
      S.cache.jpQs = [];
      for (const id of jpLoad()) {
        const q = await DB.get('questions', id);
        if (q) S.cache.jpQs.push(q);
      }
      // 未完成的导入草稿（确认页没入库就退出的）
      const dr = readDraftStore();
      S.cache.homeDraft = (dr && dr.drafts && dr.drafts.length) ? dr : null;
      S.cache.homeBaks = readDraftBaks();   // v1.44.0：草稿历史备份数
      // 每日计算（状态由配置 + 今天日期决定，每次进首页重建，代价极小）
      S.cache.dcalc = dcalcBuild();
      if (S.dcalc.tick && !document.getElementById('dcTime')) {
        clearInterval(S.dcalc.tick); S.dcalc.tick = null;
      }
    },
    html() {
      const d = S.cache.home || { stats: {}, recent: [], total: 0, units: {} };
      const s = d.stats;
      const empty = !d.total;

      // 教材目录（按当前默认教材统计各章节题量）
      const def = S.defaults;
      const cat = Catalog.get(def.subject, def.grade, def.term, def.version);
      const uc = d.units || {};
      const unitOrder = cat.filter(u => uc[u]).concat(Object.keys(uc).filter(u => cat.indexOf(u) < 0));
      const unitRows = unitOrder.map(function (u) {
        return '<div class="list-item" data-act="bank:unit" data-unit="' + esc(u) + '">' +
          '<div class="li-main"><div class="li-t">' + esc(u) + '</div></div>' +
          '<span class="li-n">' + uc[u] + ' 题</span>' + ARROW + '</div>';
      }).join('');

      let recentHtml = '';
      if (d.recent.length) {
        recentHtml = d.recent.map(function (q) {
          return '<div class="list-item" data-act="q:openPoint" data-id="' + q.pointId + '">' +
            '<div class="li-main"><div class="li-t">' + esc(Util.cut(q.text, 24)) + '</div>' +
            '<div class="li-s">' + esc(q.pointName || '未分类') + ' · ' + Util.relTime(q.createdAt) + '</div></div>' +
            ARROW + '</div>';
        }).join('');
      } else {
        recentHtml = '<div class="empty small" style="padding:20px 0">还没有题目</div>';
      }

      return '' +
        '<section class="hero">' +
          '<div class="h1">把错题，变成分数</div>' +
          '<div class="h2">拍一张练习册，自动按解题思路归类</div>' +
          heroStats(s) +
        '</section>' +

        (S.cache.homeDraft
          ? '<section class="card" style="border-left:3px solid var(--brand)">' +
              '<div class="row between"><div>' +
                '<div style="font-weight:700;font-size:14.5px">有未完成的导入草稿 · ' + S.cache.homeDraft.drafts.length + ' 题</div>' +
                '<p class="muted" style="margin-top:2px">保存于 ' + draftTimeStr(S.cache.homeDraft.savedAt) +
                  (S.cache.homeDraft.unit ? ' · ' + esc(S.cache.homeDraft.unit) : '') + '</p>' +
              '</div></div>' +
              '<div class="row mt12" style="gap:8px">' +
                '<button class="btn primary grow sm" data-act="draft:restore">恢复继续入库</button>' +
                '<button class="btn danger-soft grow sm" data-act="draft:discard">丢弃</button>' +
              '</div>' +
            '</section>'
          : '') +

        /* v1.44.0：导入覆盖/误丢弃后找回（有历史备份才显示） */
        ((S.cache.homeBaks || []).length
          ? '<button class="btn ghost block sm" data-act="draft:baks" style="margin-top:-2px">🗂 找回更早的草稿（' +
            S.cache.homeBaks.length + ' 份备份）</button>'
          : '') +

        '<div class="quick">' +
          '<button data-act="cap:start">' +
            '<span class="q-ico"><svg viewBox="0 0 24 24"><path d="M4 8.5h3l1.6-2.2h6.8L17 8.5h3v10H4z"/><circle cx="12" cy="13.2" r="3.2"/></svg></span>' +
            '<span class="q-t">拍照录题</span><span class="q-d">支持连拍多张</span></button>' +
          '<button data-act="cap:manual">' +
            '<span class="q-ico"><svg viewBox="0 0 24 24"><path d="M5 4.5h9l4 4v11H5z"/><path d="M14 4.5v4h4"/><path d="M8.5 13h6M8.5 16h4"/></svg></span>' +
            '<span class="q-t">手动录题</span><span class="q-d">粘贴文字也能归类</span></button>' +
          '<button data-act="doc:pick">' +
            '<span class="q-ico"><svg viewBox="0 0 24 24"><path d="M6 2.5h8l4 4v15H6z"/><path d="M14 2.5v4h4"/><path d="M9 12h6M9 15.5h6M9 8.5h2"/></svg></span>' +
            '<span class="q-t">导入文件</span><span class="q-d">PDF / Word 一字不差</span></button>' +
          '<button data-act="ot:start">' +
            '<span class="q-ico"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2"/><path d="M13 9h5M13 12h5M5 16l4-4 3 3 3-3 4 4"/></svg></span>' +
            '<span class="q-t">图转文字</span><span class="q-d">先解析后入库·保留图形</span></button>' +
        '</div>' +

        dcalcCardHtml() +

        '<section class="card">' +
          '<div class="card-h"><h3>讲评' + ((S.cache.jpQs || []).length ? ' · ' + S.cache.jpQs.length + ' 题待讲评' : '') + '</h3></div>' +
          ((S.cache.jpQs || []).length
            ? '<p class="muted" style="margin-bottom:8px">课上点开题目「同类对比」，调出同考点 / 同题型的题并排分析。</p>' +
              '<button class="btn primary block" data-act="goto" data-to="jp">去讲评</button>'
            : '<p class="muted" style="margin-bottom:8px">把明天要讲的题加入讲评单，课上直接调出同题型题对比分析。</p>') +
        '</section>' +

        '<section class="card">' +
          '<div class="card-h"><h3>教材目录</h3>' +
            '<button class="small" style="color:var(--brand);font-weight:600" data-act="book:switch">' +
              esc(def.subject + ' · ' + def.grade + def.term + ' · ' + def.version) + ' ✎</button></div>' +
          (unitRows ||
            '<div class="empty small" style="padding:14px 0">' +
              esc(cat.slice(0, 4).join(' · ')) + '…<br>拍照录题时选择章节，这里就会按目录汇总</div>') +
        '</section>' +

        (s.needsConfirm
          ? '<section class="card" style="border-left:3px solid var(--warn)" data-act="bank:confirmList">' +
              '<div class="row between"><div>' +
                '<div style="font-weight:700;font-size:14.5px">' + s.needsConfirm + ' 道题待确认考点</div>' +
                '<p class="muted" style="margin-top:2px">系统自动配的考点，核对一下就干净了</p>' +
              '</div>' + ARROW + '</div></section>'
          : '') +

        (empty
          ? '<section class="card"><h3 style="font-size:15px;margin-bottom:6px">先看看效果？</h3>' +
              '<p class="muted">载入 13 道苏教版五上新教材示例练习（含考点与解析），或直接拍照录题。</p>' +
              '<button class="btn soft block mt12" data-act="data:seed">载入示例（苏教版五上新教材练习）</button></section>'
          : '') +

        '<section class="card">' +
          '<div class="card-h"><h3>最近添加</h3>' +
            '<button class="small" style="color:var(--brand);font-weight:600" data-act="goto" data-to="bank">全部 ›</button></div>' +
          recentHtml +
        '</section>' +

        '<section class="card flat" style="background:#fff">' +
          '<p class="muted" style="line-height:1.7">小提示：拍照时让题面填满画面、避免阴影；同一页有多道题也能自动按题号切开。识别不准时可在确认页逐题修改。</p>' +
        '</section>';
    }
  };

  /* =========================================================
   * 拍照页
   * ======================================================= */
  PAGES.capture = {
    tab: false,
    topbar() {
      const n = S.session ? S.session.images.length : 0;
      return backBtn() + '<div class="tb-title">拍照录题' +
        (n ? '<div class="tb-sub">已选 ' + n + ' 张</div>' : '') + '</div>' +
        '<button class="tb-btn text" data-act="cap:pick">相册</button>';
    },
    html() {
      const imgs = S.session ? S.session.images : [];
      const maxSide = (CONFIG.image && CONFIG.image.maxSide) || 2000;

      let grid = imgs.map(function (im, i) {
        return '<div class="shot">' +
          '<div class="img-wrap"><span class="idx">' + (i + 1) + '</span>' +
            '<img src="' + im.url + '" alt="第' + (i + 1) + '张">' +
          '</div>' +
          '<div class="shot-ops">' +
            '<button data-act="cap:rotate" data-i="' + i + '">旋转</button>' +
            '<button data-act="cap:crop" data-i="' + i + '">裁剪</button>' +
            '<button data-act="cap:retake" data-i="' + i + '">重拍</button>' +
            '<button data-act="cap:del" data-i="' + i + '">删除</button>' +
          '</div>' +
        '</div>';
      }).join('');

      if (imgs.length < 9) {
        grid += '<button class="add-tile" data-act="cap:add">' +
          '<span class="plus">＋</span><span>继续添加</span></button>';
      }

      return '' +
        '<div class="card flat" style="background:#fff;margin-top:8px">' +
          '<div class="row wrap" style="gap:6px;align-items:flex-start">' +
            '<span class="chip brand">拍照建议</span>' +
            '<p class="muted" style="flex:1;min-width:180px;line-height:1.6">一次拍一道大题或一页，正对题面、光线均匀、字面尽量大。整页小字也能识别（自动放大处理），但单题拍摄最准。上传前会压缩到长边 ' + maxSide + 'px。</p>' +
          '</div>' +
        '</div>' +
        (imgs.length
          ? '<div class="shots">' + grid + '</div>'
          : '<div class="add-tile" style="aspect-ratio:auto;padding:44px 16px;margin-top:8px" data-act="cap:add">' +
              '<span class="plus">＋</span><span style="font-weight:700;color:var(--ink-2);font-size:14px">拍照 / 从相册选择</span>' +
              '<span style="font-size:12px">支持一次选多张</span></div>') +
        (imgs.length
          ? '<button class="btn ghost block mt12" data-act="cap:manual">没有拍照？粘贴文字录入</button>'
          : '<p class="muted" style="text-align:center;margin-top:14px">识别后可逐题核对、拆分、改考点</p>') +
        '<div class="bottombar">' +
          '<button class="btn ghost" data-act="cap:add">＋ 添加</button>' +
          '<button class="btn primary grow" data-act="cap:run"' + (imgs.length ? '' : ' disabled') + '>' +
            (imgs.length ? '开始识别 · ' + imgs.length + ' 张' : '请先选择图片') + '</button>' +
        '</div>';
    }
  };

  /* =========================================================
   * 裁剪页
   * ======================================================= */
  PAGES.crop = {
    tab: false,
    topbar() {
      return '<button class="tb-btn text" data-act="back">取消</button>' +
        '<div class="tb-title" style="text-align:center">裁剪</div>' +
        '<button class="tb-btn text" data-act="crop:apply">完成</button>';
    },
    html() {
      const im = S.session && S.session.images[S.params.index];
      if (!im) return '<div class="empty">图片不存在</div>';
      return '<p class="muted" style="text-align:center;margin:10px 0 2px">拖动白框选择题目区域</p>' +
        '<div class="crop-stage" id="cropStage">' +
          '<img id="cropImg" src="' + im.url + '" alt="裁剪预览">' +
          '<div class="crop-box" id="cropBox">' +
            '<span class="h nw" data-h="nw"></span><span class="h ne" data-h="ne"></span>' +
            '<span class="h sw" data-h="sw"></span><span class="h se" data-h="se"></span>' +
          '</div>' +
        '</div>' +
        '<div class="row mt16" style="gap:10px">' +
          '<button class="btn ghost grow" data-act="crop:rotate">旋转 90°</button>' +
          '<button class="btn ghost grow" data-act="crop:reset">重置选框</button>' +
        '</div>';
    },
    after() {
      const stage = document.getElementById('cropStage');
      const img = document.getElementById('cropImg');
      const box = document.getElementById('cropBox');
      if (!stage || !img || !box) return;

      function init() {
        const w = img.clientWidth, h = img.clientHeight;
        stage.style.width = w + 'px';
        stage.style.height = h + 'px';
        box.style.left = Math.round(w * 0.04) + 'px';
        box.style.top = Math.round(h * 0.04) + 'px';
        box.style.width = Math.round(w * 0.92) + 'px';
        box.style.height = Math.round(h * 0.92) + 'px';
      }
      if (img.complete) init(); else img.onload = init;

      let mode = null, startX = 0, startY = 0, startRect = null;

      function rect() {
        return {
          left: parseFloat(box.style.left || 0),
          top: parseFloat(box.style.top || 0),
          width: parseFloat(box.style.width || 0),
          height: parseFloat(box.style.height || 0)
        };
      }

      box.addEventListener('pointerdown', function (e) {
        e.preventDefault();
        box.setPointerCapture(e.pointerId);
        const handle = e.target.dataset ? e.target.dataset.h : null;
        mode = handle || 'move';
        startX = e.clientX; startY = e.clientY;
        startRect = rect();
      });

      box.addEventListener('pointermove', function (e) {
        if (!mode) return;
        const dx = e.clientX - startX, dy = e.clientY - startY;
        const W = img.clientWidth, H = img.clientHeight;
        const r = Object.assign({}, startRect);
        const MIN = 48;
        if (mode === 'move') {
          r.left = Util.clamp(startRect.left + dx, 0, W - startRect.width);
          r.top = Util.clamp(startRect.top + dy, 0, H - startRect.height);
        } else {
          if (mode.indexOf('w') >= 0) {
            const nl = Util.clamp(startRect.left + dx, 0, startRect.left + startRect.width - MIN);
            r.width = startRect.width + (startRect.left - nl); r.left = nl;
          }
          if (mode.indexOf('e') >= 0) {
            r.width = Util.clamp(startRect.width + dx, MIN, W - startRect.left);
          }
          if (mode.indexOf('n') >= 0) {
            const nt = Util.clamp(startRect.top + dy, 0, startRect.top + startRect.height - MIN);
            r.height = startRect.height + (startRect.top - nt); r.top = nt;
          }
          if (mode.indexOf('s') >= 0) {
            r.height = Util.clamp(startRect.height + dy, MIN, H - startRect.top);
          }
        }
        box.style.left = r.left + 'px';
        box.style.top = r.top + 'px';
        box.style.width = r.width + 'px';
        box.style.height = r.height + 'px';
      });

      function end(e) {
        if (mode) { try { box.releasePointerCapture(e.pointerId); } catch (err) {} }
        mode = null;
      }
      box.addEventListener('pointerup', end);
      box.addEventListener('pointercancel', end);

      // 供 apply 使用
      S._crop = { rect: rect, img: img };
    }
  };

  /* =========================================================
   * 确认页（OCR 进度 + 题目卡片）
   * ======================================================= */
  PAGES.confirm = {
    tab: false,
    topbar() {
      const stage = S.session && S.session.stage;
      return backBtn() + '<div class="tb-title">' + (stage === 'ocr' ? '正在识别' : '确认题目') +
        '<div class="tb-sub">' + (S.drafts.length ? S.drafts.length + ' 道题' : '请稍候') + '</div></div>' +
        (stage === 'ocr' ? '' : '<button class="tb-btn text" data-act="confirm:add">加一题</button>');
    },
    html() {
      const s = S.session;
      if (!s) return '<div class="empty">没有待确认的内容</div>';
      // v1.23.0：考点已经在某个单元上（如「复式统计图表·第2单元」）→ 复习单元直接填好，不再「待选」
      if (isReviewUnit(s.unit)) autoFillReviewUnits(S.drafts, s);

      const scan = '<div class="scan-list" id="scanList">' +
        s.images.map(scanItemHtml).join('') + '</div>';

      if (s.stage === 'ocr') {
        return scan +
          '<section class="card" style="text-align:center;padding:28px 16px">' +
            '<p style="font-weight:700;font-size:15px" id="ocrTip">正在识别文字…</p>' +
            '<p class="muted mt8" id="ocrSub">首次使用会下载中文识别模型（约 15MB），请保持网络</p>' +
            '<div class="bar mt16"><i id="ocrBar" style="width:8%"></i></div>' +
          '</section>' +
          '<button class="btn ghost block mt12" data-act="confirm:cancel">取消识别</button>';
      }

      const subjOpts = CONFIG.subjects.map(function (x) {
        return '<option value="' + x + '"' + (s.subject === x ? ' selected' : '') + '>' + x + '</option>';
      }).join('');
      const gradeOpts = CONFIG.grades.map(function (x) {
        return '<option value="' + x + '"' + (s.grade === x ? ' selected' : '') + '>' + x + '</option>';
      }).join('');

      // 教材章节（按当前教材目录 + 教师自定义），题目入库时会带上 unit 字段
      const cat = Catalog.get(s.subject, s.grade, S.defaults.term, S.defaults.version);
      const unitChips = '<div class="chips">' + cat.map(function (u) {
        return '<button class="tag' + (s.unit === u ? ' active' : '') + '" data-act="confirm:unit" data-v="' + esc(u) + '">' + esc(u) + '</button>';
      }).join('') +
        '<button class="tag" data-act="confirm:addUnit">＋ 新增章节</button>' +
        '</div>';

      // 课时（选填）：先用练习选的章节；复习章节按「是哪个单元的复习」列（v1.19.0）；没选章节就按考点自带的单元列
      let lessonChips;
      const draftUnitGuess = function () {
        for (let gi = 0; gi < S.drafts.length; gi++) {
          const u = lessonUnitOfDraft(S.drafts[gi], s);
          if (u) return u;
        }
        return '';
      };
      let guessUnit;
      if (isReviewUnit(s.unit)) {
        // 复习章节自己的课时没意义：先看各题选的「复习自哪个单元」，再按考点带的单元
        guessUnit = (function () {
          for (let gi = 0; gi < S.drafts.length; gi++) {
            const ru = draftReviewUnits(S.drafts[gi])[0];
            if (ru) return ru;
          }
          for (let gi = 0; gi < S.drafts.length; gi++) {
            const dd = S.drafts[gi];
            const nm = dd.point || (dd.points && dd.points[0] && dd.points[0].name) || '';
            const u = unitSuffixToUnit(nm, s.subject, s.grade) ||
              (dd.points && dd.points[0] && dd.points[0].units && dd.points[0].units[0]) || '';
            if (u) return u;
          }
          return '';
        })();
      } else guessUnit = s.unit || draftUnitGuess();
      // 复习章节（v1.22.0）：不给整批绑一个单元，改成每道题各自选（可多选）；这里只留一个批量入口
      let reviewHtml = '';
      if (isReviewUnit(s.unit)) {
        const noPick = S.drafts.filter(function (d) { return !draftReviewUnits(d).length; }).length;
        const noLesson = S.drafts.filter(function (d) { return !draftHasLesson(d); }).length;
        reviewHtml = '<div class="field mt8" style="margin-bottom:0"><label>复习题归到哪个单元？</label>' +
          '<p class="muted" style="font-size:12.5px;margin-bottom:6px">题库里的考点带了「·第N单元」就自动填好（如「复式统计图表·第2单元」→ 第2单元），不用再点；要改就在题卡上点 🔁。' +
            (noPick ? '还有 <b>' + noPick + '</b> 道没选。' : (S.drafts.length ? '全部题都选好了。' : '')) + '</p>' +
          '<button class="btn ghost block" data-act="confirm:reviewAll">批量指定复习单元' +
            (noPick ? '（' + noPick + ' 题未选）' : '') + '</button>' +
          '<button class="btn ghost block mt8" data-act="confirm:lessonAll">批量设课时（可多选）' +
            (noLesson ? '（' + noLesson + ' 题未设）' : '') + '</button></div>';
      }
      if (!guessUnit) {
        lessonChips = '<p class="muted" style="font-size:12px;margin-top:6px">还没选章节，也没有考点带单元：课时可以先在上面框里直接写（如「第2课时」）；题卡的考点选好单元后，这里会自动列出该单元的课时。</p>';
      } else {
        const knownLs = lessonChoices(guessUnit, s.subject, s.grade);
        const fromPoint = !s.unit ? '<p class="muted" style="font-size:12px;margin-top:2px">按考点所属单元「' + esc(guessUnit) + '」列课时</p>' : '';
        lessonChips = fromPoint + (knownLs.length
          ? '<div class="chips mt8">' + knownLs.map(function (L) {
              return '<button class="tag' + (s.lesson === L ? ' active' : '') + '" data-act="confirm:lesson" data-v="' + esc(L) + '">' + esc(L) + '</button>';
            }).join('') + '</div>'
          : '<p class="muted" style="font-size:12px;margin-top:6px">「' + esc(guessUnit) + '」还没配课时——在上面框里直接写课时名即可；也可以在题卡课时标签里点一下新建，或去「我的 → 设置 → 每单元的课时」配好。</p>');
      }

      // 红笔答案检测：红字一般就是这道题的答案，已按位置填到对应题答案框（手写识别仅供参考）
      const redLines = [];
      (s.images || []).forEach(function (im) {
        if (im.redAns && im.redAns.found && im.redAns.text) redLines.push(im.redAns.text);
      });
      const redFilled = S.drafts.filter(function (d) { return d.answerFromRed; }).length;
      const redCard = redLines.length
        ? '<section class="card" style="border-left:3px solid #e5484d;margin-bottom:10px">' +
            '<div class="card-h"><h3>🔍 识别到红笔标记</h3>' +
              '<button class="small" style="color:var(--brand);font-weight:600" data-act="confirm:copyRed">复制</button></div>' +
            '<p class="small muted">' + (redFilled
              ? '已按位置把最可能的红笔答案填到 <b>' + redFilled + ' 道题</b>的答案框（带「✍ 红笔」标记），请逐题核对修改；没填的题就是没识别出来，直接手填即可。'
              : '一般红笔写的是答案，但这次没对上具体题目（手写识别仅供参考），请核对后填到各题的答案框：') + '</p>' +
            (redFilled ? '' : '<p style="white-space:pre-wrap;font-size:14px;font-weight:600;color:#b3261e;margin-top:6px">' + esc(redLines.join('\n')) + '</p>') +
          '</section>'
        : '';

      // 文档答案表（v1.25.2）：已按题号填进各题答案框；只有对不上的才在这里列出来
      const docFilled = S.drafts.filter(function (d) { return d.answerFromDoc; }).length;
      const docLeft = S.docAnsLeft || [];
      const docAnsCard = docFilled
        ? '<p class="small" style="color:var(--ink-3);margin:-2px 0 10px">📋 文档答案表已按题号填到各题答案框（共 <b>' + docFilled +
            '</b> 题，带「📋 文档答案」标记），请逐题核对；不对的题点答案框直接改。</p>'
        : '';
      const docLeftCard = docLeft.length
        ? '<details class="card flat" style="margin-bottom:10px;padding:10px 12px">' +
            '<summary class="small" style="color:var(--ink-2);cursor:pointer">⚠ 有 ' + docLeft.length +
              ' 条答案没对上题号（点开看，可复制后手填）</summary>' +
            '<div class="row" style="gap:8px;margin-top:8px"><button class="small" style="color:var(--brand);font-weight:600" data-act="confirm:copyDocLeft">复制</button></div>' +
            '<p style="white-space:pre-wrap;font-size:13px;color:var(--ink-2);margin-top:6px">' +
              esc(docLeft.map(function (x) { return x.no + '. ' + x.ans; }).join('\n')) + '</p>' +
          '</details>'
        : '';

      // 查重提示（v1.25.1）：部分题题库里已有 → 顶部提示，可一键移除
      // v1.36.0：下面直接左右对比「本次练习 vs 题库已有」的题干 + 配图，看完再决定移除还是保留
      const dupN = S.dupNote ? S.dupNote.n : S.drafts.filter(function (d) { return d.dup; }).length;
      const dupItems = S.drafts.map(function (d, i) { return { d: d, i: i }; }).filter(function (x) { return x.d.dup && x.d.dupRef; });
      const cmpImgs = function (srcs) {
        return (srcs || []).length
          ? '<div class="dimg-list single" style="margin-top:6px">' + srcs.map(function (src) {
              return '<div class="dimg-item" style="max-height:180px;overflow:hidden"><img src="' + src + '" alt="题目配图" loading="lazy"></div>';
            }).join('') + '</div>'
          : '';
      };
      const dupCmpHtml = dupItems.map(function (x) {
        const d = x.d, r = d.dupRef;
        const dText = [d.text].concat(d.subs || []).join('\n').trim();
        return '<div class="dup-cmp">' +
          '<div class="dup-cmp-col"><div class="dup-cmp-h">本次练习 · 第 ' + esc(d.no || (x.i + 1)) + ' 题</div>' +
            '<p class="small" style="white-space:pre-wrap;margin:4px 0 0">' + esc(dText) + '</p>' + cmpImgs(d.images) +
          '</div>' +
          '<div class="dup-cmp-col"><div class="dup-cmp-h" style="color:var(--ink-2)">题库已有' + (r.batch ? ' · ' + esc(r.batch) : '') + '</div>' +
            '<p class="small" style="white-space:pre-wrap;margin:4px 0 0">' + esc(String(r.text || '').trim()) + '</p>' +
            (cmpImgs(r.images) || '<p class="muted small" style="margin:6px 0 0">（这道题没存配图）</p>') +
          '</div></div>';
      }).join('');
      const dupCard = dupN
        ? '<section class="card flat" style="background:var(--warn-soft);border-color:#ffe3b8;margin-bottom:10px">' +
            '<p class="small" style="color:#8a5300;margin:0 0 8px">⚠ 这 ' + S.drafts.length + ' 道题里，有 <b>' + dupN +
              ' 道</b>题库里已经有了（题干完全一样），入库会变成重复题。下面是对比（左＝本次，右＝题库），看完再决定：</p>' +
            (dupItems.length <= 3
              ? dupCmpHtml
              : '<details><summary class="small" style="color:#8a5300;cursor:pointer">点开对比这 ' + dupN + ' 道题（题干 + 配图）</summary>' + dupCmpHtml + '</details>') +
            '<div class="row" style="gap:8px;margin-top:8px">' +
              '<button class="btn soft sm grow" data-act="confirm:dropDup">移除这 ' + dupN + ' 道</button>' +
              '<button class="btn ghost sm grow" data-act="confirm:keepDup">都保留</button>' +
            '</div></section>'
        : '';

      /* v1.45.0：按「本批导入 / 之前的草稿」分组显示——新导入的在前，各自用自己的练习信息 */
      const curBid = s.batchId;
      const freshN = S.drafts.filter(function (x) { return x.batchId && x.batchId === curBid; }).length;
      const oldN = S.drafts.length - freshN;
      const metaBrief = function (m) {
        return [m.batchName, m.unit, m.lesson, m.practiceType, m.pageNo ? ('P' + m.pageNo) : '']
          .filter(Boolean).join(' · ');
      };
      const groupHead = function (title, sub) {
        return '<div class="dgroup"><b>' + title + '</b><span>' + sub + '</span></div>';
      };

      let cards = S.drafts.map(function (d, i) {
        let head = '';
        if (freshN && oldN) {
          if (i === 0) head = groupHead('本次导入 · ' + freshN + ' 题', '用上面填的章节 / 课时 / 练习信息');
          else if (i === freshN) {
            const firstOld = S.drafts[i];
            const mb = metaBrief(draftMetaOf(firstOld));
            head = groupHead('之前未入库的草稿 · ' + oldN + ' 题', '保留原来的练习信息，不受上面影响' + (mb ? '（' + esc(mb) + '）' : ''));
          }
        }
        const dm = draftMetaOf(d);
        const chipPoint = d.aiPending
          ? '<span class="chip gray">AI 归类中…</span>'
          : '<span class="chip brand tap" data-act="draft:point" data-i="' + i + '">' + esc(d.point || '选择考点') + ' ›</span>';
        const chipWarn = (!d.aiPending && d.needsConfirm)
          ? (d.point && d.point !== '未分类'
              ? '<span class="chip warn tap" data-act="draft:pointOk" data-i="' + i + '" title="点一下＝这个考点没问题，确认掉">待确认 ✓</span>'
              : '<span class="chip warn">待确认</span>')
          : '';
        const chipRed = (d.answerFromRed ? '<span class="chip gray">✍ 红笔</span>' : '') +
          (d.answerFromDoc ? '<span class="chip gray">📋 文档答案</span>' : '');
        // 复习章节（v1.22.0）：每道题显示/选择自己复习自哪个单元，可多选
        const rvUs = draftReviewUnits(d);
        const chipReview = isReviewUnit(dm.unit)
          ? '<span class="chip ' + (rvUs.length ? 'brand' : 'warn') + ' tap" data-act="draft:review" data-i="' + i + '" title="点击选这道题是哪些单元的复习（可多选）">🔁 ' +
            (rvUs.length ? esc(draftReviewLabel(d)) + (d.reviewAuto ? '（按考点）' : '') : '复习单元待选') + '</span>'
          : '';
        // 课时（v1.18.0）：点一下就按这道题（或整批）的单元列课时，没单元就按关键字新建
        // v1.23.0：复习章节里一张题可以同时挂多个课时
        let lessonText = '';
        if (isReviewUnit(dm.unit)) {
          const ls = [];
          draftLessonUnits(d, s).forEach(function (u) {
            draftLessonsOf(d, u).forEach(function (L) { if (ls.indexOf(L) < 0) ls.push(L); });
          });
          lessonText = ls.length ? (ls.length === 1 ? ls[0] : ls[0] + ' 等 ' + ls.length + ' 个课时') : '';
        } else lessonText = d.lesson || dm.lesson || '';
        const chipLesson = '<span class="chip gray tap" data-act="draft:lesson" data-i="' + i + '" title="点击选课时">⏱ ' +
          (lessonText ? esc(lessonText) : '<span style="color:var(--warn)">课时待确认</span>') + '</span>';
        const body = [d.text].concat(d.subs || [], d.options || []).join('\n');
        return head + '<article class="qcard' + (d.needsConfirm && !d.aiPending ? ' needs' : '') + '">' +
          '<div class="qcard-h">' +
            '<span class="qno">' + (d.no || (i + 1)) + '</span>' + chipPoint + chipReview + chipWarn + chipRed + chipLesson +
            '<span class="chip gray tap" data-act="draft:type" data-i="' + i + '" title="点击改题型">' + esc(d.type) + '</span>' +
            '<span class="chip gray tap" data-act="draft:diff" data-i="' + i + '" title="点击改难度">难度 ' + esc(d.difficulty) + '</span>' +
          '</div>' +
          (S.inlineEdit === i
            ? '<div class="inline-edit"><textarea class="textarea" id="ieText" data-kb="1" style="min-height:120px">' + esc(body) + '</textarea>' +
                '<div class="row mt8" style="gap:8px">' +
                  '<button class="btn ghost grow" data-act="draft:inlineCancel">取消</button>' +
                  '<button class="btn primary grow" data-act="draft:inlineSave" data-i="' + i + '">完成</button>' +
                '</div></div>'
            : '<p class="qtext tap" data-act="draft:inlineEdit" data-i="' + i + '" title="点一下直接改题干">' + esc(body) + '</p>') +
          '<div class="field mt8" style="margin-bottom:0"><label>答案（选填' + (d.answerFromRed ? ' · 红笔识别，请核对' : '') + (d.answerFromDoc ? ' · 文档答案表，请核对' : '') + '）</label>' +
            (isChoiceType(d.type) ? choicePickHtml(d.answer, 'draft:ansPick', ' data-i="' + i + '"', 'ansPick' + i) : '') +
            (isJudgeType(d.type) ? judgePickHtml(d.answer, 'draft:judgePick', ' data-i="' + i + '"', 'judgePick' + i) : '') +
            '<input class="input" data-draft-ans="' + i + '" data-kb="1" value="' + esc(d.answer || '') + '" placeholder="可留空，入库后随时补"></div>' +
          (isJudgeType(d.type)
            ? '<div class="field mt8 judge-reason" id="judgeReason' + i + '"' + (judgeNorm(d.answer) === '×' ? '' : ' style="display:none"') + '>' +
                '<label>错误原因（选填，判 × 时给学生的说明）</label>' +
                '<textarea class="textarea" data-draft-wrong="' + i + '" data-kb="1" style="min-height:60px" placeholder="这题为什么错，可留空">' + esc(d.wrongReason || '') + '</textarea></div>'
            : '') +
          (d.images && d.images.length
            ? imgGridHtml(d.images, { del: 'draft:rimg', i: i, draft: i }) +
              '<p class="muted" style="font-size:12px;margin-top:4px">↑ 题目图形（点图放大可构图，点 ✕ 移除，点「配图」可换图）</p>'
            : '') +
          (S.solEdit === i
            ? solEditBox('', 'seSol', d.solution, 'draft:solClear', 'draft:solSave', 'draft:solCancel', ' data-i="' + i + '"')
            : (d.solution
              ? '<div class="solution-box tap" data-act="draft:solEdit" data-i="' + i + '" title="点一下直接改思路"><b>解题思路</b>' + esc(d.solution) + '</div>'
              : '<div class="sol-row" style="margin-left:12px;margin-right:12px"><button class="sol-chip add" data-act="draft:solEdit" data-i="' + i + '">＋ 可添加解题思路</button></div>')) +
          '<div class="qops">' +
            '<button data-act="draft:saveOne" data-i="' + i + '">✓ 保存并入库</button>' +
            '<button data-act="draft:edit" data-i="' + i + '">编辑</button>' +
            ((S.session.imgPool && S.session.imgPool.length)
              ? '<button data-act="draft:imgs" data-i="' + i + '">配图</button>' : '') +
            '<button data-act="draft:split" data-i="' + i + '">拆分</button>' +
            (i > 0 ? '<button data-act="draft:merge" data-i="' + i + '">合并到上一题</button>' : '') +
            '<button class="del" data-act="draft:del" data-i="' + i + '">删除</button>' +
            /* v1.61.0：通用撤销/恢复——替换原「撤销上一题入库」，覆盖本页所有改动。两按钮常驻，无可撤销/恢复时置灰。 */
            '<button class="undo" data-act="hist:undo"' + (S.hist.undo.length ? '' : ' disabled') + ' title="撤销上一步（编辑/删除/拆分/配图/入库等）">↶ 撤销</button>' +
            '<button class="undo" data-act="hist:redo"' + (S.hist.redo.length ? '' : ' disabled') + ' title="恢复上一步">↷ 恢复</button>' +
          '</div>' +
        '</article>';
      }).join('');

      if (!S.drafts.length) {
        cards = '<div class="empty"><b>没有切出题目</b>识别结果可能是空白，点“加一题”手动录入，或返回重拍。</div>';
      }

      return '' +
        '<div class="row" style="gap:8px;margin-bottom:10px">' +
          '<select class="select" data-change="confirm:subject" style="flex:1">' + subjOpts + '</select>' +
          '<select class="select" data-change="confirm:grade" style="flex:1">' + gradeOpts + '</select>' +
        '</div>' +
        redCard +
        docAnsCard +
        docLeftCard +
        dupCard +
        '<section class="card">' +
          (oldN
            ? '<p class="small" style="color:var(--brand);background:var(--brand-soft,#eef6ff);border-radius:8px;padding:8px 10px;margin:0 0 10px;line-height:1.6">' +
                '本次导入 ' + freshN + ' 题单独用下面这套信息；之前未入库的 ' + oldN + ' 道草稿保留原来的章节 / 课时 / 练习信息，不会被改掉。' +
              '</p>'
            : '') +
          '<div class="card-h"><h3>' + (oldN ? '本次导入的练习信息' : '归入章节') + '</h3>' +
            '<span class="row" style="gap:10px">' +
              '<span class="muted" id="unitPicked">' + esc(s.unit || '未选择') + '</span>' +
              '<button class="small" style="color:var(--brand);font-weight:600" data-act="confirm:unitMgr">删除章节</button>' +
            '</span></div>' +
          unitChips +
          reviewHtml +
          '<div class="field mt8"><label>课时（选填，该单元下会按课时归类考点）</label>' +
            '<input class="input" id="batchLesson" placeholder="如：第3课时" value="' + esc(s.lesson || '') + '">' +
          '</div>' +
          lessonChips +
          '<div class="field mt8"><label>作业时间</label>' +
            '<input class="input" id="batchDate" type="date" value="' + esc(s.batchDate || todayStr()) + '">' +
          '</div>' +
          '<div class="field"><label>练习名称</label>' +
            '<input class="input" id="batchName" placeholder="如：数学练习册P23" value="' + esc(s.batchName || '') + '">' +
          '</div>' +
          '<div class="field"><label>练习类型（选填，题库按它筛题）</label><div class="chips wrapv">' +
            PracticeTypes.list().map(function (t) {
              return '<button class="tag' + (s.practiceType === t ? ' active' : '') + '" data-act="confirm:ptype" data-v="' + esc(t) + '">' + esc(t) + '</button>';
            }).join('') +
            '<button class="tag' + (!s.practiceType ? ' active' : '') + '" data-act="confirm:ptype" data-v="">不标注</button>' +
          '</div></div>' +
          '<div class="field"><label>页码（选填，如 P23 就填 23）</label>' +
            '<input class="input" id="batchPage" inputmode="numeric" placeholder="如：23" value="' + esc(s.pageNo || '') + '">' +
          '</div>' +
        '</section>' +
        (S.aiFallback
          ? '<div class="card flat" style="background:var(--warn-soft);border-color:#ffe3b8;margin-bottom:10px">' +
              '<p class="small" style="color:#8a5300">未启用大模型，已用本地规则归类（' + esc(S.aiFallback) + '）。可在“我的 → 设置”里填入 API Key 提升准确率。</p></div>'
          : '') +
        scan +
        '<div id="draftList">' + cards + '</div>' +
        '<div class="bottombar">' +
          '<div class="bb-info">' + S.drafts.length + ' 题<br>待确认 ' + S.drafts.filter(function (d) { return d.needsConfirm && !d.aiPending; }).length + '</div>' +
          '<button class="btn primary grow" data-act="confirm:save"' + (S.drafts.length ? '' : ' disabled') + '>确认入库</button>' +
        '</div>';
    },
    after() {
      // 答案填写框（选填）：输入即写回草稿
      document.querySelectorAll('[data-draft-ans]').forEach(function (el) {
        // v1.61.0：一次聚焦只记一条历史（逐字输入不刷屏撤销栈）
        el.addEventListener('focus', function () { el._histPushed = false; });
        el.addEventListener('input', function () {
          const d = S.drafts[+el.dataset.draftAns];
          if (d) {
            if (!el._histPushed) { histPush(); el._histPushed = true; }
            d.answer = el.value;
            // v1.62.0：判断题答案手输 × 时同步显示错误原因框
            if (isJudgeType(d.type)) {
              const wr = document.getElementById('judgeReason' + el.dataset.draftAns);
              if (wr) wr.style.display = judgeNorm(el.value) === '×' ? '' : 'none';
              judgePickRefresh('judgePick' + el.dataset.draftAns, el.value);
            }
          }
        });
      });
      // v1.62.0：判断题「错误原因」输入框（选填），输入即写回草稿
      document.querySelectorAll('[data-draft-wrong]').forEach(function (el) {
        el.addEventListener('focus', function () { el._histPushed = false; });
        el.addEventListener('input', function () {
          const d = S.drafts[+el.dataset.draftWrong];
          if (d) {
            if (!el._histPushed) { histPush(); el._histPushed = true; }
            d.wrongReason = el.value;
          }
        });
      });
      // 练习名称 / 作业时间：输入即写回会话，避免弹层操作触发刷新后丢改动
      const bn = document.getElementById('batchName');
      if (bn) {
        bn.addEventListener('focus', function () {
          if (!bn.value && S.session) { bn.value = defaultBatchName(); S.session.batchName = bn.value; }
        });
        bn.addEventListener('input', function () {
          if (S.session) S.session.batchName = bn.value;
        });
      }
      const bd = document.getElementById('batchDate');
      if (bd) {
        bd.addEventListener('change', function () {
          if (S.session) S.session.batchDate = bd.value;
        });
        bd.addEventListener('input', function () {
          if (S.session) S.session.batchDate = bd.value;
        });
      }
      // 课时（选填）：输入即写回会话，弹层操作刷新后不丢
      const bl = document.getElementById('batchLesson');
      if (bl) {
        bl.addEventListener('input', function () {
          if (S.session) S.session.lesson = bl.value.trim();
        });
      }
      // 页码（选填）：输入即写回会话
      const bp = document.getElementById('batchPage');
      if (bp) {
        bp.addEventListener('input', function () {
          if (S.session) S.session.pageNo = bp.value.replace(/^[Pp]\.?\s*/, '').trim();
        });
      }
    }
  };

  /* =========================================================
   * 图转文字（先解析预览，再导入题库）
   * ======================================================= */
  function copyText(text) {
    return new Promise(function (resolve) {
      function fallback() {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.focus(); ta.select();
          const ok = document.execCommand('copy');
          document.body.removeChild(ta);
          return ok;
        } catch (e) { return false; }
      }
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(function () { resolve(true); }, function () { resolve(fallback()); });
      } else resolve(fallback());
    });
  }

  PAGES.otext = {
    tab: false,
    topbar() {
      return backBtn() + '<div class="tb-title">图片转文字' +
        '<div class="tb-sub">检查修改后再导入题库</div></div>' +
        '<button class="tb-btn text" data-act="ot:copyAll">全部复制</button>';
    },
    html() {
      const s = S.session;
      if (!s) return '<div class="empty">没有解析结果，请先拍照</div>';
      if (s.stage === 'ocr') {
        return '<div class="scan-list" id="scanList">' + s.images.map(scanItemHtml).join('') + '</div>' +
          '<section class="card" style="text-align:center;padding:28px 16px">' +
            '<p style="font-weight:700;font-size:15px" id="ocrTip">正在识别文字…</p>' +
            '<p class="muted mt8" id="ocrSub">首次使用会下载中文识别模型（约 15MB），请保持网络</p>' +
            '<div class="bar mt16"><i id="ocrBar" style="width:8%"></i></div>' +
          '</section>' +
          '<button class="btn ghost block mt12" data-act="confirm:cancel">取消识别</button>';
      }
      if (s.stage !== 'otext') return '<div class="empty">没有解析结果，请先拍照</div>';
      const blocks = s.images.map(function (im, i) {
        const docImgs = im.docImages || [];
        return '<section class="card">' +
          '<div class="card-h"><h3>图 ' + (i + 1) + ' · 原图与图形</h3>' +
            '<button class="small" style="color:var(--brand);font-weight:600" data-act="ot:copy" data-i="' + i + '">复制文字</button></div>' +
          (im.url
            ? '<img src="' + im.url + '" style="width:100%;display:block;border:1px solid var(--line);border-radius:10px;background:#fff">'
            : '') +
          '<textarea class="input mt8" data-otext="' + i + '" rows="8" ' +
            'style="width:100%;line-height:1.7;font-size:14px">' + esc(im.text || '') + '</textarea>' +
          (docImgs.length
            ? '<div class="mt8">' + docImgs.map(function (src) {
                return '<img src="' + src + '" style="width:100%;display:block;border:1px solid var(--line);border-radius:10px;background:#fff;margin-top:6px">';
              }).join('') + '</div>'
            : '') +
        '</section>';
      }).join('');
      const okCount = s.images.filter(im => im.text && im.text.trim()).length;
      return '<p class="muted" style="margin:8px 4px;line-height:1.6">拍照的原图和题目图形都保留在下方；识别文字可直接修改。确认后点底部按钮，按题号切题入库。</p>' +
        blocks +
        '<div class="bottombar">' +
          '<button class="btn ghost" data-act="ot:more" style="white-space:nowrap">再拍几张</button>' +
          '<button class="btn primary grow" data-act="ot:tobank"' + (okCount ? '' : ' disabled') + '>切题并导入题库' +
            (okCount ? '（' + okCount + ' 图）' : '') + '</button>' +
        '</div>';
    },
    after() {
      document.querySelectorAll('[data-otext]').forEach(function (ta) {
        ta.addEventListener('input', function () {
          const im = S.session && S.session.images[+ta.dataset.otext];
          if (im) im.text = ta.value;
        });
      });
    }
  };

  /* =========================================================
   * 题库页
   * ======================================================= */
  PAGES.bank = {
    tab: true,
    topbar() {
      const n = Paper.count();
      return '<div class="tb-title">题库' +
        '<div class="tb-sub">章节 → 考点</div></div>' +
        undoBtnsHtml() +
        '<button class="tb-btn text" data-act="goto" data-to="paper">组卷' + (n ? '·' + n : '') + '</button>' +
        '<button class="tb-btn text" data-act="bank:batch">' + (S.batch.on ? '退出' : '批量') + '</button>' +
        '<button class="tb-btn" data-act="cap:start" aria-label="录题">' +
        '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>';
    },
    async load() {
      const b = S.bank;
      S.cache.bankQ = await Store.Questions.list({
        subject: b.subject, grade: b.grade,
        status: b.status === 'confirm' ? '全部' : b.status,
        needsConfirm: b.status === 'confirm',
        type: b.type, difficulty: b.difficulty
      });
      // 考点索引（考点排序 / 单元卡长按 / 筛选考点列表都要用）
      try {
        const pts = await DB.all('points');
        const map = {};
        pts.forEach(function (p) { map[p.name] = p; });
        S.cache.pointsByName = map;
      } catch (e) { S.cache.pointsByName = {}; }
      // 题库里已经用过的课时自动配对进教材目录（老师可在设置里编辑修改）
      if (b.subject !== '全部' && b.grade !== '全部') {
        try { await syncCatalogLessons(b.subject, b.grade); } catch (e) { /* 配对失败不影响浏览 */ }
      }
    },
    html() {
      const b = S.bank;
      const subjects = ['全部'].concat(CONFIG.subjects);
      const subjChips = subjects.map(function (s) {
        return '<button class="tag' + (b.subject === s ? ' active' : '') + '" data-act="bank:subject" data-v="' + s + '">' + s + '</button>';
      }).join('');
      const grades = ['全部'].concat(CONFIG.grades);
      const gradeChips = grades.map(function (g) {
        return '<button class="tag' + (b.grade === g ? ' active' : '') + '" data-act="bank:grade" data-v="' + g + '">' + g + '</button>';
      }).join('');
      const stChips = '<button class="tag' + (b.status === 'confirm' ? ' active' : '') + '" data-act="bank:confirmList">待确认</button>';

      return '' +
        '<div class="search" style="margin:8px 0 10px">' +
          '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>' +
          '<input id="bankSearch" data-input="bank:search" placeholder="搜考点、题干关键词" value="' + esc(b.keyword) + '">' +
          (b.keyword || b.unit ? '<button class="small" data-act="bank:clear" style="color:var(--ink-3)">清除</button>' : '') +
        '</div>' +
        '<div class="chips">' + subjChips + '</div>' +
        '<div class="chips">' + gradeChips + '</div>' +
        '<div class="chips">' + stChips +
          '<button class="tag" data-act="goto" data-to="allq">全部题目</button>' +
          '<button class="tag' + (b.point ? ' active' : '') + '" data-act="bank:pointPick">全部考点' + (b.point ? ' · ' + esc(b.point) : '') + '</button>' +
          '<button class="tag" data-act="goto" data-to="jp">讲评' + (jpLoad().length ? ' · ' + jpLoad().length : '') + '</button>' +
          '<button class="tag" data-act="bank:filter">更多筛选</button>' +
        '</div>' +
        (hasFilter(b)
          ? '<div class="row between" style="margin:2px 4px 8px">' +
              '<span class="row wrap" style="gap:6px">' +
                (b.practice ? '<span class="chip brand">练习：' + esc(b.practice) + '</span>' : '') +
                (b.ptype ? '<span class="chip brand">类型：' + esc(b.ptype) + '</span>' : '') +
                (b.page ? '<span class="chip brand">页码：P' + esc(b.page) + '</span>' : '') +
                (b.unit ? '<span class="chip brand">章节：' + esc(unitLabelOf(b.unit)) + '</span>' : '') +
                (b.lesson ? '<span class="chip brand">课时：' + esc(b.lesson) + '</span>' : '') +
                (b.point ? '<span class="chip brand">考点：' + esc(b.point) + '</span>' : '') +
              '</span>' +
              '<button class="small" style="color:var(--brand);font-weight:600" data-act="bank:clear">清除</button>' +
            '</div>'
          : '') +
        '<div id="bankList">' + bankContentHtml() + '</div>' +
        (S.batch.on ? batchBarHtml() : '');
    },
    after() {
      const input = document.getElementById('bankSearch');
      if (input) {
        input.addEventListener('input', function () {
          S.bank.keyword = input.value.trim();
          const list = document.getElementById('bankList');
          if (list) list.innerHTML = bankContentHtml();
        });
      }
    }
  };

  function bankContentHtml() {
    const b = S.bank;
    let qs = S.cache.bankQ || [];
    const kw = b.keyword.trim().toLowerCase();
    if (kw) {
      qs = qs.filter(function (q) {
        return [q.text, q.pointName, q.solution, q.answer, q.type, q.unit].join(' ').toLowerCase().indexOf(kw) >= 0;
      });
    }
    // 统一走筛选条件（练习名称/类型/页码/单元/课时/考点/题型/难度），每项有选就缩小范围
    qs = filterQuestions(qs, b);
    // 按练习名看题库：按导入时的题号排序（第1题在前），不按录入时间倒序（v1.19.0）
    if (b.practice) {
      qs.sort(function (x, y) {
        const nx = Number(x.no), ny = Number(y.no);
        if (!isNaN(nx) && !isNaN(ny) && nx !== ny) return nx - ny;
        return (x.createdAt || 0) - (y.createdAt || 0);
      });
    }
    if (b.multiUnit && b.multiUnit.length) qs = qs.filter(q => qUnitsOf(q).some(u => b.multiUnit.indexOf(u) >= 0));
    if (b.multiPoint && b.multiPoint.length) qs = qs.filter(q => qPointsOf(q).some(p => b.multiPoint.indexOf(p.name) >= 0));
    const browsing = !kw && !hasFilter(b) && b.status !== 'confirm';   // v1.30.0：待确认也要直接出题卡

    // 1) 搜索 / 筛选 → 题目列表（一题挂多个考点/单元：任一命中即显示）
    if (!browsing) {
      const list = qs;
      S.cache.bankListIds = list.slice(0, 100).map(q => q.id);
      if (!list.length) return '<div class="empty"><b>没有匹配的题目</b>换个条件试试</div>';
      const pickedChips =
        (b.multiUnit && b.multiUnit.length ? b.multiUnit.map(u => '<span class="chip brand">章节：' + esc(u) + '</span>').join('') : '') +
        (b.unit ? '<span class="chip brand">章节：' + esc(unitLabelOf(b.unit)) + '</span>' : '') +
        (b.lesson ? '<span class="chip brand">课时：' + esc(b.lesson) + '</span>' : '') +
        (b.multiPoint && b.multiPoint.length ? b.multiPoint.map(pn => '<span class="chip brand">考点：' + esc(pn) + '</span>').join('') : '') +
        (b.point ? '<span class="chip brand">考点：' + esc(b.point) + '</span>' : '') +
        (b.practice ? '<span class="chip brand">练习：' + esc(b.practice) + '</span>' : '') +
        (b.ptype ? '<span class="chip brand">类型：' + esc(b.ptype) + '</span>' : '') +
        (b.page ? '<span class="chip brand">页码：P' + esc(b.page) + '</span>' : '') +
        (b.type && b.type !== '全部' ? '<span class="chip brand">题型：' + esc(b.type) + '</span>' : '') +
        (b.difficulty ? '<span class="chip brand">难度 ' + esc(b.difficulty) + '</span>' : '');
      const countHtml = '<div class="row between" style="margin:0 4px 8px"><span class="muted">共 ' + list.length + ' 道' +
        (list.length > 100 ? '（显示前 100 道）' : '') + '</span>' +
        (S.batch.on ? '<span class="chip brand">批量模式 · 已选 ' + Object.keys(S.batch.set).length + ' 题</span>' : '') + '</div>' +
        (b.status === 'confirm' ? '<p class="muted" style="margin:0 4px 10px">系统自动配的考点还没核对。题卡上的 <b style="color:#a15c00">待确认 · 点一下确认</b> 点一下就算确认；考点配错了点考点标签重选。</p>' : '') +
        (pickedChips ? '<div class="row wrap" style="gap:6px;margin:0 4px 8px">' + pickedChips + '</div>' : '');
      return countHtml +
        list.slice(0, 100).map(function (q) { return questionCard(q, S.batch.on ? { batch: true } : { showNo: !!b.practice }); }).join('');
    }

    // 2) 浏览模式：章节 → 考点（章节顺序按教材目录）；一题挂多个单元时在多个章节下都出现
    const byUnit = {};
    qs.forEach(function (q) {
      qUnitsOf(q).forEach(function (u) { (byUnit[u] = byUnit[u] || []).push(q); });
    });
    /* v1.33.0：考点名字里点名了某个单元（如「已知梯形面积求（上＋下）第3单元」），题却归档在别的单元。
       这类考点只按名字算在它自己那个单元 → 在本单元卡里不露脸，但要在目标单元的卡里出现，否则老师两边都找不到。 */
    const incomingByUnit = {};
    qs.forEach(function (q) {
      const qus = qUnitsOf(q);
      qPointsOf(q).forEach(function (p) {
        const meta = (S.cache.pointsByName || {})[p.name] || { name: p.name, subject: q.subject, grade: q.grade };
        const pu = pointUnitOf(meta);
        if (!pu || qus.indexOf(pu) >= 0) return;
        const g = incomingByUnit[pu] || (incomingByUnit[pu] = {});
        const e = g[p.name] || (g[p.name] = { id: p.id, name: p.name, count: 0, from: qus[0] || '未归类' });
        e.count++;
      });
    });
    let units = Object.keys(byUnit);
    if (b.subject !== '全部') {
      const def = S.defaults;
      const cat = Catalog.get(b.subject, b.grade === '全部' ? def.grade : b.grade, def.term, def.version);
      units = cat.filter(u => byUnit[u]).concat(units.filter(u => cat.indexOf(u) < 0 && u !== '未归类'));
      if (byUnit['未归类']) units.push('未归类');
    }
    // 有些单元本机一道题都没有，但名里点名它的考点要显示出来 → 把这类单元也补上，再按教材目录重排一次
    Object.keys(incomingByUnit).forEach(function (u) { if (units.indexOf(u) < 0) units.push(u); });
    if (b.subject !== '全部') {
      const def = S.defaults;
      const cat = Catalog.get(b.subject, b.grade === '全部' ? def.grade : b.grade, def.term, def.version);
      const ord = function (x) {
        const i = cat.indexOf(x);
        return i >= 0 ? i : (x === '未归类' ? 999 : 998);
      };
      units.sort(function (x, y) { return ord(x) - ord(y); });
    }
    if (!units.length) {
      return '<div class="empty"><b>题库还是空的</b>去拍一张练习册吧</div>' +
        '<button class="btn primary block" data-act="cap:start">拍照录题</button>';
    }

    return units.map(function (u) {
      const list = byUnit[u] || [];
      // 课时（单元下的再分类）：点了某课时只列该课时的考点，不点默认列全部考点
      // v1.30.0：可以一次选多个课时（批量多选），已选的排在标签最前面
      S.bank.lessonSel = S.bank.lessonSel || {};
      let lessonSels = S.bank.lessonSel[u];
      if (typeof lessonSels === 'string') lessonSels = lessonSels ? [lessonSels] : [];   // 兼容旧状态
      lessonSels = Array.isArray(lessonSels) ? lessonSels : [];
      const lessonOf = function (q) {
        return qUnitsOf(q).indexOf(u) >= 0 ? qLessonListOf(q, u) : [];
      };
      const lessonSet = [];
      list.forEach(function (q) {
        lessonOf(q).forEach(function (L) {
          if (L && lessonSet.indexOf(L) < 0) lessonSet.push(L);
        });
      });
      // 目录里给这个单元配好的课时也列出来（还没题的课时点进去是空的，方便对照教学进度）
      Catalog.lessonsOf(S.bank.subject !== '全部' ? S.bank.subject : S.defaults.subject,
        S.bank.grade !== '全部' ? S.bank.grade : S.defaults.grade,
        S.defaults.term, S.defaults.version, u).forEach(function (L) {
        if (L && lessonSet.indexOf(L) < 0) lessonSet.push(L);
      });
      // 排序：已选课时最前（按勾选先后）→ 数字课时在前（第2 < 第10）→「无」排最后
      lessonSet.sort(function (a, b) {
        const ia = lessonSels.indexOf(a), ib = lessonSels.indexOf(b);
        if (ia >= 0 || ib >= 0) {
          if (ia < 0) return 1;
          if (ib < 0) return -1;
          return ia - ib;
        }
        if (a === '无') return 1;
        if (b === '无') return -1;
        const na = parseInt(String(a).replace(/\D/g, ''), 10), nb = parseInt(String(b).replace(/\D/g, ''), 10);
        if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
        return a.localeCompare(b, 'zh');
      });
      const unassigned = list.filter(function (q) { return unassignedOf(q, u); }).length;
      const effList = lessonSels.length
        ? list.filter(function (q) {
            const ls = lessonOf(q);
            return lessonSels.some(function (L) { return ls.indexOf(L) >= 0; });
          })
        : list;
      const byPoint = {};
      const pointMisfit = {};   // 挂在本单元题上、但考点本身属于别的单元 → 不当本单元考点
      effList.forEach(function (q) {
        // 一题挂多个考点：在每个考点行下都出现
        qPointsOf(q).forEach(function (p) {
          /* v1.32.0：单元卡只列「自己就是这个单元」的考点。
             「平移对应点距离相等·第1单元」挂在第三单元的题上时，不在第三单元卡里露脸（去第一单元找它） */
          const meta = (S.cache.pointsByName || {})[p.name] || { name: p.name, subject: q.subject, grade: q.grade };
          const pu = pointUnitOf(meta);
          if (pu && u && pu !== u) { pointMisfit[p.name] = pu; return; }
          const key = p.id || 'n:' + p.name;
          const e = byPoint[key] || (byPoint[key] = { id: p.id, name: p.name, count: 0 });
          e.count++;
        });
      });
      // 考点排序：单元 → 名字相近（v1.29.0），类似考点排在一起方便对比
      const pointRows = sortPointsAlike(Object.keys(byPoint).map(function (k) { return byPoint[k]; }));
      const rows = pointRows.map(function (p) {
        return '<div class="list-item" data-act="goto" data-to="point" data-id="' + (p.id || '') + '" data-lp="point" data-name="' + esc(p.name) +
          '" data-unit="' + esc(u) + '">' +
          '<div class="li-main"><div class="li-t">' + esc(p.name) + '</div></div>' +
          '<span class="li-n">' + p.count + '</span>' + ARROW + '</div>';
      });
      /* v1.33.0：名字点名本单元、题却归档在别的单元 → 在本单元卡里补一行（点了能看这几道题），
         已经在本单元有题的考点不重复列 */
      const incomingRows = Object.keys(incomingByUnit[u] || {}).filter(function (n) {
        return !pointRows.some(function (p) { return p.name === n; });
      }).sort(function (a, b) { return a.localeCompare(b, 'zh'); }).map(function (n) {
        const p = incomingByUnit[u][n];
        return '<div class="list-item" data-act="goto" data-to="point" data-id="' + (p.id || '') + '" data-lp="point" data-name="' + esc(p.name) +
          '" data-unit="' + esc(u) + '">' +
          '<div class="li-main"><div class="li-t">' + esc(p.name) + '</div>' +
          '<div class="li-s">题归档在「' + esc(p.from) + '」· 按考点名归入本单元</div></div>' +
          '<span class="li-n">' + p.count + '</span>' + ARROW + '</div>';
      });
      const allRows = rows.concat(incomingRows);
      // 考点多的时候只露 5 行，剩下的上下拖动看（省得把整页撑长、翻单元卡要翻很久）
      const rowsHtml = allRows.length > 5
        ? '<div class="unit-points">' + allRows.join('') + '</div>' +
          '<p class="muted" style="margin:6px 4px 0;font-size:11.5px">共 ' + allRows.length + ' 个考点 · 长按考点可批量合并 / 删除（只动本单元）</p>'
        : allRows.join('') + (allRows.length ? '<p class="muted" style="margin:6px 4px 0;font-size:11.5px">长按考点可批量合并 / 删除（只动本单元）</p>' : '');
      const lessonChips = lessonSet.length
        ? '<div class="chips" style="margin:8px 0 2px">' +
            '<button class="tag' + (!lessonSels.length ? ' active' : '') + '" data-act="bank:lesson" data-unit="' + esc(u) + '" data-v="">全部课时</button>' +
            lessonSet.map(function (L) {
              return '<button class="tag' + (lessonSels.indexOf(L) >= 0 ? ' active' : '') + '" data-act="bank:lesson" data-unit="' + esc(u) + '" data-v="' + esc(L) + '">' +
                (lessonSels.indexOf(L) >= 0 ? '✓ ' : '') + esc(L) + '</button>';
            }).join('') + '</div>' +
            '<p class="muted" style="margin:0 4px 6px;font-size:11.5px">课时标签可多选（再点一次取消），已选的排在前面</p>'
        : '';
      /* v1.32.0：有些题挂的考点写着别的单元（如「…·第1单元」），这里说明去向，免得以为题丢了考点 */
      const misfitNames = Object.keys(pointMisfit);
      const misfitHtml = misfitNames.length
        ? '<p class="muted" style="margin:6px 4px 0;font-size:11.5px">另有 ' + misfitNames.length + ' 个考点名里写了别的单元（如「' +
            esc(misfitNames[0]) + '」），已按考点名归到对应单元的题卡；要改就在题卡的考点标签里重选。</p>'
        : '';
      return '<section class="card">' +
        '<div class="card-h"><h3>' + esc(unitLabelOf(u)) + '</h3>' +
          '<div class="row" style="gap:6px"><span class="muted">' + (lessonSels.length ? effList.length + ' / ' : '') + list.length + ' 题 · ' +
            allRows.length + ' 考点' + (lessonSet.length ? ' · ' + lessonSet.length + ' 课时' : '') + '</span>' +
          (unassigned
            ? '<button class="btn ghost sm" data-act="bank:lessonAssign" data-unit="' + esc(u) + '">分配课时 ' + unassigned + '</button>'
            : '<button class="btn ghost sm" data-act="bank:lessonAssign" data-unit="' + esc(u) + '">改课时</button>') +
          '<button class="btn ghost sm" data-act="unit:mergePoints" data-unit="' + esc(u) + '">合并考点</button>' +
          '<button class="btn ghost sm" data-act="unit:paper" data-unit="' + esc(u) + '">组单元卷</button></div></div>' +
        lessonChips +
        (lessonSels.length && !effList.length && !incomingRows.length
          ? '<div class="empty" style="padding:14px 0">' + (lessonSels.length > 1 ? '这些课时下' : '这个课时下') + '还没有题目</div>'
          : rowsHtml + misfitHtml) +
      '</section>';
    }).join('');
  }

  /* =========================================================
   * 题库「更多筛选」：一次选完再确认（练习名称 → 类型 / 页码 / 单元 / 课时 / 考点 / 题型 / 难度）
   * 每项都不是必填；选了上级就把下级选项缩小到对应范围。
   * ======================================================= */
  function sheetRedraw(fn) {
    const old = sheetRoot.querySelector('.sheet-b');
    const top = old ? old.scrollTop : 0;
    fn();
    const now = sheetRoot.querySelector('.sheet-b');
    if (now) now.scrollTop = top;
  }

  function distinctVals(qs, fn) {
    const map = {};
    (qs || []).forEach(function (q) {
      [].concat(fn(q) || []).forEach(function (v) {
        if (v === undefined || v === null || v === '') return;
        v = String(v);
        map[v] = (map[v] || 0) + 1;
      });
    });
    return map;
  }

  function practiceLessonsOf(q, unit) {
    if (!unit) return qUnitsOf(q).reduce(function (out, u) {
      qLessonListOf(q, u).forEach(function (L) { if (out.indexOf(L) < 0) out.push(L); });
      return out;
    }, []);
    return qLessonListOf(q, unit);
  }

  function sortByCatalog(list) {
    const b = S.bank;
    const sbj = b.subject !== '全部' ? b.subject : S.defaults.subject;
    const gd = b.grade !== '全部' ? b.grade : S.defaults.grade;
    const cat = Catalog.get(sbj, gd, S.defaults.term, S.defaults.version);
    return list.slice().sort(function (x, y) {
      const ix = cat.indexOf(x), iy = cat.indexOf(y);
      if (ix >= 0 && iy >= 0) return ix - iy;
      if (ix >= 0) return -1;
      if (iy >= 0) return 1;
      if (x === '未归类') return 1;
      if (y === '未归类') return -1;
      return x.localeCompare(y, 'zh');
    });
  }

  function sortLessons(list) {
    return list.slice().sort(function (a, b) {
      if (a === '无') return 1;
      if (b === '无') return -1;
      const na = parseInt(String(a).replace(/\D/g, ''), 10), nb = parseInt(String(b).replace(/\D/g, ''), 10);
      if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
      return a.localeCompare(b, 'zh');
    });
  }

  /* ---- 考点排序（v1.29.0）：单元 → 课时 → 名字（文字相近的自然排在一起，方便对比） ---- */
  /** 从考点名后缀里猜单元：「…第3单元」「…第三单元」「…小数除法」→ 对应目录单元名
   *  v1.30.0：未归单元的考点，名字后缀跟着第几单元的，自动归到那个单元（只在展示/分组时用，不改库） */
  function unitFromPointName(name, subject, grade) {
    const s = String(name || '');
    if (!s) return '';
    const cat = Catalog.get(subject || S.defaults.subject, grade || S.defaults.grade, S.defaults.term, S.defaults.version);
    if (!cat.length) return '';
    // 1) 名字里直接出现目录单元名（长的优先，避免「小数乘法」抢先命中「小数乘法和除法(一)」）
    const byLen = cat.slice().sort(function (a, b) { return String(b).length - String(a).length; });
    for (const u of byLen) {
      if (String(u).length >= 2 && s.indexOf(u) >= 0) return u;
    }
    // 2) 「第N单元 / N单元」
    const m = s.match(/(?:第)?\s*([0-9０-９一二三四五六七八九十]{1,3})\s*单元/);
    if (m) {
      const n = numFromCn(m[1]);
      if (n >= 1 && n <= cat.length) return cat[n - 1];
    }
    return '';
  }
  /** 「三 / 十二 / ３」→ 数字（考点名里猜单元用） */
  function numFromCn(s) {
    s = String(s || '').replace(/[０-９]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0); });
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    const D = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    if (s === '十') return 10;
    if (s.charAt(0) === '十') return 10 + (D[s.charAt(1)] || 0);
    const m2 = s.match(/^([一二三四五六七八九])十([一二三四五六七八九])?$/);
    if (m2) return D[m2[1]] * 10 + (D[m2[2]] || 0);
    return D[s] || 0;
  }
  /** 考点真正归属的单元：库里存的优先，没有就按名字后缀猜 */
  /** 考点名后缀里点名的单元：「平移对应点距离相等·第1单元」→ 第一单元（v1.32.0） */
  function pointSuffixUnitOf(name, subject, grade) {
    const s = String(name || '');
    // 1) 「…·第3单元」：取最后一个 · 后面的部分
    const m = s.match(/·\s*([^·]+)$/);
    if (m) {
      const u = unitFromPointName(m[1], subject, grade);
      if (u) return u;
    }
    /* 2) 「…第3单元 / …第三单元」直接写在名字末尾（不一定带 ·）
       例：「已知梯形面积求（上＋下）第3单元」→ 第三单元（v1.33.0） */
    const m2 = s.match(/(?:第)?\s*([0-9０-９一二三四五六七八九十]{1,3})\s*单元\s*[)）】\]]?\s*$/);
    if (m2) {
      const cat = Catalog.get(subject || S.defaults.subject, grade || S.defaults.grade, S.defaults.term, S.defaults.version);
      const n = numFromCn(m2[1]);
      if (n >= 1 && n <= cat.length) return cat[n - 1];
    }
    return '';
  }
  function pointUnitOf(p) {
    if (!p) return '';
    /* v1.34.0：老师明确选了「无单元」的考点，不再按名字后缀/旧 units 塞进某个单元 */
    if (p.noUnit) return '';
    /* v1.32.0：名字后缀写了单元的，以后缀为准——老师看到「·第1单元」就认为它属于第一单元，
       不能再因为库里存的 units 是别的单元就把它塞进那个单元的题卡 */
    const suf = pointSuffixUnitOf(p.name, p.subject, p.grade);
    if (suf) return suf;
    const u = (p.units && p.units[0]) || '';
    if (u) return u;
    return unitFromPointName(p.name, p.subject, p.grade);
  }
  /** 分组时显示的单元名：明确了「无单元」的归到「无单元」，其余没单元的算「未归单元」 */
  function pointGroupUnit(p) {
    if (p && p.noUnit) return '无单元';
    return pointUnitOf(p) || '未归单元';
  }
  /** 考点所属单元在教材目录里的序号（查不到排最后） */
  function pointUnitIdxOf(name) {
    const p = (S.cache.pointsByName || {})[name];
    const u = (p && p.noUnit) ? '' : ((p && pointUnitOf(p)) || unitFromPointName(name) || '');
    if (!u) return 999;
    return unitIdxOf(u);
  }
  /** 单元名在教材目录里的序号（分组排序用；不在目录里的排 998，未归单元 / 无单元 999） */
  function unitIdxOf(u) {
    if (!u || u === '未归单元' || u === '无单元') return 999;
    const cat = Catalog.get(S.defaults.subject, S.defaults.grade, S.defaults.term, S.defaults.version);
    const i = cat.indexOf(u);
    return i >= 0 ? i : 998;
  }

  /* =========================================================
   * 考点改名 / 换单元（v1.34.0）
   * 原来改名只改 points 表，题上冗余的考点名（q.points[].name / q.pointName）不动 →
   * 单元题卡里的罗列还是旧名字；而且换单元时会在名字后面再追加一个「·第N单元」，
   * 后缀解析命中新追加的那个 → 考点错归到旧单元的题卡。这里统一处理。
   * ======================================================= */
  /** 去掉名字末尾的「·第N单元 / 第N单元」（半角、全角、中文数字都认） */
  function stripUnitSuffix(name) {
    return String(name || '')
      .replace(/\s*[·•・]\s*第\s*[0-9０-９一二三四五六七八九十]{1,3}\s*单元\s*$/, '')
      .replace(/\s*第\s*[0-9０-９一二三四五六七八九十]{1,3}\s*单元\s*$/, '')
      .trim();
  }
  /** 名字 + 单元后缀（unit 为空就不带后缀） */
  function pointNameWithUnit(name, unit, subject, grade) {
    const base = stripUnitSuffix(name) || String(name || '').trim();
    const suf = unit ? unitSuffixOf(unit, subject, grade) : '';
    if (!base) return String(name || '').trim();
    return suf ? (base + suf) : base;
  }
  /** 考点改名/换单元后，把引用它的题同步改（名字 + 所属单元 + 课时位置） */
  async function syncPointToQuestions(p, oldUnits) {
    if (!p || !p.id) return 0;
    const olds = (oldUnits || []).filter(Boolean);
    const news = (p.units || []).filter(Boolean);
    const qs = (await DB.all('questions')).filter(function (q) {
      return q.pointId === p.id || (q.points || []).some(function (x) { return x.id === p.id; });
    });
    const stillUsed = function (q, u) {
      const others = qPointsOf(q).filter(function (x) { return x.id && x.id !== p.id; });
      return others.some(function (x) {
        const meta = (S.cache.pointsByName || {})[x.name];
        if (meta && meta.id !== p.id) return pointUnitOf(meta) === u;
        return unitFromPointName(x.name, q.subject, q.grade) === u;
      });
    };
    for (const q of qs) {
      if (q.pointId === p.id) q.pointName = p.name;
      if (q.points && q.points.length) q.points.forEach(function (x) { if (x.id === p.id) x.name = p.name; });
      let us = qUnitsOf(q).filter(function (u) { return u && u !== '未归类'; });
      const oldLessons = qLessonsOf(q);
      let pairs = us.map(function (u, i) { return { u: u, l: oldLessons[i] || '' }; });
      news.forEach(function (u) { if (!pairs.some(function (x) { return x.u === u; })) pairs.push({ u: u, l: '' }); });
      olds.forEach(function (u) {
        if (!u || news.indexOf(u) >= 0) return;
        if (stillUsed(q, u)) return;                 // 还有别的考点在这个单元，别挪走
        pairs = pairs.filter(function (x) { return x.u !== u; });
      });
      const kept = pairs.filter(function (x) { return x.u; });
      q.units = kept.map(function (x) { return x.u; });
      q.unit = q.units[0] || '';
      q.lessons = kept.map(function (x) { return x.l; });
      q.lesson = q.lessons.filter(function (x) { return x && x !== '无'; })[0] || q.lessons[0] || '';
      if (q.lessonsByUnit) {
        const m = {};
        Object.keys(q.lessonsByUnit).forEach(function (u) { if (q.units.indexOf(u) >= 0) m[u] = q.lessonsByUnit[u]; });
        q.lessonsByUnit = m;
      }
      q.updatedAt = Date.now();
      await DB.put('questions', q);
    }
    await Store.Points.recount();
    notifyChangeHook();
    return qs.length;
  }
  /** 给考点设置归属单元（null / '无单元' = 明确不归单元）：名字后缀、题目归属一起改 */
  async function setPointsUnit(list, unit) {
    const u = (!unit || unit === '无单元') ? '' : unit;
    let n = 0;
    for (const it of (list || [])) {
      if (!it || !it.id) continue;
      const p = await DB.get('points', it.id);
      if (!p) continue;
      const oldUnits = (p.units || []).slice();
      p.units = u ? [u] : [];
      p.noUnit = !u;
      p.name = pointNameWithUnit(p.name, u, p.subject, p.grade);
      p.norm = Normalize.norm(p.name);
      p.updatedAt = Date.now();
      await DB.put('points', p);
      it.name = p.name; it.units = p.units.slice(); it.noUnit = p.noUnit;
      await syncPointToQuestions(p, oldUnits);
      n++;
    }
    if (n) { S.cache.pointsByName = null; notifyChangeHook(); }
    return n;
  }
  /** 触发云同步（Store 的写入通知） */
  function notifyChangeHook() {
    try { if (typeof scheduleSyncPush === 'function') scheduleSyncPush(); } catch (e) {}
  }

  /** 考点列表排序：单元顺序 → 名字相近 */
  function sortPointsAlike(list) {
    return list.slice().sort(function (a, b) {
      const ia = pointUnitIdxOf(typeof a === 'string' ? a : a.name);
      const ib = pointUnitIdxOf(typeof b === 'string' ? b : b.name);
      if (ia !== ib) return ia - ib;
      const na = typeof a === 'string' ? a : a.name, nb = typeof b === 'string' ? b : b.name;
      return na.localeCompare(nb, 'zh');
    });
  }
  /** 疑似垃圾考点：OCR 把题号/页码/序号当成了考点名（如「A考点0-5」「B考点1」「A考点三」）
   *  v1.30.0：全角数字「０－５」、圈码、中文数字都算，之前只认半角数字，所以点了没反应 */
  /** 疑似垃圾考点：OCR 把题号/页码/序号/单元后缀当成了考点名（如「A考点0-5」「B考点1」「A考点三」「表面积·第3单元」） */
  function junkPointName(name) {
    const s = String(name || '').trim();
    if (!s) return false;
    // 「表面积·第3单元」这种带 · 分隔的单元后缀是 OCR 拼接出来的，不是真考点
    if (/·\s*第?\s*[0-9０-９一二三四五六七八九十]{1,3}\s*单元/.test(s)) return true;
    // 「小数除法第3单元」这种直接拼的、能归到目录单元的，是老师按单元命名的正常考点，不算垃圾
    if (/单元/.test(s) && unitFromPointName(s)) return false;
    if (/[0-9０-９①-⑳⑴-⒇]/.test(s)) return true;                    // 半角 / 全角数字、圈码
    if (/考点\s*[一二三四五六七八九十百]/.test(s)) return true;        // 「A考点三」
    if (/^[A-Za-zＡ-Ｚａ-ｚ]{1,2}\s*考点\s*$/.test(s)) return true;    // 光秃秃的「A考点」
    if (/(练习|习题|题号)\s*[0-9０-９一二三四五六七八九十]/.test(s)) return true;
    return false;
  }
  /** 当前选中的课时下有题的考点名集合（考点管理里排前面） */
  function lessonPointHits() {
    const L = S.bank.lesson;
    const out = {};
    if (!L) return out;
    (S.cache.bankQ || []).forEach(function (q) {
      const hit = qLessonsOf(q).indexOf(L) >= 0 || (q.lesson || '') === L;
      if (!hit) return;
      qPointsOf(q).forEach(function (p) { out[p.name] = 1; });
    });
    return out;
  }

  function bankFilterDraft() {
    const b = S.bank;
    return {
      practice: b.practice || '', ptype: b.ptype || '', page: b.page || '',
      unit: b.unit || '', lesson: b.lesson || '', point: b.point || '',
      type: b.type || '全部', difficulty: b.difficulty ? String(b.difficulty) : ''
    };
  }

  /** 上级条件变了以后，把已经不存在的下级选择清掉（避免出现「选了课时但那个单元没有这个课时」） */
  function bfClean(f) {
    const all = S.cache.bankQ || [];
    const keep = function (k, keys, fn) {
      if (!f[k]) return;
      const sub = {};
      keys.forEach(function (x) { sub[x] = f[x]; });
      const vals = Object.keys(distinctVals(filterQuestions(all, sub), fn));
      if (vals.indexOf(String(f[k])) < 0) f[k] = '';
    };
    keep('ptype', ['practice'], practiceTypeOf);
    keep('page', ['practice', 'ptype'], pageNoOf);
    keep('unit', ['practice', 'ptype', 'page'], function (q) { return qUnitsOf(q); });
    keep('lesson', ['practice', 'ptype', 'page', 'unit'], function (q) { return practiceLessonsOf(q, f.unit); });
    // 考点列的是全库考点，不做下级清理
  }

  function bankFilterSheet() {
    const f = S._bf || (S._bf = bankFilterDraft());
    bfClean(f);
    const all = S.cache.bankQ || [];
    const sub = function (keys) {
      const o = {};
      keys.forEach(function (k) { o[k] = f[k]; });
      return filterQuestions(all, o);
    };
    const chipRow = function (key, values, labelOf, emptyText) {
      if (!values.length) return '<p class="muted" style="margin:0 2px 6px">' + esc(emptyText || '没有可选项') + '</p>';
      return '<div class="chips wrapv">' +
        '<button class="tag' + (!f[key] ? ' active' : '') + '" data-act="bf:set" data-k="' + key + '" data-v="">不限</button>' +
        values.map(function (v) {
          return '<button class="tag' + (String(f[key]) === String(v) ? ' active' : '') + '" data-act="bf:set" data-k="' + key + '" data-v="' + esc(v) + '">' +
            esc(labelOf ? labelOf(v) : v) + '</button>';
        }).join('') + '</div>';
    };

    const praMap = distinctVals(all, practiceNameOf);
    const practiceVals = Object.keys(praMap).sort(function (a, b) { return praMap[b] - praMap[a]; });
    const typeVals = Object.keys(distinctVals(sub(['practice']), practiceTypeOf));
    const pageVals = Object.keys(distinctVals(sub(['practice', 'ptype']), pageNoOf))
      .sort(function (a, b) { return Number(a) - Number(b); });
    const unitVals = sortByCatalog(Object.keys(distinctVals(sub(['practice', 'ptype', 'page']), function (q) { return qUnitsOf(q); })));
    const lessonVals = sortLessons(Object.keys(distinctVals(sub(['practice', 'ptype', 'page', 'unit']), function (q) {
      return practiceLessonsOf(q, f.unit);
    })));
    // 考点列全部（不受上面条件缩小），保证任何状态下都能选到任意考点；按 单元 → 名字相近 排
    const pointVals = sortPointsAlike(Object.keys(distinctVals(all, function (q) {
      return qPointsOf(q).map(function (p) { return p.name; });
    })));

    const kw = S.bank.keyword.trim().toLowerCase();
    const kwList = kw ? all.filter(function (q) {
      return [q.text, q.pointName, q.solution, q.answer, q.type, q.unit].join(' ').toLowerCase().indexOf(kw) >= 0;
    }) : all;
    const hitCount = filterQuestions(kwList, f).length;

    const body =
      '<p class="muted" style="margin:0 2px 10px">每项都可以不选；选了练习名称，练习类型和页码就只列这份练习的；选了单元，课时和考点就只列这个单元的。选好后点下面「确认筛选」一次性生效。</p>' +
      '<div class="field"><label>练习名称</label>' + chipRow('practice', practiceVals, null, '题库里的题还没有练习名称') + '</div>' +
      '<div class="field"><label>练习类型' + (f.practice ? '（' + esc(f.practice) + ' 下）' : '') + '</label>' +
        chipRow('ptype', typeVals, null, '没有练习类型的题（可在题目「编辑」里补）') + '</div>' +
      '<div class="field"><label>页码' + (f.practice ? '（' + esc(f.practice) + ' 下）' : '') + '</label>' +
        chipRow('page', pageVals, function (v) { return 'P' + v; }, '没有页码的题（可在题目「编辑」里补）') + '</div>' +
      '<div class="field"><label>单元</label>' + chipRow('unit', unitVals, function (v) { return unitLabelOf(v); }, '题库里还没有带单元的题') + '</div>' +
      '<div class="field"><label>课时' + (f.unit ? '（' + esc(f.unit) + ' 下）' : '') + '</label>' +
        chipRow('lesson', lessonVals, null, f.unit ? '这个单元的题还没分课时' : '题库里的题还没分课时') + '</div>' +
      '<div class="field"><label>考点（全部考点）<button class="small" style="color:var(--brand);font-weight:600;margin-left:8px" data-act="bf:pointMgr">管理 / 合并 / 删除</button></label>' +
        chipRow('point', pointVals, null, '题库里还没有题目') + '</div>' +
      '<div class="field"><label>题型</label><div class="chips wrapv">' +
        ['全部'].concat(CONFIG.questionTypes).map(function (t) {
          return '<button class="tag' + ((f.type || '全部') === t ? ' active' : '') + '" data-act="bf:set" data-k="type" data-v="' + esc(t) + '">' + esc(t) + '</button>';
        }).join('') + '</div></div>' +
      '<div class="field"><label>难度</label><div class="chips wrapv">' +
        [['', '不限'], ['1', '难度 1'], ['2', '难度 2'], ['3', '难度 3']].map(function (p) {
          return '<button class="tag' + (String(f.difficulty) === p[0] ? ' active' : '') + '" data-act="bf:set" data-k="difficulty" data-v="' + p[0] + '">' + p[1] + '</button>';
        }).join('') + '</div></div>' +
      '<div class="bf-actions">' +
        '<button class="btn ghost" data-act="bf:reset">重置</button>' +
        '<button class="btn primary grow" data-act="bf:apply">确认筛选（' + hitCount + ' 道）</button>' +
      '</div>';
    UI.sheet({ title: '筛选题库', body: body });
  }

  /* ---- 练习类型管理：增 / 改名 / 删（v1.20.0） ---- */
  /** 练习类型拖动排序：按住 ⋮⋮ 上下拖，松手即保存；漏掉的旧类型自动补到末尾，不会丢 */
  function ptypeApplyOrder(names) {
    const list = PracticeTypes.list();
    const out = [];
    (names || []).forEach(function (n) {
      if (list.indexOf(n) >= 0 && out.indexOf(n) < 0) out.push(n);
    });
    list.forEach(function (n) { if (out.indexOf(n) < 0) out.push(n); });
    PracticeTypes.save(out);
    return out;
  }

  function ptypeWireDrag(root) {
    const box = root && root.querySelector('#ptypeList');
    if (!box) return;
    box.querySelectorAll('.drag-h').forEach(function (h) {
      h.addEventListener('pointerdown', function (ev) {
        if (ev.button != null && ev.button !== 0) return;
        ev.preventDefault();
        const row = h.closest('[data-ptype]');
        if (!row) return;
        const sb = root.querySelector('.sheet-b');
        const startScroll = sb ? sb.scrollTop : 0;
        row.classList.add('dragging');
        try { h.setPointerCapture(ev.pointerId); } catch (e) { /* 老浏览器忽略 */ }
        const move = function (e) {
          e.preventDefault();
          const rows = Array.prototype.slice.call(box.querySelectorAll('[data-ptype]')).filter(function (r) { return r !== row; });
          let target = null;
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i].getBoundingClientRect();
            if (e.clientY < r.top + r.height / 2) { target = rows[i]; break; }
          }
          if (target) { if (row.nextSibling !== target) box.insertBefore(row, target); }
          else if (box.lastElementChild !== row) box.appendChild(row);
        };
        const up = function () {
          document.removeEventListener('pointermove', move);
          document.removeEventListener('pointerup', up);
          document.removeEventListener('pointercancel', up);
          row.classList.remove('dragging');
          const names = Array.prototype.slice.call(box.querySelectorAll('[data-ptype]')).map(function (r) { return r.dataset.ptype; });
          ptypeApplyOrder(names);
          // 序号按新顺序刷新（不重建弹层，滚动位置不跳）
          Array.prototype.slice.call(box.querySelectorAll('[data-ptype] .pt-idx')).forEach(function (sp, i) {
            sp.textContent = String(i + 1);
          });
          if (sb) sb.scrollTop = startScroll;
          UI.toast('顺序已保存：录题选项、题库筛选都按这个顺序', 2000);
        };
        document.addEventListener('pointermove', move, { passive: false });
        document.addEventListener('pointerup', up);
        document.addEventListener('pointercancel', up);
      });
    });
  }

  function ptypeMgrSheet() {
    const list = PracticeTypes.list();
    const rows = list.map(function (t, i) {
      return '<div class="row between" data-ptype="' + esc(t) + '" style="padding:7px 2px;border-bottom:0.5px solid var(--line);align-items:center;gap:6px">' +
        '<span class="drag-h" title="按住拖动排序">⋮⋮</span>' +
        '<span class="pt-idx muted" style="flex:none;width:15px;font-size:12px;text-align:right">' + (i + 1) + '</span>' +
        '<span style="font-size:14px;font-weight:600;flex:1">' + esc(t) + '</span>' +
        '<button class="small" style="color:var(--brand);font-weight:600" data-act="ptype:rename" data-v="' + esc(t) + '">改名</button>' +
        '<button class="small" style="color:#b3261e;font-weight:600" data-act="ptype:del" data-v="' + esc(t) + '">删除</button></div>';
    }).join('');
    UI.sheet({
      title: '练习类型（' + list.length + ' 个）',
      body: '<p class="muted" style="margin-bottom:8px">录题时的「练习类型」选项和题库筛选都用这份列表；改名会同步改已标这个类型的题。<b>按住左侧 ⋮⋮ 上下拖，可以自定义顺序</b>（第 1 个排最前）。</p>' +
        (rows ? '<div id="ptypeList">' + rows + '</div>' : '<div class="empty small" style="padding:14px">还没有练习类型，先在下面加一个</div>') +
        '<div class="row mt12" style="gap:8px">' +
          '<input class="input" id="ptypeNew" placeholder="新类型名，如：周周练" style="flex:1">' +
          '<button class="btn primary" data-act="ptype:add" style="white-space:nowrap">＋ 添加</button>' +
        '</div>' +
        '<button class="btn ghost block mt8" data-act="ptype:reset">恢复默认 5 个</button>',
      onMount: function (root) { ptypeWireDrag(root); }
    });
  }
  /* ---- 考点管理：全库考点列表，勾选后批量合并 / 批量删除 ----
   * v1.29.0：搜索栏 + 按单元分组（每组可全选）+ 已选课时的考点排前面 + 一键筛出疑似垃圾考点
   * v1.30.0：长按单元卡的考点进来只看这个单元的考点；勾选后不再跳回顶部（保持滚动位置和搜索框焦点） */
  async function pointMgrSheet(presetId, scopeUnit) {
    const sbj = S.bank.subject !== '全部' ? S.bank.subject : S.defaults.subject;
    const gd = S.bank.grade !== '全部' ? S.bank.grade : S.defaults.grade;
    const pts = (await DB.all('points')).filter(function (p) { return p.subject === sbj && p.grade === gd; })
      .sort(function (a, b) { return (b.count || 0) - (a.count || 0) || a.name.localeCompare(b.name, 'zh'); });
    S._pm = { pts: pts, sel: {}, kw: '', junk: false, preset: presetId || '', scope: scopeUnit || '' };
    if (presetId) S._pm.sel[presetId] = 1;   // 长按进来的：该考点已预选
    pointMgrDraw(true);
  }

  /** 当前范围内的考点（长按某单元进来的只看这个单元；名字后缀写了别的单元的不算本单元） */
  function pointMgrBase() {
    const st = S._pm;
    if (!st || !st.scope) return st ? st.pts : [];
    return st.pts.filter(function (p) {
      const pu = pointUnitOf(p);
      if (pu) return pu === st.scope;                     // v1.32.0：以后缀/推定为谁，就只归谁
      return (p.units || []).indexOf(st.scope) >= 0;
    });
  }

  /** 考点管理列表渲染：按单元分组；返回 { html, n } */
  function pointMgrRows() {
    const st = S._pm;
    const kw = st.kw.trim().toLowerCase();
    const hits = lessonPointHits();
    let list = pointMgrBase().filter(function (p) {
      if (kw && (p.name || '').toLowerCase().indexOf(kw) < 0 && ((p.units || []).join(' ') || '').toLowerCase().indexOf(kw) < 0) return false;
      if (st.junk && !junkPointName(p.name)) return false;
      return true;
    });
    const groups = [];
    const byUnit = {};
    list.forEach(function (p) {
      const hit = S.bank.lesson && hits[p.name] ? 1 : 0;
      const u = hit ? '⏱ ' + S.bank.lesson + '（已选课时）' : pointGroupUnit(p);
      const g = byUnit[u] || (byUnit[u] = { t: u, pts: [], hit: hit });
      g.pts.push(p);
      if (hit) g.hit = 1;
    });
    // 已选课时的组排最前 → 组内按名字相近排序
    Object.keys(byUnit).sort(function (a, b) {
      const ha = byUnit[a].hit, hb = byUnit[b].hit;
      if (ha !== hb) return hb - ha;
      const ia = unitIdxOf(a.replace(/^⏱ [^（]*（已选课时）$/, '')), ib = unitIdxOf(b);
      if (ia !== ib) return ia - ib;
      return a.localeCompare(b, 'zh');
    }).forEach(function (u) {
      const g = byUnit[u];
      g.pts.sort(function (a, b) { return a.name.localeCompare(b.name, 'zh'); });
      groups.push(g);
    });
    /* v1.34.0：长按某个考点进来时，把它单独提到最上面一行，本单元的其他考点紧跟在后面
       （原来它埋在按名字排序的组里，老师得自己找） */
    let presetPts = [];
    if (st.preset) {
      const pi = groups.findIndex(function (g) { return g.pts.some(function (p) { return p.id === st.preset; }); });
      if (pi >= 0) {
        const p = groups[pi].pts.find(function (x) { return x.id === st.preset; });
        presetPts = [p];
        groups[pi].pts = groups[pi].pts.filter(function (x) { return x.id !== st.preset; });
        const sameUnit = groups[pi];
        if (!sameUnit.pts.length) groups.splice(pi, 1);
        else { groups.splice(pi, 1); groups.unshift(sameUnit); }   // 本单元的组排第二
        groups.unshift({ t: '🎯 长按选中的考点', pts: presetPts, hit: 0, preset: true });
      }
    }
    const rows = groups.map(function (g) {
      const items = g.pts.map(function (p) {
        const on = !!st.sel[p.id];
        return '<div class="list-item" data-act="pm:sel" data-id="' + p.id + '">' +
          '<span class="qno" style="' + (on ? 'background:var(--brand);color:#fff' : '') + ';flex-shrink:0">' + (on ? '✓' : '') + '</span>' +
          '<div class="li-main"><div class="li-t">' + esc(p.name) + '</div>' +
          '<div class="li-s">' + (p.count || 0) + ' 题' + ((p.units || []).length > 1 ? ' · ' + esc(p.units.join('、')) : '') +
            (!((p.units || []).length) ? ' · <span style="color:var(--warn)">按名字归入本单元</span>' : '') + '</div></div>' +
          '<button class="small" style="color:var(--brand);flex-shrink:0;font-weight:600;padding:6px 10px" data-act="pm:edit" data-id="' + p.id + '">改</button></div>';
      }).join('');
      const allOn = g.pts.every(function (p) { return st.sel[p.id]; });
      return '<div class="pm-grp"><div class="row between" style="align-items:center;margin:8px 2px 2px">' +
        '<b style="font-size:13px;color:var(--ink-2)">' + esc(g.t) + ' · ' + g.pts.length + '</b>' +
        (g.preset ? '' : '<button class="small" style="color:var(--brand);font-weight:600;padding:4px 8px" data-act="pm:selGrp" data-u="' + esc(g.t) + '">' + (allOn ? '取消本组' : '全选本组') + '</button>') +
        '</div>' + items + '</div>';
    });
    return { html: rows.join(''), n: list.length };
  }

  function pointMgrDraw(keepSearch) {
    const st = S._pm;
    if (!st) return;
    const sel = st.sel;
    const n = Object.keys(sel).length;
    const base = pointMgrBase();
    const junkN = base.filter(function (p) { return junkPointName(p.name); }).length;
    // 重绘前记住列表滚动位置 / 搜索框焦点，勾选一个考点后不要跳回顶部
    const oldList = document.getElementById('pmList');
    const oldTop = oldList ? oldList.scrollTop : 0;
    const oldInput = document.getElementById('pmSearch');
    const hadFocus = !!(oldInput && document.activeElement === oldInput);
    const caret = oldInput && oldInput.selectionStart != null ? oldInput.selectionStart : null;
    const rowsRes = pointMgrRows();
    const body =
      '<div class="search" style="margin:0 0 8px">' +
        '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>' +
        '<input id="pmSearch" placeholder="搜考点 / 单元名" value="' + esc(st.kw || '') + '">' +
      '</div>' +
      '<p class="muted" style="margin-bottom:8px">' +
        (st.scope ? '当前只看 <b>' + esc(st.scope) + '</b> 的考点（' + base.length + ' 个）' +
          '<button class="small" style="color:var(--brand);font-weight:600;margin-left:6px" data-act="pm:scopeAll">看全部考点</button>'
          : '勾选考点后可批量合并（把相近的几个并成一个）或删除（题目一起删，删错不可恢复）；点右侧「改」可单独改考点名字和所属单元；<b>长按考点也能从这里批量操作</b>。共 ' + base.length + ' 个考点') +
        '<button class="small" style="color:var(--brand);font-weight:600;margin-left:6px" data-act="pm:junk">' +
          (st.junk ? '✓ 只看垃圾考点（' + junkN + '）' : '🧹 只看垃圾考点（' + junkN + '）') + '</button>' +
      '</p>' +
      '<div style="max-height:46vh;overflow:auto;border:1px solid var(--line);border-radius:10px;padding:4px" id="pmList">' +
        (rowsRes.html || '<div class="empty small" style="padding:16px">' +
          (st.junk ? '没找到名字带数字 / 序号的考点' : '没有匹配的考点') + '</div>') + '</div>' +
      '<div class="row" style="gap:8px;margin-top:10px">' +
        '<button class="btn ghost" data-act="pm:all">' + (n && n === base.length ? '清空' : '全选') + '</button>' +
        '<button class="btn soft grow" data-act="pm:merge"' + (n >= 2 ? '' : ' disabled') + '>合并所选（' + n + '）</button>' +
        '<button class="btn danger-soft grow" data-act="pm:del"' + (n ? '' : ' disabled') + '>删除所选（' + n + '）</button>' +
      '</div>';
    UI.sheet({ title: '考点管理' + (st.scope ? ' · ' + st.scope : ''), body: body });
    const list = document.getElementById('pmList');
    if (list) list.scrollTop = oldTop;          // 勾选/筛选后停在原处，接着往下看
    const input = document.getElementById('pmSearch');
    if (input) {
      input.addEventListener('input', function () {
        st.kw = input.value.trim();
        const box = document.getElementById('pmList');
        if (box) {
          const keepTop = box.scrollTop;
          const res = pointMgrRows();
          box.innerHTML = res.html || '<div class="empty small" style="padding:16px">没有匹配的考点</div>';
          box.scrollTop = keepTop;
        }
      });
      if (hadFocus || keepSearch) {
        try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); }
        if (caret != null) input.setSelectionRange(caret, caret);
        else input.setSelectionRange(input.value.length, input.value.length);
      }
    }
  }

  /** 只刷新勾选状态和按钮（不动列表 DOM，所以不会跳回顶部） */
  function pmPaintSelection() {
    const st = S._pm;
    if (!st) return;
    const root = sheetRoot;
    const list = document.getElementById('pmList');
    if (list) {
      [].forEach.call(list.querySelectorAll('[data-act="pm:sel"]'), function (row) {
        const on = !!st.sel[row.dataset.id];
        const box = row.querySelector('.qno');
        if (!box) return;
        box.style.background = on ? 'var(--brand)' : '';
        box.style.color = on ? '#fff' : '';
        box.textContent = on ? '✓' : '';
      });
      [].forEach.call(list.querySelectorAll('[data-act="pm:selGrp"]'), function (btn) {
        const grp = btn.closest('.pm-grp');
        if (!grp) return;
        const rows = grp.querySelectorAll('[data-act="pm:sel"]');
        let all = rows.length > 0;
        [].forEach.call(rows, function (r) { if (!st.sel[r.dataset.id]) all = false; });
        btn.textContent = all ? '取消本组' : '全选本组';
      });
    }
    const n = Object.keys(st.sel).length;
    const base = pointMgrBase();
    const q = function (act) { return root.querySelector('[data-act="' + act + '"]'); };
    const allBtn = q('pm:all'), mergeBtn = q('pm:merge'), delBtn = q('pm:del');
    if (allBtn) allBtn.textContent = (n && n === base.length) ? '清空' : '全选';
    if (mergeBtn) { mergeBtn.textContent = '合并所选（' + n + '）'; mergeBtn.disabled = n < 2; }
    if (delBtn) { delBtn.textContent = '删除所选（' + n + '）'; delBtn.disabled = !n; }
  }


  /* ---- 题库页「全部考点」快速筛选：搜索 + 按单元分组（单元 → 名字相近），点选即生效 ---- */
  function pointPickDraw() {
    const st = S._pp;
    if (!st) return;
    const kw = st.kw.trim().toLowerCase();
    const names = Object.keys(distinctVals(S.cache.bankQ || [], function (q) {
      return qPointsOf(q).map(function (p) { return p.name; });
    }));
    const list = sortPointsAlike(names).filter(function (n) { return !kw || n.toLowerCase().indexOf(kw) >= 0; });
    const groups = {}; const order = [];
    list.forEach(function (n) {
      const p = (S.cache.pointsByName || {})[n];
      // v1.30.0：库里没单元、但名字后缀写着「第几单元 / 某单元名」的，自动归到那个单元
      // v1.34.0：明确标了「无单元」的单列一组，不再混进「未归入单元」
      const u = (p && p.noUnit) ? '无单元' : (pointUnitOf(p) || unitFromPointName(n) || '未归入单元');
      if (!groups[u]) { groups[u] = []; order.push(u); }
      groups[u].push(n);
    });
    // 分组顺序：未归入单元排最前（老师最需要先处理）→ 无单元 → 教材目录顺序
    order.sort(function (a, b) {
      const rank = function (x) { return x === '未归入单元' ? -2 : (x === '无单元' ? -1 : 0); };
      const ra = rank(a), rb = rank(b);
      if (ra !== rb) return ra - rb;
      const ia = unitIdxOf(a), ib = unitIdxOf(b);
      if (ia !== ib) return ia - ib;
      return a.localeCompare(b, 'zh');
    });
    const body =
      '<div class="search" style="margin:0 0 8px">' +
        '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>' +
        '<input id="ppSearch" placeholder="搜考点名" value="' + esc(st.kw || '') + '">' +
      '</div>' +
      '<p class="muted" style="margin:0 2px 8px">考点按「单元 → 内容相近」排列；没标单元的考点按名字里的「第几单元 / 单元名」自动归位；点一个考点就按它筛题，再点一次取消。</p>' +
      '<div style="max-height:52vh;overflow:auto">' +
        (order.map(function (u) {
          return '<div class="row between" style="margin:8px 2px 4px"><b style="font-size:13px;color:var(--ink-2)">' + esc(u) + ' · ' + groups[u].length + '</b></div>' +
            '<div class="chips wrapv">' + groups[u].map(function (n) {
              return '<button class="tag' + (S.bank.point === n ? ' active' : '') + '" data-act="pp:sel" data-v="' + esc(n) + '">' + esc(n) + '</button>';
            }).join('') + '</div>';
        }).join('') || '<div class="empty small" style="padding:16px">没有匹配的考点</div>') +
      '</div>';
    UI.sheet({ title: '全部考点', body: body });
    const input = document.getElementById('ppSearch');
    if (input) {
      input.addEventListener('input', function () {
        st.kw = input.value.trim();
        pointPickDraw();
        const again = document.getElementById('ppSearch');
        if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
      });
    }
  }

  /* =========================================================
   * 全部题目总览页：所有录入题目一页看全，考点/单元/课时标签齐全、配图默认打开
   * ======================================================= */
  PAGES.allq = {
    tab: false,
    topbar() {
      return backBtn() + '<div class="tb-title">全部题目' +
        '<div class="tb-sub">' + ((S.cache.allq || []).length) + ' 道 · 按录入时间倒序</div></div>' +
        undoBtnsHtml();
    },
    async load() {
      const qs = await Store.Questions.list({});
      qs.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
      S.cache.allq = qs;
    },
    html() {
      const kw = (S.allqKw || '').trim().toLowerCase();
      let list = S.cache.allq || [];
      if (kw) {
        list = list.filter(function (q) {
          const units = qUnitsOf(q).join(' ');
          const points = qPointsOf(q).map(p => p.name).join(' ');
          const lessons = qLessonsOf(q).join(' ');
          return [q.text, points, units, lessons, q.type, q.answer, q.batchName].join(' ').toLowerCase().indexOf(kw) >= 0;
        });
      }
      const cap = 200;
      const shown = list.slice(0, cap);
      return '' +
        '<div class="search" style="margin:8px 0 10px">' +
          '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>' +
          '<input id="allqSearch" placeholder="搜题干、考点、单元、课时、题型" value="' + esc(S.allqKw || '') + '">' +
        '</div>' +
        '<div class="row between" style="margin:0 4px 8px"><span class="muted">共 ' + list.length + ' 道' +
          (list.length > cap ? '（显示前 ' + cap + ' 道，可搜索缩小范围）' : '') + '</span></div>' +
        '<div id="allqList">' +
          (shown.length
            ? shown.map(function (q) { return questionCard(q); }).join('')
            : '<div class="empty"><b>' + (kw ? '没有匹配的题目' : '题库还是空的') + '</b>' + (kw ? '换个关键词试试' : '去拍一张练习册吧') + '</div>') +
        '</div>';
    },
    after() {
      const input = document.getElementById('allqSearch');
      if (input) {
        input.addEventListener('input', function () {
          S.allqKw = input.value.trim();
          const page = PAGES.allq;
          const list = document.getElementById('allqList');
          if (list) {
            // 与 html() 同一段列表逻辑，就地重渲染
            const kw = S.allqKw.trim().toLowerCase();
            let qs = S.cache.allq || [];
            if (kw) {
              qs = qs.filter(function (q) {
                return [q.text, qPointsOf(q).map(p => p.name).join(' '), qUnitsOf(q).join(' '), qLessonsOf(q).join(' '), q.type, q.answer, q.batchName].join(' ').toLowerCase().indexOf(kw) >= 0;
              });
            }
            const cap = 200;
            list.innerHTML = (qs.slice(0, cap).map(function (q) { return questionCard(q); }).join('')) ||
              '<div class="empty"><b>没有匹配的题目</b>换个关键词试试</div>';
          }
        });
      }
    }
  };

  /** 批量模式底部操作条 */
  function batchBarHtml() {
    const n = Object.keys(S.batch.set).length;
    const ids = S.cache.bankListIds || [];
    const all = ids.length > 0 && ids.every(function (id) { return S.batch.set[id]; });
    return '<div class="bottombar">' +
      '<div class="bb-info">已选<br>' + n + ' 题</div>' +
      '<button class="btn ghost sm" data-act="batch:all">' + (all ? '取消全选' : '全选') + '</button>' +
      '<button class="btn soft sm" data-act="batch:point"' + (n ? '' : ' disabled') + '>改考点</button>' +
      '<button class="btn soft sm" data-act="batch:basket"' + (n ? '' : ' disabled') + '>入组卷</button>' +
      '<button class="btn danger-soft sm" data-act="batch:del"' + (n ? '' : ' disabled') + '>删除</button>' +
      '<button class="btn primary sm" data-act="batch:done">完成</button>' +
    '</div>';
  }

  /** Blob → dataURI（配图添加用） */
  function blobToDataURL(blob) {
    return new Promise(function (resolve, reject) {
      const r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error || new Error('读取图片失败')); };
      r.readAsDataURL(blob);
    });
  }

  /* =========================================================
   * 考点详情
   * ======================================================= */
  PAGES.point = {
    tab: true,
    topbar(p) {
      return backBtn() + '<div class="tb-title">考点' +
        '<div class="tb-sub">' + esc((S.cache.point && S.cache.point.name) || '') + '</div></div>' +
        '<button class="tb-btn text" data-act="point:more">管理</button>';
    },
    async load(p) {
      const point = await DB.get('points', p.id);
      const list = point ? await Store.Questions.list({ pointId: point.id }) : [];
      S.cache.point = point ? Object.assign({}, point, { count: list.length }) : null;
      S.cache.pointList = list;
    },
    html() {
      const p = S.cache.point;
      if (!p) return '<div class="empty">考点不存在</div>';
      const list = S.cache.pointList || [];
      return '' +
        '<section class="card" style="background:linear-gradient(135deg,#eef2ff,#f7f5ff);box-shadow:none">' +
          '<div class="row between"><div>' +
            '<div style="font-size:17px;font-weight:800">' + esc(p.name) + '</div>' +
            '<div class="muted mt8">' + esc(p.subject) + ' · ' + esc(p.grade) + '</div>' +
          '</div>' +
          '<div style="text-align:center"><div style="font-size:24px;font-weight:800;color:var(--brand)">' + list.length + '</div>' +
            '<div class="muted">道题</div></div>' +
          '</div>' +
          '<div class="row mt12" style="gap:8px">' +
            '<button class="btn soft grow sm" data-act="point:review" data-id="' + p.id + '">复习这个考点</button>' +
            '<button class="btn ghost grow sm" data-act="point:rename" data-id="' + p.id + '">重命名</button>' +
          '</div>' +
          ((p.aliases || []).length
            ? '<p class="muted" style="margin-top:10px">已合并别名：' + esc((p.aliases || []).join('、')) + '</p>'
            : '') +
        '</section>' +

        '<section class="card">' +
          '<div class="card-h"><h3>学生掌握情况</h3>' +
            '<span class="muted">' + (p.mastery && p.mastery.note ? esc(Util.cut(p.mastery.note, 16)) : '标记后复习时优先练薄弱考点') + '</span></div>' +
          '<div class="chips" style="padding-bottom:0">' +
            Store.Mastery.LEVELS.map(function (m) {
              return '<button class="tag' + (Store.Mastery.levelOf(p) === m[0] ? ' active' : '') + '" data-act="point:mastery" data-v="' + m[0] + '">' + m[1] + '</button>';
            }).join('') +
            '<button class="tag" data-act="point:masternote">✎ 备注</button>' +
          '</div>' +
        '</section>' +

        (list.length
          ? list.map(function (q) { return questionCard(q); }).join('')   /* v1.32.0：显示考点标签，点了就和录入时一样能改考点 / 确认 */
          : '<div class="empty"><b>这个考点下还没有题目</b></div>');
    }
  };

  /* =========================================================
   * 复习页
   * ======================================================= */
  PAGES.review = {
    tab: true,
    topbar() {
      if (S.review && S.review.started && !S.review.done) {
        return backBtn() + '<div class="tb-title">复习中</div>' +
          '<button class="tb-btn text" data-act="review:quit">结束</button>';
      }
      return '<div class="tb-title">复习' +
        '<div class="tb-sub">随机抽题 · 隐藏答案自测</div></div>';
    },
    async load() {
      S.cache.reviewStats = await Store.stats();
      // 从考点详情点“复习这个考点”进来时，自动开一组
      if (S.params.pointId && S.params.auto) {
        S.params.auto = false;
        await prepareReview(S.params.pointId);
      }
    },
    html() {
      if (S.review) return reviewRunningHtml();
      return reviewSetupHtml();
    }
  };

  function reviewSetupHtml() {
    const s = S.cache.reviewStats || { due: 0, questions: 0, wrong: 0, mastered: 0 };
    const cfg = S.reviewCfg;
    const subj = ['全部'].concat(CONFIG.subjects).map(function (x) {
      return '<button class="tag' + (cfg.subject === x ? ' active' : '') + '" data-act="review:subject" data-v="' + x + '">' + x + '</button>';
    }).join('');
    const scopes = [['due', '待复习 ' + s.due], ['wrong', '错题本 ' + s.wrong], ['weak', '薄弱考点'], ['all', '全部 ' + s.questions]];
    const scopeChips = scopes.map(function (p) {
      return '<button class="tag' + (cfg.scope === p[0] ? ' active' : '') + '" data-act="review:scope" data-v="' + p[0] + '">' + p[1] + '</button>';
    }).join('');
    const limits = [5, 10, 20].map(function (n) {
      return '<button class="tag' + (cfg.limit === n ? ' active' : '') + '" data-act="review:limit" data-v="' + n + '">' + n + ' 题</button>';
    }).join('');

    return '' +
      '<section class="hero" style="margin-top:8px;background:linear-gradient(135deg,#0f9d76,#39c08d)">' +
        '<div class="h1">今天复习 ' + Math.min(cfg.limit, Math.max(s.due, 0)) + ' 题？</div>' +
        '<div class="h2">先自己想，再翻答案，最后标记掌握情况</div>' +
        '<div class="hero-stats"><div><b>' + s.due + '</b><span>待复习</span></div>' +
          '<div><b>' + s.mastered + '</b><span>已掌握</span></div>' +
          '<div><b>' + s.wrong + '</b><span>错题</span></div>' +
          '<div><b>' + s.questions + '</b><span>总题量</span></div></div>' +
      '</section>' +
      '<section class="card">' +
        '<div class="card-h"><h3>范围</h3></div>' +
        '<div class="chips">' + subj + '</div>' +
        '<div class="chips">' + scopeChips + '</div>' +
        '<div class="chips">' + limits + '</div>' +
        '<button class="btn primary lg block mt12" data-act="review:start">开始复习</button>' +
      '</section>' +
      '<section class="card">' +
        '<div class="card-h"><h3>组卷</h3><span class="muted">按考点 / 单元筛选 · 可锁题型</span></div>' +
        '<button class="btn soft block" data-act="rv:pbuild">🎯 按考点 / 单元组卷</button>' +
        '<p class="muted" style="margin:8px 2px 0">选好考点（或单元）并锁定题型，自动抽题成卷直接打印；也可以先筛出来手动勾题入卷。</p>' +
      '</section>' +
      '<section class="card flat" style="background:#fff">' +
        '<p class="muted" style="line-height:1.7">标记“已掌握”后，按 1 / 2 / 4 / 7 / 15 / 30 天的间隔安排下次复习；标记“待复习”会回到错题本。</p>' +
      '</section>';
  }

  function reviewRunningHtml() {
    const r = S.review;
    if (r.done) {
      const total = r.ok + r.again;
      return '<div class="review-stage">' +
        '<div class="review-card" style="justify-content:center;text-align:center">' +
          '<div style="font-size:40px;margin-bottom:8px">🎉</div>' +
          '<h2 style="font-size:18px">这一组完成了</h2>' +
          '<p class="muted mt8">共 ' + total + ' 题 · 已掌握 ' + r.ok + ' · 待复习 ' + r.again + '</p>' +
          '<button class="btn primary block mt16" data-act="review:again">再来一组</button>' +
          '<button class="btn ghost block mt8" data-act="goto" data-to="home">回到首页</button>' +
        '</div></div>';
    }
    const q = r.queue[r.idx];
    const pct = Math.round((r.idx / r.queue.length) * 100);
    return '<div class="review-progress"><span class="muted">' + (r.idx + 1) + '/' + r.queue.length + '</span>' +
      '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
      '<span class="chip brand">' + esc(q.pointName || '未分类') + '</span></div>' +
      '<div class="review-stage"><div class="review-card">' +
        '<div class="row" style="gap:6px;margin-bottom:12px">' +
          '<span class="chip gray">' + esc(q.type) + '</span>' +
          '<span class="chip gray">难度 ' + q.difficulty + '</span>' +
          (q.wrongCount ? '<span class="chip warn">错 ' + q.wrongCount + ' 次</span>' : '') +
        '</div>' +
        '<div class="review-q">' + esc(q.text) + optionsHtml(q) + '</div>' +
        '<div class="grow"></div>' +
        (r.revealed
          ? '<div class="review-ans">' +
              '<div class="solution-box" style="margin:0"><b>解题思路</b>' + esc(q.solution || '（暂无思路，可稍后补充）') + '</div>' +
              (q.answer ? '<p class="mt8" style="font-size:14px"><b style="color:var(--ok)">答案：</b>' + esc(q.answer) + '</p>' : '') +
            '</div>'
          : '<p class="muted" style="text-align:center">先在心里做一遍，再点下面看思路</p>') +
        '<div class="mt16">' +
          (r.revealed
            ? '<div class="row" style="gap:10px">' +
                '<button class="btn danger-soft grow lg" data-act="review:mark" data-v="again">还要复习</button>' +
                '<button class="btn ok-soft grow lg" data-act="review:mark" data-v="ok">已掌握</button>' +
              '</div>'
            : '<button class="btn primary block lg" data-act="review:reveal">显示思路 / 答案</button>') +
          '<button class="btn soft block mt8" data-act="review:gen">举一反三 · 再出几道同类题</button>' +
          '<button class="btn ghost block mt8" data-act="review:next">跳过这题</button>' +
        '</div>' +
      '</div></div>';
  }

  /* =========================================================
   * 设置页
   * ======================================================= */
  PAGES.settings = {
    tab: true,
    topbar() {
      return '<div class="tb-title">我的' +
        '<div class="tb-sub">识别与 AI 配置、数据管理</div></div>';
    },
    async load() {
      S.cache.settingsStats = await Store.stats();
    },
    html() {
      const st = S.cache.settingsStats || {};
      const ocr = CONFIG.ocr, llm = CONFIG.llm;
      const cv = S._catVersion || S.defaults.version;
      const catList = Catalog.get(S.defaults.subject, S.defaults.grade, S.defaults.term, cv);
      const custom = Catalog.hasCustom(S.defaults.subject, S.defaults.grade, S.defaults.term, cv);
      const providerOpts = [['tesseract', 'Tesseract.js（免费·纯前端）'], ['baidu', '百度 OCR（需 Key）'],
        ['tencent', '腾讯云 OCR（需 Key）'], ['manual', '关闭识别（手动输入）']].map(function (p) {
        return '<option value="' + p[0] + '"' + (ocr.provider === p[0] ? ' selected' : '') + '>' + p[1] + '</option>';
      }).join('');

      return '' +
        '<section class="card" style="margin-top:8px">' +
          '<div class="row between"><div><div style="font-weight:700">' + (st.questions || 0) + ' 道题 · ' + (st.points || 0) + ' 个考点 · ' +
            (st.images || 0) + ' 张配图</div>' +
            '<p class="muted mt4" style="font-size:12px">配图只存本机、不上云——各设备数量不同时，用「导出 / 导入」把图搬齐</p></div>' +
            '<span class="chip brand">v' + CONFIG.app.version + '</span></div>' +
        '</section>' +

        '<div class="sec-title">默认学科 / 年级</div>' +
        '<section class="card">' +
          '<div class="row" style="gap:8px">' +
            '<select class="select" id="defSubject" style="flex:1">' +
              CONFIG.subjects.map(function (x) { return '<option' + (S.defaults.subject === x ? ' selected' : '') + '>' + x + '</option>'; }).join('') +
            '</select>' +
            '<select class="select" id="defGrade" style="flex:1">' +
              CONFIG.grades.map(function (x) { return '<option' + (S.defaults.grade === x ? ' selected' : '') + '>' + x + '</option>'; }).join('') +
            '</select>' +
          '</div>' +
          '<p class="muted mt8">新建题目时会用这两项作为默认值</p>' +
        '</section>' +

        '<div class="sec-title">文字识别（OCR）</div>' +
        '<section class="card">' +
          '<div class="field"><label>识别方式</label>' +
            '<select class="select" data-change="settings:provider">' + providerOpts + '</select></div>' +
          (ocr.provider === 'baidu' || ocr.provider === 'tencent'
            ? '<div class="field"><label>代理地址（server/ocr-proxy.mjs）</label>' +
                '<input class="input code" id="cfgProxy" value="' + esc(ocr.proxyUrl) + '" placeholder="http://localhost:8787/api/ocr"></div>' +
              '<p class="muted">云 OCR 的 Key 请写在代理服务的环境变量里（见 README），前端不保存密钥。</p>'
            : '<p class="muted">Tesseract.js 在手机浏览器本地跑，首次识别需下载中文模型（约 15MB）。识别速度约 5–15 秒/张。</p>') +
        '</section>' +

        '<div class="sec-title">AI 归类（大模型）</div>' +
        '<section class="card">' +
          '<div class="row between" style="margin-bottom:10px">' +
            '<span style="font-weight:600;font-size:14px">启用大模型归类</span>' +
            '<label class="switch"><input type="checkbox" id="cfgLlmEnabled"' + (llm.enabled ? ' checked' : '') + ' data-change="settings:llm"></label>' +
          '</div>' +
          '<div class="field"><label>接口地址（OpenAI 兼容）</label>' +
            '<input class="input code" id="cfgBaseUrl" value="' + esc(llm.baseUrl) + '" placeholder="https://api.deepseek.com/v1"></div>' +
          '<div class="field"><label>模型名</label>' +
            '<input class="input code" id="cfgModel" value="' + esc(llm.model) + '" placeholder="deepseek-chat"></div>' +
          '<div class="field"><label>API Key（只存本机）</label>' +
            '<input class="input code" id="cfgApiKey" type="password" value="' + esc(llm.apiKey) + '" placeholder="sk-..."></div>' +
          '<div class="row" style="gap:8px">' +
            '<button class="btn ghost grow" data-act="settings:test">测试连接</button>' +
            '<button class="btn primary grow" data-act="settings:save">保存配置</button>' +
          '</div>' +
          '<p class="muted mt8">不填也能用：会降级为内置的关键词规则归类，准确率一般，适合先跑通流程。</p>' +
        '</section>' +

        '<div class="sec-title">教材目录</div>' +
        '<section class="card">' +
          '<div class="row between" style="margin-bottom:8px">' +
            '<span class="small" style="font-weight:600">' + esc(S.defaults.subject + ' · ' + S.defaults.grade + S.defaults.term) + '</span>' +
            '<select class="select" style="width:auto;min-height:36px;padding:4px 8px;font-size:13px" data-change="settings:catVersion">' +
              Catalog.versions.map(function (v) {
                return '<option' + (cv === v ? ' selected' : '') + '>' + v + '</option>';
              }).join('') +
            '</select>' +
          '</div>' +
          '<textarea class="textarea" id="catText" style="min-height:160px">' + esc(Catalog.toText(catList)) + '</textarea>' +
          '<p class="muted mt8">每行一个单元，保存后拍照页 / 题库页即用此目录（仅对 ' +
            esc(S.defaults.subject + ' · ' + S.defaults.grade + S.defaults.term + ' · ' + cv) + ' 生效' + (custom ? '，当前已自定义' : '') + '）。</p>' +
          '<div class="row mt8" style="gap:8px">' +
            '<button class="btn ghost grow" data-act="settings:catreset">恢复默认</button>' +
            '<button class="btn primary grow" data-act="settings:catsave">保存目录</button>' +
          '</div>' +
        '</section>' +

        '<section class="card">' +
          '<div class="card-h"><h3>每单元的课时</h3></div>' +
          '<p class="muted" style="margin-bottom:6px">给单元配上课时后，系统会按考点自动把该单元没课时的题归到对应课时；判断不出的，去题库该单元卡点「分配课时」按考点批量归（可选「无」）。题库里已经用过的课时会自动配对进来。</p>' +
          catList.map(function (u) {
            const ls = Catalog.lessonsOf(S.defaults.subject, S.defaults.grade, S.defaults.term, cv, u);
            return '<div class="row between" style="padding:8px 2px;border-bottom:0.5px solid var(--line);align-items:center;gap:8px">' +
              '<span style="font-size:13.5px;font-weight:600;flex-shrink:0;max-width:40%">' + esc(u) + '</span>' +
              '<span style="flex:1;text-align:right;overflow:hidden">' + (ls.length
                ? '<span class="muted" style="font-size:12.5px">' + esc(ls.join('、')) + '</span>'
                : '<span class="muted" style="font-size:12.5px">未设置课时</span>') + '</span>' +
              '<button class="btn ghost sm" data-act="settings:lessonsEdit" data-unit="' + esc(u) + '">✎ 课时</button></div>';
          }).join('') +
        '</section>' +

        '<section class="card">' +
          '<div class="card-h"><h3>练习类型</h3>' +
            '<button class="small" style="color:var(--brand);font-weight:600" data-act="ptype:mgr">✎ 管理</button></div>' +
          '<p class="muted" style="margin-bottom:6px">录题时「练习类型」的选项和题库筛选都来自这里。不需要的可以删，也可以自己加（如「周周练」「错题重做」）。</p>' +
          '<div class="chips wrapv">' + PracticeTypes.list().map(function (t) {
            return '<span class="chip gray">' + esc(t) + '</span>';
          }).join('') + '</div>' +
        '</section>' +

        '<div class="sec-title">数据</div>' +
        '<section class="card">' +
          '<div class="card-h"><h3>手机 ↔ 电脑同步</h3></div>' +
          '<button class="btn ghost block" data-act="data:syncUp">备份本机数据到电脑</button>' +
          '<button class="btn ghost block mt8" data-act="data:syncDown">从电脑恢复 / 合并到本机</button>' +
          '<p class="muted mt8">需与电脑连同一 Wi-Fi 且电脑上的服务在运行。恢复采用合并方式：相同题目覆盖为电脑版本，本机新增的题目保留。</p>' +
          '<p class="muted mt8" id="syncSizeLine">数据体积估算中…</p>' +
        '</section>' +
        '<section class="card">' +
          '<div class="card-h"><h3>自动同步（只同步文字，不同步配图）</h3></div>' +
          '<div class="row between" style="margin-bottom:8px">' +
            '<span class="small" style="font-weight:600">关闭云同步（不占云资源）</span>' +
            '<label class="switch"><input type="checkbox" id="syncOff"' +
              (localStorage.getItem('tiku.nosync') === '1' ? ' checked' : '') +
              ' data-change="sync:toggle"></label>' +
          '</div>' +
          syncStatusHtml() +
          '<button class="btn ghost block" data-act="sync:now">立即同步一次</button>' +
          '<button class="btn ghost block mt8" data-act="sync:diag">🩺 同步自检（卡在哪一步）</button>' +
          '<button class="btn ghost block mt8" data-act="sync:devices">查看云端各设备 / 题数</button>' +
          '<div class="row mt8" style="gap:8px;align-items:center">' +
            '<input class="input" id="syncDevName" value="' + esc((window.CloudSync && window.CloudSync.deviceName()) || '') + '" style="flex:1" placeholder="这台设备叫什么（如 手机 / 办公室电脑）">' +
            '<button class="btn soft" data-act="sync:rename" style="white-space:nowrap">改名</button>' +
          '</div>' +
          '<p class="muted mt8">保存题库后自动把题目文字（含考点、答案、删除记录）写到云端，另一台设备打开就自动并过来；配图体积太大不上云——要看图时，回原来那台设备点「导出数据」，在这台「导入 JSON」把图带过来。</p>' +
        '</section>' +
        '<section class="card">' +
          '<div class="card-h"><h3>教室桌面消息球</h3></div>' +
          '<div class="row between" style="margin-bottom:8px">' +
            '<span class="small" style="font-weight:600">把这台电脑当教室桌面（普通页也显示 ✉ 球）</span>' +
            '<label class="switch"><input type="checkbox" id="roomDesktop"' + (S.room.desktop ? ' checked' : '') +
              ' data-change="room:desktop"></label></div>' +
          '<p class="muted" style="margin-bottom:8px">开启后，不用进投屏页，任何页面右下角都有橙红 ✉ 球，学生点开看消息、确认或回复。收到学生反馈时手机上的 📢 球会亮数字。</p>' +
          '<button class="btn ghost block" data-act="room:open">✉ 打开消息球</button>' +
          '<button class="btn ghost block mt8" data-act="room:autostart">🚀 一键安装开机自启（希沃免键盘）</button>' +
          '<button class="btn soft block mt8" data-act="room:copyStartup">📋 备用：复制启动文件夹地址</button>' +
          '<p class="muted mt8">希沃一体机不用键盘：点「一键安装」下载 .vbs → 在下载列表里<b>点两下</b>它，脚本会<b>先打开桌面球窗口，再把自己放进开机启动</b>，随后弹出的英文提示点「确定」关掉即可。<b>桌面球是独立小窗口，可用手指拖动到屏幕任意位置</b>：平时是一个安静的小圆点，老师一发消息它就放大、闪红光、弹出数字——点它看消息、确认或回复。不用 Win+R，也不用找文件夹，会用你默认的 Edge，不会再跳出 Chrome。若 Windows 提示「来自 Internet」，点「更多信息 → 仍要运行」；若点两下后一直没看到球，点上方「✉ 打开消息球」先看消息，再用备用按钮复制启动文件夹地址，在文件资源管理器地址栏粘贴，把下载的文件放进去即可。</p>' +
        '</section>' +
        '<section class="card">' +
          '<div class="card-h"><h3>数据码同步（不用连同一 Wi-Fi）</h3></div>' +
          '<button class="btn ghost block" data-act="dcode:gen">📤 生成数据码</button>' +
          '<button class="btn ghost block mt8" data-act="dcode:import">📥 粘贴数据码导入</button>' +
          '<p class="muted mt8">手机拍照录的题、电脑导入的题，用一串文字码互相搬：一端生成 → 微信发给自己 → 另一端粘贴导入。适合随时把两端题库合并成一样。同步后的数据都存在各自本机浏览器里，不上云；只有讲评包才上传云端。</p>' +
        '</section>' +
        '<section class="card">' +
          '<button class="btn ghost block" data-act="data:export">导出全部数据（JSON）</button>' +
          '<button class="btn ghost block mt8" data-act="data:import">导入 JSON</button>' +
          '<button class="btn ghost block mt8" data-act="data:seed">载入示例（苏教版五上练习）</button>' +
          '<button class="btn danger-soft block mt8" data-act="data:clear">清空所有数据</button>' +
          '<p class="muted mt8">数据保存在本机浏览器 IndexedDB 中，换设备/清缓存会丢失，建议定期导出备份。</p>' +
        '</section>' +

        '<section class="card flat" style="background:#fff">' +
          '<div class="kv"><span class="k">图片压缩</span><span class="v">长边 ≤ ' + CONFIG.image.maxSide + 'px</span></div>' +
          '<div class="kv"><span class="k">当前识别方式</span><span class="v">' + esc(ocr.provider) + '</span></div>' +
          '<div class="kv"><span class="k">AI 归类</span><span class="v">' + (AI.enabled() ? esc(llm.model) : '本地规则') + '</span></div>' +
        '</section>';
    },
    after() {
      // 同步数据体积预估：帮助判断备份文件大小（题干小，主要是配图 base64）
      Store.exportAll().then(function (data) {
        const el = document.getElementById('syncSizeLine');
        if (!el) return;
        let bytes = 0, imgs = 0;
        try { bytes = JSON.stringify(data).length; } catch (e) { el.textContent = '数据体积估算失败'; return; }
        (data.questions || []).forEach(function (q) { imgs += (q.images || []).length; });
        const mb = bytes / 1048576;
        el.textContent = '当前数据约 ' + (mb >= 1 ? mb.toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB') +
          '（' + (data.questions || []).length + ' 题、' + imgs + ' 张配图）。备份到电脑的容量上限是 500MB，一般远用不满；数据越大备份越慢，属正常现象。';
      });
    }
  };

  /* =========================================================
   * 组卷页 / 试卷预览页
   * ======================================================= */
  PAGES.paper = {
    tab: true,
    topbar() {
      return backBtn() + '<div class="tb-title">组卷' +
        '<div class="tb-sub">试卷篮 ' + Paper.count() + ' 题</div></div>' +
        (Paper.count() ? '<button class="tb-btn text" data-act="paper:clear">清空</button>' : '');
    },
    async load() {
      S.cache.paperQs = await Paper.questions();
      S.cache.papers = await Store.Papers.list();
    },
    html() {
      const qs = S.cache.paperQs || [];
      let list = qs.map(function (q, i) {
        return '<div class="card flat" style="margin-bottom:8px;background:#fff">' +
          '<div class="row" style="align-items:flex-start;gap:6px">' +
            '<span class="qno">' + (i + 1) + '</span>' +
            '<p class="grow small" style="line-height:1.6">' + esc(Util.cut(q.text, 60)) + '</p>' +
          '</div>' +
          '<div class="row" style="gap:6px;margin-top:8px">' +
            '<span class="chip gray">' + esc(q.type) + '</span>' +
            '<span class="chip brand">' + esc(q.pointName || '') + '</span>' +
            '<span class="grow"></span>' +
            '<button class="btn ghost sm" data-act="paper:up" data-id="' + q.id + '">↑</button>' +
            '<button class="btn ghost sm" data-act="paper:down" data-id="' + q.id + '">↓</button>' +
            '<button class="btn danger-soft sm" data-act="paper:del" data-id="' + q.id + '">移出</button>' +
          '</div>' +
        '</div>';
      }).join('');

      if (!qs.length) {
        list = '<div class="empty"><b>试卷篮是空的</b>在题目卡片上点「加入组卷」，或在题库章节里点「组单元卷」</div>';
      }

      const saved = (S.cache.papers || []).map(function (p) {
        return '<div class="list-item" data-act="paper:view" data-id="' + p.id + '">' +
          '<div class="li-main"><div class="li-t">' + esc(p.title) + '</div>' +
          '<div class="li-s">' + p.questionIds.length + ' 题 · ' + Util.fmtDate(p.createdAt) + '</div></div>' +
          '<button class="btn danger-soft sm" data-act="paper:delSaved" data-id="' + p.id + '">删除</button>' + ARROW + '</div>';
      }).join('');

      return '' +
        '<section class="card">' +
          '<div class="field" style="margin-bottom:0"><label>试卷标题</label>' +
            '<input class="input" id="paperTitle" value="' + esc(S.paperTitle || '单元练习') + '" placeholder="如：多边形的面积 单元练习"></div>' +
        '</section>' +
        list +
        '<div class="row mt12" style="gap:10px">' +
          '<button class="btn ghost grow" data-act="paper:save"' + (qs.length ? '' : ' disabled') + '>保存试卷</button>' +
          '<button class="btn primary grow" data-act="paper:preview"' + (qs.length ? '' : ' disabled') + '>预览 / 打印</button>' +
        '</div>' +
        (saved
          ? '<div class="sec-title">已保存试卷</div><section class="card">' + saved + '</section>'
          : '');
    }
  };

  PAGES.paperView = {
    tab: false,
    topbar() {
      return backBtn() + '<div class="tb-title">试卷预览</div>' +
        '<button class="tb-btn text noprint" data-act="paper:answer">' + (S._pv && S._pv.ans ? '隐藏答案' : '附答案') + '</button>' +
        '<button class="tb-btn text noprint" data-act="paper:print">打印</button>';
    },
    async load(p) {
      const key = p.id || 'basket';
      if (S._pv && S._pv.key === key) return;   // 保留“附答案”状态
      if (p.id) {
        const paper = await Store.Papers.get(p.id);
        if (paper) {
          const qs = [];
          for (const id of paper.questionIds) {
            const q = await DB.get('questions', id);
            if (q) qs.push(q);
          }
          S._pv = { key: key, qs: qs, title: paper.title, ans: false };
        } else {
          S._pv = { key: key, qs: [], title: '试卷不存在', ans: false };
        }
      } else {
        S._pv = { key: key, qs: S.cache.paperQs || [], title: S.paperTitle || '单元练习', ans: false };
      }
    },
    html() {
      const pv = S._pv || { qs: [], title: '' };
      return '<div class="paper-wrap">' +
        Paper.render(pv.qs, { title: pv.title, withAnswer: pv.ans }) +
        '</div>' +
        '<p class="muted noprint" style="text-align:center;margin-top:6px">用浏览器「打印」可存成 PDF 或直接打印</p>';
    }
  };

  /* 每日计算一周打印页（复用试卷打印排版：每天一节，可附答案页） */
  function dcPrintHtml(dc, withAnswer) {
    const ansParts = [];
    let body = '';
    dc.days.forEach(function (day, di) {
      let inner = '';
      day.qs.forEach(function (g, i) {
        inner += '<div class="p-q"><span class="p-no">' + (i + 1) + '.</span>' +
          '<span class="p-body">' + Paper.esc(g.q) + ' = ________</span></div>';
        if (withAnswer) {
          ansParts.push('<div class="p-aq"><b>' + day.md + ' ' + day.wd + ' 第' + (i + 1) + '题</b>　答案：' + Paper.esc(g.a) + '</div>');
        }
      });
      body += '<div class="p-sec"><h2>' + Paper.esc(day.md + ' ' + day.wd + ' · 第 ' + day.week + ' 周' + (day.unit ? ' · ' + day.unit : '')) + '</h2>' + inner + '</div>';
    });
    let html = '<div class="paper">' +
      '<h1 class="p-title">' + Paper.esc(dc.title) + '</h1>' +
      '<div class="p-meta">班级：__________　姓名：__________　用时：__________</div>' +
      body + '<div class="p-end">（完）</div>';
    if (withAnswer && ansParts.length) {
      html += '<div class="p-ans-break"></div><div class="p-ans"><h1 class="p-title">参考答案</h1>' + ansParts.join('') + '</div>';
    }
    return html + '</div>';
  }

  PAGES.dcPrint = {
    tab: false,
    topbar() {
      return backBtn() + '<div class="tb-title">每日计算 · 导出</div>' +
        '<button class="tb-btn text noprint" data-act="dcPrint:ans">' + (S._dcPrint && S._dcPrint.ans ? '隐藏答案' : '附答案') + '</button>' +
        '<button class="tb-btn text noprint" data-act="paper:print">打印</button>';
    },
    html() {
      const dc = S._dcPrint || { title: '', days: [] };
      return '<div class="paper-wrap">' + dcPrintHtml(dc, dc.ans) + '</div>' +
        '<p class="muted noprint" style="text-align:center;margin-top:6px">用浏览器「打印」可存成 PDF 或直接打印</p>';
    }
  };

  /* =========================================================
   * 拍照 / OCR 流程
   * ======================================================= */
  function ensureSession() {
    if (!S.session) {
      S.session = {
        images: [], subject: S.defaults.subject, grade: S.defaults.grade,
        unit: '', lesson: '', batchName: '', batchDate: '', stage: 'pick',
        practiceType: '', pageNo: '', docAnsBlocks: [], imgPool: [], batchId: newBatchId()
      };
      /* v1.44.0：新一轮导入前，把上次没入库的草稿接进来（新导入的排在后面），不再覆盖丢题 */
      let carried = (S.drafts || []).slice();
      const saved = readDraftStore();
      if (!carried.length && saved && (saved.drafts || []).length) {
        carried = draftsFromStoreData(saved);
        (saved.pool || []).forEach(function (src) { if (S.session.imgPool.indexOf(src) < 0) S.session.imgPool.push(src); });
        carried.forEach(function (x) {
          (x.images || []).forEach(function (src) { if (S.session.imgPool.indexOf(src) < 0) S.session.imgPool.push(src); });
        });
      }
      if (carried.length) {
        S.drafts = carried;
        UI.toast('已带上上次未入库的 ' + carried.length + ' 道草稿（各自的练习信息保留），新导入的会排在它们前面', 4000);
      }
      S.session.baseDrafts = carried;   // 导入前的底稿（buildDrafts 把它们接在新题后面）
    }
    return S.session;
  }

  /** v1.45.0：上一批已经出过草稿、老师又要导入新文件 → 开新一批
   *  旧草稿收进底稿（各自保留原来的章节/课时/练习信息），本批信息清空等老师重填 */
  function beginNewBatch(s) {
    s = s || S.session;
    if (!s) return s;
    if (s.stage !== 'confirm' || !(S.drafts || []).length) return s;
    s.baseDrafts = (S.drafts || []).slice();
    S.drafts = [];
    (s.images || []).forEach(function (im) { try { URL.revokeObjectURL(im.url); } catch (e) {} });
    s.images = [];
    s.docAnsBlocks = [];
    s.unit = ''; s.lesson = ''; s.batchName = '';
    s.batchDate = todayStr(); s.practiceType = ''; s.pageNo = '';
    s.stage = 'pick';
    s.batchId = newBatchId();
    return s;
  }

  function startCapture() {
    const s = ensureSession();
    beginNewBatch(s);   // v1.45.0：上一批的草稿留在底稿里，本批练习信息重新填
    navigate('capture');
  }

  /* ---------------- 重复上传检测（同一份练习再传一次时提醒） ---------------- */
  const IMPORTS_KEY = 'tiku.imports.v1';

  function readImports() {
    try { return JSON.parse(localStorage.getItem(IMPORTS_KEY) || '[]') || []; } catch (e) { return []; }
  }
  function saveImports(list) {
    try { localStorage.setItem(IMPORTS_KEY, JSON.stringify(list.slice(-40))); } catch (e) {}
  }
  function hashStr(s) {
    let h = 0x811c9dc5;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return h.toString(36);
  }
  function hashBytes(u8) {
    let h = 0x811c9dc5;
    for (let i = 0; i < u8.length; i++) {
      h ^= u8[i];
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return h.toString(36);
  }
  /** 文件指纹：内容哈希 + 大小（同一份练习不管改文件名都能认出来） */
  async function fileFingerprint(file) {
    try {
      const buf = await file.arrayBuffer();
      return 'f' + hashBytes(new Uint8Array(buf)) + '-' + buf.byteLength;
    } catch (e) {
      return 'n' + hashStr((file && file.name || '') + '|' + (file && file.size || 0));
    }
  }
  async function blobFingerprint(blob) {
    try {
      const buf = await blob.arrayBuffer();
      return 'f' + hashBytes(new Uint8Array(buf)) + '-' + buf.byteLength;
    } catch (e) { return ''; }
  }
  /** 文字指纹：内容一样但格式不同（docx 另存成 pdf）也能认出来 */
  function textFingerprint(text) {
    const t = String(text || '').replace(/【图\d+】/g, '').replace(/\s+/g, '');
    if (t.length < 20) return '';
    return 't' + hashStr(t.slice(0, 4000) + '|' + t.length);
  }
  function findImport(fp) {
    if (!fp) return null;
    const list = readImports().filter(function (x) { return x && x.fp === fp; });
    return list.length ? list[list.length - 1] : null;
  }
  function noteImport(fp, name, n) {
    if (!fp) return;
    const list = readImports();
    list.push({ fp: fp, name: String(name || '').slice(0, 60), at: Date.now(), n: n || 0 });
    saveImports(list);
  }
  function importWhen(ts) {
    const d = new Date(ts || Date.now());
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
      String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  /** 传入指纹列表，命中了就问一句；返回 true 表示继续导入 */
  async function askReimport(fps, fallbackName) {
    let hit = null;
    for (const fp of fps) { hit = findImport(fp); if (hit) break; }
    if (!hit) return true;
    return await UI.confirm(
      '这份练习你 ' + importWhen(hit.at) + ' 已经传过一份了' +
      (hit.name ? '（' + hit.name + '）' : '') +
      (hit.n ? '，当时切出 ' + hit.n + ' 道题' : '') + '。\n\n' +
      '还要再导入一次吗？\n（点「取消」就不重复导入，避免题库里出现两份一样的题）'
    );
  }

  async function addFiles(files) {
    const s = ensureSession();
    UI.toast('正在压缩图片…');
    const ready = [];
    for (const f of files) {
      if (!/^image\//.test(f.type)) continue;
      try {
        const r = await ImageTool.compress(f);
        ready.push({ blob: r.blob, w: r.width, h: r.height, fp: await blobFingerprint(r.blob) });
      } catch (e) {
        console.warn(e);
        UI.toast('有图片处理失败：' + e.message);
      }
    }
    // 同一张图再传一次：问一句，取消就跳过这几张
    const dup = {};
    ready.forEach(function (x) { if (x.fp && findImport(x.fp)) dup[x.fp] = 1; });
    let use = ready;
    if (Object.keys(dup).length) {
      const go = await askReimport(Object.keys(dup), '');
      if (!go) {
        use = ready.filter(function (x) { return !dup[x.fp]; });
        if (!use.length) {
          UI.toast('这些图之前都传过了，已跳过', 2600);
          if (S.page === 'capture') await render(); else await navigate('capture', {}, true);
          return;
        }
        UI.toast('已跳过 ' + (ready.length - use.length) + ' 张传过的图', 2400);
      }
    }
    use.forEach(function (r) {
      s.images.push({
        id: Util.uid('im'), blob: r.blob, url: URL.createObjectURL(r.blob),
        w: r.w, h: r.h, status: 'idle', text: '', pct: 0, fp: r.fp
      });
      noteImport(r.fp, '拍照/相册', 0);
    });
    if (S.page === 'capture') await render();
    else await navigate('capture', {}, true);
  }

  function clearSession(keepBase) {
    if (!S.session) return;
    const base = (S.session.baseDrafts || []).slice();
    S.session.images.forEach(function (im) { URL.revokeObjectURL(im.url); });
    S.session = null;
    /* v1.44.0：导入被取消（查重拦下等）时，之前已带进来的旧草稿要留着 */
    S.drafts = keepBase ? base : [];
    S.aiFallback = '';
    S.docAnsLeft = [];
  }

  function defaultBatchName() {
    const d = new Date();
    return '练习 ' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  function todayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  /** 草稿保存时间："11月7日 15:42" */
  function draftTimeStr(ts) {
    const d = new Date(ts || Date.now());
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
      String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  /** "2026-11-05" → "11月5日"；空值回退到时间戳格式 */
  function batchDateStr(q) {
    if (q && q.batchDate) {
      const m = String(q.batchDate).match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
      if (m) return parseInt(m[2], 10) + '月' + parseInt(m[3], 10) + '日';
      return q.batchDate;
    }
    return q ? Paper.dateStr(q.date || q.createdAt) : '';
  }

  function scanLabel(im) {
    return im.status === 'done' ? '✓'
      : im.status === 'error' ? '失败'
      : im.status === 'running' ? Math.round((im.pct || 0) * 100) + '%'
      : '待识别';
  }

  function scanItemHtml(im) {
    const inner = im.url
      ? '<img src="' + im.url + '" alt="">'
      : '<div style="width:100%;height:100%;display:grid;place-items:center;font-size:10px;color:var(--ink-3);background:#f2f4f9">文字</div>';
    return '<div class="scan-item ' + (im.status === 'done' ? 'done' : '') + '">' +
      inner + '<span class="st">' + scanLabel(im) + '</span></div>';
  }

  function updateScanUI() {
    const s = S.session;
    if (!s) return;
    // 只更新状态文字，避免每次进度回调都重建 <img> 造成闪烁
    const nodes = document.querySelectorAll('#scanList .scan-item');
    s.images.forEach(function (im, i) {
      const el = nodes[i];
      if (!el) return;
      el.classList.toggle('done', im.status === 'done');
      const st = el.querySelector('.st');
      if (st) st.textContent = scanLabel(im);
    });
    const done = s.images.filter(im => im.status === 'done').length;
    const running = s.images.filter(im => im.status === 'running')[0];
    const tip = document.getElementById('ocrTip');
    if (tip) tip.textContent = '正在识别 ' + Math.min(done + 1, s.images.length) + '/' + s.images.length + ' 张…';
    const bar = document.getElementById('ocrBar');
    if (bar) bar.style.width = Math.round(((done + (running ? (running.pct || 0) : 0)) / s.images.length) * 100) + '%';
  }

  /** 把文字里的【图N】占位替换掉，并把对应的图收集起来归属到该题
   *  used：按图片序号标记「已被哪道题占用」——同一张图重复出现（Word 里常复制同一个图形）
   *  也各自独立，不会被「去重」判掉（v1.18.0 修的就是这个漏图问题） */
  function stripImageMarkers(it, imgs, used) {
    const foundIdx = [];
    function clean(s) {
      return String(s || '').replace(/【图(\d+)】/g, function (m, n) {
        const idx = parseInt(n, 10) - 1;
        if (idx >= 0 && idx < imgs.length) {
          if (!used[idx]) { used[idx] = 1; foundIdx.push(idx); }
          return '';
        }
        return m;
      });
    }
    it.text = clean(it.text).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    it.subs = (it.subs || []).map(clean);
    it.options = (it.options || []).map(clean);
    // 答案 / 思路里也可能残留占位符（图形印在答案附近时），同样清洗归属
    if (it.answer && it.answer.indexOf('【图') >= 0) it.answer = clean(it.answer).trim();
    if (it.solution && it.solution.indexOf('【图') >= 0) it.solution = clean(it.solution).trim();
    return foundIdx.map(function (i) { return imgs[i]; });
  }

  /** 兜底：没被任何占位符标注的图形，按原文位置配到相邻的题目（防止配图漏掉） */
  function sweepLostImages(rawText, docImgs, drafts, used) {
    if (!drafts.length) return 0;
    let swept = 0;
    docImgs.forEach(function (src, gi) {
      if (used && used[gi]) return;
      const marker = '【图' + (gi + 1) + '】';
      const pos = String(rawText || '').indexOf(marker);
      let target = null;
      if (pos >= 0) {
        // 找占位符前面最近的题号
        const before = String(rawText).slice(0, pos);
        let m, last = null;
        const re = /(?:^|\n)\s*(\d{1,3})\s*[.、．，,]/g;
        while ((m = re.exec(before)) !== null) last = parseInt(m[1], 10);
        if (last != null) target = drafts.find(d => d.no === last) || null;
        if (!target) {
          // 前面没有题号 → 找占位符后面最近的题号
          const after = String(rawText).slice(pos);
          const m2 = after.match(/(?:^|\n)\s*(\d{1,3})\s*[.、．，,]/);
          if (m2) target = drafts.find(d => d.no === parseInt(m2[1], 10)) || null;
        }
      }
      if (!target) target = drafts[0];
      target.images = target.images || [];
      if (target.images.indexOf(src) < 0) { target.images.push(src); swept++; }
      else if (used) used[gi] = 1;
    });
    return swept;
  }

  /** 归一化比较文本（去空格与常见标点），配红笔答案用 */
  function normCmpText(s) {
    return String(s || '').replace(/\s+/g, '').replace(/[，。；：、,.;:！？!?"'“”‘’（）()【】\[\]…—\-_]/g, '').toLowerCase();
  }

  /* ---------- 查重（v1.25.1）：只看题目本身，不看练习名/文件名 ---------- */
  /** 查重用的题干键：去掉【图N】标记、题号前缀、全部空白与标点 */
  function dupKeyOf(t) {
    return normCmpText(String(t || '')
      .replace(/【图\d+】/g, '')
      .replace(/^\s*\d{1,2}\s*[.、．)）]\s*/, ''));
  }

  /** 这批草稿里，哪些题的题干在题库中已有（完全一样），批内互相重复也算重复。
   *  v1.36.0：命中的草稿记 d.dupRef（题库那道题的题干+配图快照），确认页用来左右对比 */
  async function dupDraftsOf(drafts) {
    const all = await Store.Questions.list({});
    const seen = {};
    all.forEach(function (q) {
      const k = dupKeyOf(q.text);
      if (k && !seen[k]) seen[k] = { kind: 'q', id: q.id, text: q.text, images: (q.images || []).slice(), batch: q.batchName || '', date: q.createdAt };
    });
    const hit = [], fresh = [];
    (drafts || []).forEach(function (d) {
      const k = dupKeyOf(d.text);
      if (k && seen[k]) { d.dupRef = seen[k]; hit.push(d); return; }
      if (k) seen[k] = { kind: 'draft', text: d.text, images: (d.images || []).slice() };   // 批内重复 → 跟本批第一道比
      fresh.push(d);
    });
    return { hit: hit, fresh: fresh, total: (drafts || []).length };
  }

  /** 全部重复时的询问（返回 true = 仍然导入） */
  async function askAllDup(n) {
    return await UI.choose({
      title: '这些题题库里已经都有了',
      text: '这 ' + n + ' 道题的题干和题库里已有的题完全一样（不看练习名，只看题目），再导入就会变成两份重复的题。\n\n要怎么办？',
      opts: [
        { label: '不导入了（推荐）', value: 'no', kind: 'primary' },
        { label: '仍然导入一份', value: 'yes' }
      ]
    }) === 'yes';
  }

  /** 入库前查重：全重复就拦一下；部分重复只在确认页顶部提示，可一键移除
   *  v1.44.0：可只查本次新导入的那批（已有草稿不参与，免得把旧草稿标成重复） */
  async function gateDuplicates(list) {
    const r = await dupDraftsOf(list || S.drafts);
    S.dupNote = null;
    if (!r.hit.length) return true;
    if (r.hit.length === r.total) return await askAllDup(r.total);
    r.hit.forEach(function (d) { d.dup = true; });
    S.dupNote = { n: r.hit.length, total: r.total };
    return true;
  }

  /** 红笔答案 → 每题：红色字一般写在题目附近，按图片里的行位置归到它上面最近的那道题。
   *  返回 { 题目下标: 答案文本 }；没有位置信息时按顺序均分兜底。 */
  function assignRedAnswers(im, items) {
    const reds = (im.redAns && im.redAns.found && (im.redAns.items || []).length)
      ? im.redAns.items.filter(function (x) { return x && x.text; })
      : [];
    if (!reds.length || !items || !items.length) return {};
    const lines = im.lines || [];
    const height = (im.redAns && im.redAns.height) || 0;
    // 1) 每题在图片里的起始 y：按阅读顺序在识别行里找文字匹配
    let li = 0;
    const qy = items.map(function (it) {
      const key = normCmpText(it.text).slice(0, 8);
      if (!key || !lines.length) return null;
      for (let k = li; k < lines.length; k++) {
        const ln = normCmpText(lines[k].text);
        if (ln && (ln.indexOf(key) >= 0 || (ln.length >= 4 && key.indexOf(ln.slice(0, 6)) >= 0))) {
          li = k + 1;
          return lines[k].y;
        }
      }
      return null;
    });
    // 2) 没匹配到位置的题：用已匹配的题线性插值，实在没有就按顺序均分
    const known = [];
    qy.forEach(function (y, i) { if (y != null) known.push(i); });
    qy.forEach(function (y, i) {
      if (y != null) return;
      if (known.length >= 2) {
        const before = known.filter(function (k) { return k < i; }).pop();
        const after = known.filter(function (k) { return k > i; })[0];
        if (before != null && after != null) { qy[i] = qy[before] + (qy[after] - qy[before]) * (i - before) / (after - before); return; }
        if (before != null) { qy[i] = qy[before]; return; }
        if (after != null) { qy[i] = Math.max(0, qy[after] - 1); return; }
      }
      qy[i] = height ? Math.round((i + 0.5) / items.length * height) : i;
    });
    // 3) 每条红字归到「起始位置在它上面且最近」的那道题；同一题多条就拼起来
    const out = {};
    reds.forEach(function (r) {
      let best = 0;
      qy.forEach(function (y, i) { if (y <= r.y) best = i; });
      out[best] = out[best] ? (out[best] + ' ' + r.text) : r.text;
    });
    return out;
  }

  /** 文档答案表 → 逐题回填答案框（v1.25.2）
   *  优先按题号对；题号重复（分大题各自从 1 编）或对不上时按顺序填。
   *  已有答案的题不覆盖。返回 { filled, left:[{no,ans}] } */
  function applyDocAnswers(list) {
    const s = S.session;
    const ds = (list && list.length) ? list : S.drafts;   // v1.44.0：只填本次新导入的题
    if (!s) return { filled: 0, left: [] };
    const blocks = s.docAnsBlocks || [];
    if (!blocks.length || !ds.length) { S.docAnsLeft = []; return { filled: 0, left: [] }; }
    const noOf = function (d) {
      const m = String(d && d.no != null ? d.no : '').match(/\d{1,3}/);
      return m ? parseInt(m[0], 10) : 0;
    };
    let filled = 0;
    const used = {};

    if (blocks.length === 1) {
      const map = blocks[0] || {};
      const keys = Object.keys(map).map(Number).filter(function (n) { return n > 0; }).sort(function (a, b) { return a - b; });
      if (!keys.length) { S.docAnsLeft = []; return { filled: 0, left: [] }; }
      const nos = ds.map(noOf);
      const pos = nos.filter(function (n) { return n > 0; });
      const uniq = new Set(pos).size === pos.length;
      let byNo = 0;
      nos.forEach(function (n) { if (n && map[n]) byNo++; });
      // 题号可信（不重复且能对上大半）就按题号；否则按顺序
      if (uniq && byNo >= Math.max(1, Math.min(pos.length, keys.length) * 0.8)) {
        ds.forEach(function (d) {
          const n = noOf(d);
          const a = n ? map[n] : '';
          if (a && !String(d.answer || '').trim()) {
            d.answer = a; d.answerFromDoc = true; filled++; used[n] = 1;
          } else if (a) { used[n] = 1; }
        });
      } else {
        const seq = keys.map(function (k) { return { no: k, ans: map[k] }; });
        seq.forEach(function (it, i) {
          const d = ds[i];
          if (!d) return;
          if (!String(d.answer || '').trim()) {
            d.answer = it.ans; d.answerFromDoc = true; filled++; used[it.no] = 1;
          } else used[it.no] = 1;
        });
      }
      // 没用上的答案：留着给老师看（可能题号对不上）
      S.docAnsLeft = keys.filter(function (k) { return !used[k]; }).map(function (k) { return { no: k, ans: map[k] }; });
      return { filled: filled, left: S.docAnsLeft };
    }

    // 多张答案表（常见：分大题各自 1 号起）：按出现顺序拉平后顺序填
    const flat = [];
    blocks.forEach(function (map) {
      Object.keys(map).map(Number).filter(function (n) { return n > 0; }).sort(function (a, b) { return a - b; })
        .forEach(function (k) { flat.push({ no: k, ans: map[k] }); });
    });
    flat.forEach(function (it, i) {
      const d = ds[i];
      if (!d) return;
      if (!String(d.answer || '').trim()) { d.answer = it.ans; d.answerFromDoc = true; filled++; }
    });
    S.docAnsLeft = flat.slice(ds.length);
    return { filled: filled, left: S.docAnsLeft };
  }

  function buildDrafts() {
    const s = S.session;
    const base = (s.baseDrafts || []).slice();     // v1.44.0：导入前已有的草稿，保持在前
    const prevPool = (s.imgPool || []).slice();    // 旧草稿/旧一拍的图仍可配
    const drafts = [];
    // 文档识别出的所有图形汇总成"图形池"，供确认页手动配图 / 删除
    const pool = [];
    s.images.forEach(function (im) {
      (im.docImages || []).forEach(function (src) {
        if (pool.indexOf(src) < 0) pool.push(src);
      });
    });
    prevPool.forEach(function (src) { if (pool.indexOf(src) < 0) pool.push(src); });
    s.imgPool = pool;
    const usedImg = {};    // 图片序号 → 已归属（一张图只归一道题；同内容的另一张仍可归别的题）
    s.images.forEach(function (im, idx) {
      if (!im.text) return;
      // 手动粘贴路径没有经过 OCR.tidy，这里统一清洗（幂等，重复调用无副作用）
      const items = Splitter.split(OCR.tidy ? OCR.tidy(im.text) : im.text);
      const docImgs = im.docImages || [];
      // 红笔答案按位置归到对应题（没识别出答案的题留空，等老师填）
      const redAt = assignRedAnswers(im, items);
      items.forEach(function (it, k) {
        const mine = docImgs.length ? stripImageMarkers(it, docImgs, usedImg) : [];
        const redTxt = redAt[k] || '';
        drafts.push({
          key: Util.uid('d'), imgIndex: idx, no: it.no,
          text: it.text, subs: it.subs, options: it.options,
          answer: it.answer || redTxt, solution: it.solution, wrongReason: it.wrongReason || '',
          answerFromRed: !it.answer && !!redTxt,
          type: it.type, difficulty: it.difficulty,
          images: mine, reviewUnits: [],
          point: '', pointId: '', confidence: 0, needsConfirm: true, aiPending: true
        });
      });
      // 兜底：被切题流程漏掉的图形按原文位置配到相邻题，确保不漏图
      if (docImgs.length && drafts.length) {
        const swept = sweepLostImages(OCR.tidy ? OCR.tidy(im.text) : im.text, docImgs, drafts, usedImg);
        if (swept) UI.toast(swept + ' 张图形没标到具体题号，已自动配到相邻题目，可在「配图」里调整', 3200);
      }
    });
    // 清理：只有图形没有文字的"空题"，把图形并入相邻题，避免多出空白题
    for (let i = drafts.length - 1; i >= 0; i--) {
      const d = drafts[i];
      const hasText = (d.text || '').trim() || (d.subs || []).join('').trim() ||
        (d.options || []).join('').trim() || (d.answer || '').trim();
      if (!hasText && (d.images || []).length) {
        const to = drafts[i + 1] || drafts[i - 1];
        if (to) {
          d.images.forEach(function (src) {
            if ((to.images || []).indexOf(src) < 0) { to.images = to.images || []; to.images.push(src); }
          });
          drafts.splice(i, 1);
        }
      }
    }
    /* v1.45.0：新导入的这批排在草稿最前面，各题带上本批的章节/课时/练习信息；老草稿留在后面、保留各自原来的信息 */
    const bid = s.batchId || (s.batchId = newBatchId());
    const seen = {};
    base.forEach(function (x) { const k = dupKeyOf(x.text).slice(0, 80); if (k) seen[k] = 1; });
    let skip = 0;
    const fresh = [];
    drafts.forEach(function (d) {
      const k = dupKeyOf(d.text).slice(0, 80);
      if (base.length && k && seen[k]) { skip++; return; }   // 题干和已有草稿一样就算重复（答案可能一份为空）
      if (k) seen[k] = 1;
      stampDraftMeta(d, s);
      d.batchId = bid;
      fresh.push(d);
    });
    S.drafts = fresh.concat(base);
    S.drafts.forEach(function (x, i) { x.no = i + 1; });   // 按新的显示顺序重新编号
    S._lastFresh = fresh;
    if (skip) UI.toast('有 ' + skip + ' 道和已有草稿重复，已跳过；新导入的 ' + fresh.length + ' 道已排在草稿最前面', 3800);
    // 文档答案表：按题号填进各题答案框（待老师核对），不再集中显示在顶部
    if (s.docAnsBlocks && s.docAnsBlocks.length) applyDocAnswers(S._lastFresh);
  }

  async function runOCR() {
    const s = ensureSession();
    if (!s.images.length) return;
    s.stage = 'ocr';
    await navigate(s.mode === 'text' ? 'otext' : 'confirm');
    await doOCR();
  }

  async function doOCR() {
    const s = S.session;
    if (!s) return;
    for (const im of s.images) {
      if (im.text) { im.status = 'done'; continue; }
      im.status = 'running';
      im.pct = 0;
      updateScanUI();
      try {
        const lay = await OCR.recognizeLayout(im.blob, function (p) {
          im.pct = p;
          updateScanUI();
        });
        im.text = (lay && lay.text) || '';
        im.lines = (lay && lay.lines) || [];   // 行位置：把红笔答案对到具体题目用
        im.status = 'done';
        // 红笔答案识别（tesseract 模式下顺带做）：一般红笔标记的是答案
        if (im.blob && (!CONFIG.ocr.provider || CONFIG.ocr.provider === 'tesseract')) {
          im.redAns = await OCR.redAnswer(im.blob);
          if (im.redAns && im.redAns.found && im.redAns.text) {
            UI.toast('检测到红笔标记，疑似答案（稍后在确认页查看核对）', 2400);
          }
        }
      } catch (e) {
        im.status = 'error';
        im.error = e.message;
        im.text = '';
      }
      updateScanUI();
    }

    const failed = s.images.filter(im => im.status === 'error');
    if (failed.length) UI.toast(failed.length + ' 张识别失败：' + (failed[0].error || '未知错误'), 2600);

    // 图转文字模式：停在预览页让老师检查/修改文字，不自动入库
    if (s.mode === 'text') {
      s.stage = 'otext';
      await navigate('otext');
      return;
    }

    buildDrafts();
    // v1.25.1：入库前按题目查重（不看练习名）；全重复会先问一句
    if (!(await gateDuplicates(S._lastFresh))) {
      UI.toast('已取消，没有导入（题库里已经是这些题）', 2600);
      clearSession(true);   // 旧草稿留着
      await navigate('home');
      return;
    }
    s.stage = 'confirm';
    await render();
    await classifyDrafts();
  }

  /** 在考点库里找同名考点：先全名精确 → 归一化同名 → 去掉「·第N单元」后唯一同名 */
  function matchLibPoint(list, name) {
    const raw = String(name || '').trim();
    if (!raw) return null;
    const exact = list.find(function (p) { return p.name === raw; });
    if (exact) return exact;
    const n = Normalize.norm(raw);
    const same = list.find(function (p) { return p.norm === n; });
    if (same) return same;
    const baseOf = function (s) { return String(s || '').replace(/·第\d+单元$/, '').trim(); };
    const b = Normalize.norm(baseOf(raw));
    const cands = list.filter(function (p) { return Normalize.norm(baseOf(p.name)) === b; });
    return cands.length === 1 ? cands[0] : null;
  }

  async function classifyDrafts() {
    const pending = S.drafts.filter(d => d.aiPending);
    if (!pending.length) return;
    S.aiFallback = AI.enabled() ? '' : '未配置大模型';
    const s = S.session || S.defaults;
    const libPts = await Store.Points.listBy(s.subject, s.grade);
    const known = libPts.map(p => p.name);

    // 逐批（每批 6 题）调用，避免超长上下文
    for (let i = 0; i < pending.length; i += 6) {
      const batch = pending.slice(i, i + 6);
      const res = await AI.classify(batch.map(function (d) {
        return { text: d.text, subs: d.subs, options: d.options, type: d.type, difficulty: d.difficulty, answer: d.answer };
      }), { subject: s.subject, grade: s.grade, knownPoints: known });

      batch.forEach(function (d, k) {
        const r = res[k] || {};
        d.point = r.point || '未分类';
        // v1.23.3：系统识别的考点文字跟考点库里的一样 → 直接用库里的考点（带它的单元归属），仍标「待确认」
        const hp = matchLibPoint(libPts, d.point);
        if (hp && hp.name !== '未分类') {
          d.point = hp.name;
          d.pointId = hp.id;
          const u0 = (hp.units && hp.units[0]) || unitSuffixToUnit(hp.name, s.subject, s.grade) || '';
          d.pointUnit = u0;
          d.points = [{ id: hp.id, name: hp.name, units: (hp.units || []).slice() }];
          if (isReviewUnit(s.unit) && !d.reviewManual && u0) { d.reviewUnits = [u0]; d.reviewAuto = true; }
        }
        d.solution = r.solution || d.solution;
        // v1.62.0：判断题（含句末空括号识别出的）不被 AI 归类改掉题型
        d.type = (d.type === '判断题') ? '判断题' : (r.type || d.type);
        d.difficulty = r.difficulty || d.difficulty;
        d.answer = r.answer || d.answer;
        d.confidence = r.confidence || 0;
        // v1.23.2：只要是系统自动配的考点就标「待确认」，等老师确认（点黄标即可确认）
        d.needsConfirm = true;
        d.pointUser = false;
        d.aiPending = false;
        if (known.indexOf(d.point) < 0 && d.point !== '未分类') known.push(d.point);
      });
      if (res._fallback) S.aiFallback = res._error || '未启用大模型';
    }
    await render();
  }

  /** 单题入库（整批「确认入库」和单题「保存并入库」共用） */
  async function saveDraftOne(d, s, assetId) {
    // v1.45.0：这道题用自己那批的练习信息（章节/课时/练习名/类型/页码/年级科目），不同文件互不干扰
    const M = draftMetaOf(d);
    // 多考点/多单元：一道题可同时挂多个考点、归入多个单元（各考点/单元题库里都能看到）
    const entries = (d.points && d.points.length)
      ? d.points
      : [{ id: d.pointId || '', name: d.point || '未分类', units: d.pointUnit ? [d.pointUnit] : [] }];
    const resolved = [];
    const unitSet = [];
    let primaryUnit = M.unit || '';   // 练习选了章节：这份练习的题默认都归那个单元
    const addUnit = function (u) { if (u && unitSet.indexOf(u) < 0) unitSet.push(u); };
    for (const e of entries) {
      if (e.id) {
        resolved.push({ id: e.id, name: e.name });
        // 考点名已带「·第N单元」后缀（AI 归类/以前存的）：题同时归到那个单元——复习章节的题不用再挑一遍
        const up = unitSuffixToUnit(e.name, M.subject, M.grade);
        if (up) addUnit(up);
        continue;
      }
      const u0 = (e.units && e.units[0]) || M.unit || '';
      if (!primaryUnit && u0) primaryUnit = u0;
      let pt = { id: '', name: e.name };
      try {
        const r = await resolveUnitPoint(e.name || '未分类', u0, M.subject, M.grade);
        pt = { id: r.point.id, name: r.point.name };
      } catch (err) { /* 解析失败按原名入库 */ }
      resolved.push(pt);
    }
    if (!resolved.length) resolved.push({ id: '', name: '未分类' });
    if (!primaryUnit) primaryUnit = M.unit || '';
    // 没选章节、考点也没带单元信息时，按考点名后缀「·第N单元」把单元补上（课时才有地方落）
    if (!primaryUnit) {
      for (const e of entries) {
        const u0 = (e.units && e.units[0]) || unitSuffixToUnit(e.name, M.subject, M.grade);
        if (u0) { primaryUnit = u0; break; }
      }
    }
    addUnit(primaryUnit);
    addUnit(M.unit);
    entries.forEach(function (e) { (e.units || []).forEach(addUnit); });
    // 复习章节（v1.22.0）：这道题选了「复习自哪些单元」→ 同时归复习章节和这些单元（可多个），两边题库都能看到
    const reviewUs = isReviewUnit(primaryUnit) ? draftReviewUnits(d) : [];
    reviewUs.forEach(addUnit);
    // 课时：确认页填的课时作用于整批练习的主单元（复习章节则同时作用到所选单元）；新建考点时选的课时写到对应单元位置
    const batchLesson = (M.lesson || '').trim();
    // v1.23.0：一题多课时 —— d.lessonsByUnit = { 单元: [课时…] }，这些单元也要进 unitSet
    const lessonsByUnit = {};
    if (isReviewUnit(primaryUnit) || reviewUs.length) {
      Object.keys(d.lessonsByUnit || {}).forEach(function (u) {
        const arr = (d.lessonsByUnit[u] || []).filter(Boolean);
        if (arr.length) { lessonsByUnit[u] = arr.slice(); addUnit(u); }
      });
    }
    const lessons = unitSet.map(function (u) {
      if (lessonsByUnit[u] && lessonsByUnit[u].length) return lessonsByUnit[u][0];
      return (u === primaryUnit || reviewUs.indexOf(u) >= 0) ? batchLesson : '';
    });
    entries.forEach(function (e) {
      if (!e.lesson) return;
      (e.units || []).forEach(function (u) {
        const i = unitSet.indexOf(u);
        if (i >= 0 && !lessons[i]) lessons[i] = e.lesson;
      });
    });
    // 单题改过的课时（确认页题卡上的 ⏱ 标签）优先于整批课时
    if (d.lesson) {
      const i0 = unitSet.indexOf(primaryUnit);
      if (i0 >= 0) lessons[i0] = d.lesson;
      reviewUs.forEach(function (ru) {
        const ir = unitSet.indexOf(ru);
        if (ir >= 0) lessons[ir] = d.lesson;
      });
    }
    // 每个单元上的多课时名单（第一个同时写进 lessons[]，老逻辑照旧能读）
    const finalByUnit = {};
    Object.keys(lessonsByUnit).forEach(function (u) {
      const arr = lessonsByUnit[u].slice();
      const i = unitSet.indexOf(u);
      if (i >= 0 && lessons[i] && arr.indexOf(lessons[i]) < 0) arr.unshift(lessons[i]);
      if (arr.length) finalByUnit[u] = arr;
    });
    const created = await Store.Questions.create({
      subject: M.subject,
      grade: M.grade,
      unit: primaryUnit,
      units: unitSet,
      lesson: lessons.filter(Boolean)[0] || '',
      lessons: lessons,
      lessonsByUnit: finalByUnit,
      batchName: M.batchName || '',
      batchDate: M.batchDate || todayStr(),
      practiceType: M.practiceType || '',
      pageNo: M.pageNo || '',
      pointId: resolved[0].id,
      pointName: resolved[0].name,
      points: resolved,
      type: d.type,
      difficulty: d.difficulty,
      text: d.text,
      options: d.options || [],
      subs: d.subs || [],
      answer: d.answer || '',
      solution: d.solution || '',
      wrongReason: d.wrongReason || '',   // v1.62.0：判断题判错原因（选填）
      images: (d.images && d.images.length) ? d.images : [],
      assetId: assetId || '',
      confidence: d.confidence,
      needsConfirm: !!d.needsConfirm,
      source: 'ocr'
    });
    return created && created.id ? created.id : '';
  }

  async function saveDrafts() {
    const s = S.session;
    if (!s || !S.drafts.length) return;
    UI.toast('正在入库…');
    const assetIds = [];
    for (let i = 0; i < s.images.length; i++) {
      const im = s.images[i];
      if (!im.blob) continue;              // 手动粘贴的纯文字没有原图
      assetIds[i] = await Store.Assets.save(im.blob);
    }
    let n = 0;
    const batchInput = document.getElementById('batchName');
    if (batchInput && batchInput.value.trim()) s.batchName = batchInput.value.trim();
    const dateInput = document.getElementById('batchDate');
    if (dateInput && dateInput.value) s.batchDate = dateInput.value;
    const pageInput = document.getElementById('batchPage');
    if (pageInput) s.pageNo = pageInput.value.replace(/^[Pp]\.?\s*/, '').trim();
    const lessonInput0 = document.getElementById('batchLesson');
    if (lessonInput0) s.lesson = lessonInput0.value.trim();
    syncCurBatchMeta(s);   // v1.45.0：表单里刚改的信息同步到本批草稿（老草稿保留自己的）
    for (const d of S.drafts) {
      await saveDraftOne(d, s, assetIds[d.imgIndex] || '');
      n++;
    }
    await Store.Points.recount();
    S.defaults.subject = s.subject; S.defaults.grade = s.grade; saveDefaults();
    clearSession();
    clearDraftStore();                       // 已入库，草稿作废
    S.cache.homeDraft = null;
    UI.toast('已入库 ' + n + ' 道题');
    await navigate('bank');
  }

  /* =========================================================
   * 考点选择器
   * ======================================================= */
  /** 新建考点时选择归类单元（考点名将带「·第N单元」后缀） */
  function pickUnitForPoint(name, subject, grade) {
    return new Promise(function (resolve) {
      const cat = Catalog.get(subject, grade, S.defaults.term, S.defaults.version);
      const chips = '<div class="chips" style="flex-wrap:wrap;overflow:visible">' +
        '<button class="tag" data-act="pu:pick" data-v="">不归入单元</button>' +
        cat.map(function (u) {
          return '<button class="tag" data-act="pu:pick" data-v="' + esc(u) + '">' + esc(u) + '</button>';
        }).join('') + '</div>';
      UI._resolve = resolve;
      UI.sheet({
        title: '「' + esc(name) + '」归到哪个单元？',
        body: '<p class="muted" style="margin-bottom:10px">选择后考点名会带上「·第N单元」后缀，同单元的题自动归到一起。</p>' + chips
      });
    });
  }

  function pickPoint(current, subject, grade) {
    return new Promise(async function (resolve) {
      const points = await Store.Points.listBy(subject, grade);
      const body = '' +
        '<div class="search" style="margin-bottom:10px">' +
          '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>' +
          '<input id="ppSearch" placeholder="搜索或新建考点">' +
        '</div>' +
        '<div id="ppList">' + ppListHtml(points) + '</div>' +
        '<div class="field mt12"><label>新建考点</label>' +
          '<div class="row" style="gap:8px;align-items:center">' +
            '<input class="input" id="ppNew" placeholder="如：三角形面积求高" style="flex:1" autocomplete="off">' +
            '<button class="btn soft" data-act="pp:polish" style="white-space:nowrap;padding:10px 12px">AI 简短</button>' +
          '</div>' +
          '<div id="ppSug"></div>' +
          '<p class="muted" style="font-size:12px;margin-top:4px">输入随手记的说法，点「AI 简短」自动提炼成简短通顺的考点名</p>' +
        '</div>' +
        '<div class="row" style="gap:8px">' +
          '<button class="btn ghost grow" data-act="pp:cancel">取消</button>' +
          '<button class="btn soft grow" data-act="pp:new">新建并选用</button>' +
        '</div>';

      UI._resolve = function (val) {
        UI._resolve = null;   // 自清理：后续弹层（选单元）会重新赋值
        if (val && !val.id) {
          // 新建考点：先让它选归类单元，再返回（unit 会用于考点名后缀）
          pickUnitForPoint(val.name, subject, grade).then(function (unit) {
            resolve({ name: val.name, id: '', unit: unit || '' });
          });
        } else {
          resolve(val);
        }
      };
      UI.sheet({
        title: '选择考点',
        body: body,
        onMount: function (root) {
          const input = root.querySelector('#ppSearch');
          input.focus();
          input.addEventListener('input', function () {
            const kw = input.value.trim().toLowerCase();
            const filtered = !kw ? points : points.filter(function (p) {
              return (p.name + ' ' + (p.aliases || []).join(' ')).toLowerCase().indexOf(kw) >= 0;
            });
            root.querySelector('#ppList').innerHTML = ppListHtml(filtered, kw);
          });
          // 新建考点输入联想：输入几个字就弹出已有的类似考点，点一下直接选用
          const newInput = root.querySelector('#ppNew');
          const sugBox = root.querySelector('#ppSug');
          newInput.addEventListener('input', function () {
            const kw = newInput.value.trim().toLowerCase();
            if (!kw) { sugBox.innerHTML = ''; return; }
            const hits = points.filter(function (p) {
              const n = p.name.toLowerCase();
              return n !== kw && n.indexOf(kw) >= 0;
            }).slice(0, 8);
            sugBox.innerHTML = hits.length
              ? '<p class="muted" style="margin:8px 2px 4px">已有类似考点（注意所属单元，点一下直接选用）：</p>' +
                '<div class="pp-sug">' + hits.map(function (p) {
                  const pu = (p.units && p.units[0]) || unitSuffixToUnit(p.name, subject, grade);
                  return '<div class="list-item" data-act="pp:pick" data-name="' + esc(p.name) + '" data-id="' + p.id + '">' +
                    '<div class="li-main"><div class="li-t">' + esc(p.name) + '</div>' +
                    '<div class="li-s">' + (p.count || 0) + ' 题' + (pu ? ' · 属于「' + esc(pu) + '」' : '') + '</div></div>' + ARROW + '</div>';
                }).join('') + '</div>'
              : '';
          });
        }
      });
    });
  }

  function ppListHtml(points, kw) {
    let html = points.slice(0, 60).map(function (p) {
      return '<div class="list-item" data-act="pp:pick" data-name="' + esc(p.name) + '" data-id="' + p.id + '">' +
        '<div class="li-main"><div class="li-t">' + esc(p.name) + '</div>' +
        '<div class="li-s">' + (p.count || 0) + ' 题' + ((p.aliases || []).length ? ' · 别名 ' + esc((p.aliases || []).slice(0, 2).join('/')) : '') + '</div></div>' +
        ARROW + '</div>';
    }).join('');
    if (!html) html = '<div class="empty small" style="padding:16px">没有匹配的考点，可在下面新建</div>';
    if (kw) {
      html = '<div class="list-item" data-act="pp:pick" data-name="' + esc(kw) + '" data-id="">' +
        '<div class="li-main"><div class="li-t">＋ 使用“' + esc(kw) + '”</div>' +
        '<div class="li-s">会按同义规则自动归并到已有考点</div></div>' + ARROW + '</div>' + html;
    }
    return html;
  }

  /* ---- 多选考点弹层：输入前几个字联想已有考点，可勾选多个；没得选再新建 ---- */
  /** 核对层拖动排序：按住 ⋮⋮ 上下拖，松手后按新顺序保存（第一位=主分类） */
  function ppmApplyOrder(keys) {
    if (!S._ppm) return;
    const old = S._ppm.sel, nu = {};
    keys.forEach(function (k) { if (old[k]) nu[k] = old[k]; });
    S._ppm.sel = nu;
  }

  function ppmWireDrag(root) {
    if (!root || !S._ppm) return;
    const box = root.querySelector('#ppmPts');
    if (!box) return;
    box.querySelectorAll('.drag-h').forEach(function (h) {
      h.addEventListener('pointerdown', function (ev) {
        if (ev.button != null && ev.button !== 0) return;
        ev.preventDefault();
        const row = h.closest('[data-ptkey]');
        if (!row) return;
        const sb = root.querySelector('.sheet-b');
        const startScroll = sb ? sb.scrollTop : 0;
        row.classList.add('dragging');
        try { h.setPointerCapture(ev.pointerId); } catch (e) { /* 老浏览器忽略 */ }
        const move = function (e) {
          e.preventDefault();
          const rows = Array.prototype.slice.call(box.querySelectorAll('[data-ptkey]')).filter(function (r) { return r !== row; });
          let target = null;
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i].getBoundingClientRect();
            if (e.clientY < r.top + r.height / 2) { target = rows[i]; break; }
          }
          if (target) { if (row.nextSibling !== target) box.insertBefore(row, target); }
          else if (box.lastElementChild !== row) box.appendChild(row);
        };
        const up = function () {
          document.removeEventListener('pointermove', move);
          document.removeEventListener('pointerup', up);
          document.removeEventListener('pointercancel', up);
          row.classList.remove('dragging');
          const keys = Array.prototype.slice.call(box.querySelectorAll('[data-ptkey]')).map(function (r) { return r.dataset.ptkey; });
          ppmApplyOrder(keys);
          if (S._ppm) S._ppm.scroll = startScroll;
          if (S._ppm) S._ppm.confirmSheet();
        };
        document.addEventListener('pointermove', move, { passive: false });
        document.addEventListener('pointerup', up);
        document.addEventListener('pointercancel', up);
      });
    });
  }

  function pickPoints(currentNames, subject, grade) {
    return new Promise(async function (resolve) {
      const points = await Store.Points.listBy(subject, grade);
      const sel = {};   // key(id 或 'n:'+name) → {id, name, units:[]}
      (currentNames || []).forEach(function (n) {
        if (!n || n === '未分类') return;
        const hit = points.find(p => p.name === n);
        if (hit) sel[hit.id] = { id: hit.id, name: hit.name, units: (hit.units || []).slice() };
        else sel['n:' + n] = { id: '', name: n, units: [] };
      });
      S._ppm = { sel: sel, subject: subject, grade: grade, resolve: resolve, kw: '', points: points };

      function rowHtml(p) {
        const key = p.id || 'n:' + p.name;
        const on = !!S._ppm.sel[key];
        return '<div class="list-item" data-act="ppm:toggle" data-key="' + esc(key) + '" data-name="' + esc(p.name) + '" data-id="' + (p.id || '') + '"' +
          (on ? ' style="background:var(--brand-soft)"' : '') + '>' +
          '<span class="bcheck' + (on ? ' on' : '') + '"></span>' +
          '<div class="li-main"><div class="li-t">' + esc(p.name) + '</div>' +
          '<div class="li-s">' + (p.count || 0) + ' 题</div></div></div>';
      }
      function selHtml() {
        const keys = Object.keys(S._ppm.sel);
        if (!keys.length) return '';
        return '<p class="muted" style="margin:4px 2px 4px;font-size:12px">已挂在这道题上（点一下取消）</p>' +
          keys.map(function (k) {
            const it = S._ppm.sel[k];
            /* v1.37.0：库里没归单元的，按名字后缀识别出来展示，不再一律「未归入单元」 */
            const gu = (it.units || []).length ? it.units : (function () {
              const u = pointUnitOf(it) || pointSuffixUnitOf(it.name, it.subject || S._ppm.subject, it.grade || S._ppm.grade);
              return u ? [u] : [];
            })();
            return '<div class="list-item" data-act="ppm:toggle" data-key="' + esc(k) + '" data-name="' + esc(it.name) + '" data-id="' + (it.id || '') + '"' +
              ' style="background:var(--brand-soft)">' +
              '<span class="bcheck on"></span><div class="li-main"><div class="li-t">' + esc(it.name) + '</div>' +
              '<div class="li-s">' + (gu.length ? '单元：' + esc(gu.join('、')) + ((it.units || []).length ? '' : '（按名字识别）') : '未归入单元') + '</div></div></div>';
          }).join('');
      }
      function listHtml() {
        const kw = (S._ppm.kw || '').trim().toLowerCase();
        // 不输入关键字时不显示已有考点，输入前几个字才联想（已挂的考点始终列在最上面）
        if (!kw) return selHtml() + '<div class="empty small" style="padding:14px">输入考点前几个字联想已有考点；没有匹配的就在下面「＋加入」新建</div>';
        const filtered = S._ppm.points.filter(function (p) {
          if (S._ppm.sel[p.id || 'n:' + p.name]) return false;      // 已挂的上面已列出，不重复
          return (p.name + ' ' + (p.aliases || []).join(' ')).toLowerCase().indexOf(kw) >= 0;
        });
        let html = filtered.slice(0, 80).map(rowHtml).join('');
        if (!html) html = '<div class="empty small" style="padding:14px">没有匹配的考点，可直接在下面「＋加入」新建</div>';
        return selHtml() + html;
      }
      function footerBtn() {
        const n = Object.keys(S._ppm.sel).length;
        const first = S._ppm.sel[Object.keys(S._ppm.sel)[0]];
        return '<button class="btn primary grow" data-act="ppm:done"' + (n ? '' : ' disabled') + '>✓ 核对并完成（' +
          (n ? '主分类：' + esc(first ? first.name : '') + (n > 1 ? ' 等 ' + n + ' 个考点' : '') : '未选') + '）</button>';
      }
      /* 确认弹层：保存前核对考点（主分类）与单元，可删除错误的项、拖动排序 */
      S._ppm.confirmSheet = function () {
        const keys = Object.keys(S._ppm.sel);
        const unitsSet = [];
        keys.forEach(function (k) {
          (S._ppm.sel[k].units || []).forEach(function (u) { if (u && unitsSet.indexOf(u) < 0) unitsSet.push(u); });
        });
        const ptsHtml = keys.map(function (k, i) {
          const it = S._ppm.sel[k];
          /* v1.37.0：库里没归单元的，按名字后缀识别出来展示（保存时可再改） */
          const gu = (it.units || []).length ? it.units : (function () {
            const u = pointUnitOf(it) || pointSuffixUnitOf(it.name, it.subject || S._ppm.subject, it.grade || S._ppm.grade);
            return u ? [u] : [];
          })();
          return '<div class="list-item ppm-pt" data-ptkey="' + esc(k) + '"' + (i === 0 ? ' data-first="1"' : '') + '>' +
            '<span class="drag-h" title="按住拖动排序">⋮⋮</span>' +
            '<div class="li-main"><div class="li-t">' + (i === 0 ? '<span class="chip brand" style="margin-right:6px">主分类</span>' : '') + esc(it.name) + '</div>' +
            (gu.length ? '<div class="li-s">单元：' + esc(gu.join('、')) + ((it.units || []).length ? '' : '（按名字识别，可改）') + '</div>' : '<div class="li-s">未归入单元</div>') + '</div>' +
            (i > 0 ? '<button class="small" data-act="ppmc:top" data-key="' + esc(k) + '">置顶</button>' : '') +
            '<button class="small del" data-act="ppmc:rm" data-key="' + esc(k) + '">移除</button></div>';
        }).join('');
        const unitsHtml = unitsSet.length
          ? '<div class="chips" style="flex-wrap:wrap;overflow:visible">' + unitsSet.map(function (u) {
              return '<span class="tag active">' + esc(u) + ' <b data-act="ppmc:rmu" data-u="' + esc(u) + '" style="cursor:pointer" title="移除这个单元">✕</b></span>';
            }).join('') + '</div>'
          : '<p class="muted small">不归入单元（题目只按考点归类）</p>';
        /* v1.34.0：归入单元改成选择框——罗列本学期教材各单元，「无单元」放最前。
           选了就同时改上面这些考点（名字后缀、题目归属一起跟着换），不用再单独去考点管理改。 */
        const p0 = S._ppm.sel[keys[0]] || {};
        const sbj0 = p0.subject || S.defaults.subject;
        const gd0 = p0.grade || S.defaults.grade;
        const cat0 = Catalog.get(sbj0, gd0, S.defaults.term, S.defaults.version);
        const pick0 = S._ppm.unitPick || '';
        const unitSelHtml = '<div class="field"><label>归入单元（选一个就应用到上面的考点）</label>' +
          '<select class="input" id="ppmUnitSel" style="width:100%">' +
            '<option value=""' + (pick0 ? '' : ' selected') + '>— 不改单元，保持上面这样 —</option>' +
            '<option value="无单元"' + (pick0 === '无单元' ? ' selected' : '') + '>无单元（不归入任何单元）</option>' +
            cat0.map(function (u) {
              return '<option value="' + esc(u) + '"' + (pick0 === u ? ' selected' : '') + '>' + esc(u) + '</option>';
            }).join('') +
          '</select>' +
          (pick0 ? '<p class="muted small" style="margin:6px 2px 0">保存后：这些考点归到「' + esc(pick0) + '」，名字后缀和题目归属一起改。</p>' : '') +
          '</div>';
        UI.sheet({
          title: '确认考点与单元',
          body: '<p class="muted" style="margin-bottom:8px">保存前请核对：<b>第一个考点是主分类</b>（题目卡片显示的就是它）。按住考点左边的 <b>⋮⋮</b> 可以拖动排序，拖到第一位就是主分类；「移除」可删掉不要的考点——<b>新旧考点都在这里，留一个或都留都由你定</b>。</p>' +
            '<div class="field"><label>考点（' + keys.length + ' 个）</label>' +
              '<div id="ppmPts">' + (ptsHtml || '<p class="muted small">还没有考点</p>') + '</div></div>' +
            '<div class="field"><label>归入单元（' + unitsSet.length + ' 个）</label>' + unitsHtml + '</div>' +
            unitSelHtml +
            ((S.session && S.session.unit) ? '<p class="muted small">练习章节：' + esc(S.session.unit) + '（这份练习所有题默认都归它，可在页面上修改）</p>' : '') +
            '<div class="row mt12" style="gap:8px">' +
              '<button class="btn ghost grow" data-act="ppmc:back">← 返回修改</button>' +
              '<button class="btn primary grow" data-act="ppmc:save"' + (keys.length ? '' : ' disabled') + '>✓ 完成保存</button>' +
            '</div>',
          onMount: function (root) {
            ppmWireDrag(root);
            const selEl = root.querySelector('#ppmUnitSel');
            if (selEl) {
              selEl.addEventListener('change', function () {
                if (S._ppm) S._ppm.unitPick = selEl.value || '';
                S._ppm.confirmSheet();      // 重画一次，选中项和提示同步
              });
            }
            if (S._ppm && S._ppm.scroll != null) {
              const b = root.querySelector('.sheet-b');
              if (b) b.scrollTop = S._ppm.scroll;
              S._ppm.scroll = null;
            }
          }
        });
      };
      S._ppm.render = function (keepSearch) {
        UI.sheet({
          title: '选择考点（可多选）',
          body: '<p class="muted" style="margin-bottom:8px">输入考点前几个字联想；点条目勾选，<b>一道题可同时挂多个考点</b>（<b>第一个是主分类</b>，题目卡片上显示的就是它），各考点题库里都能看到它。</p>' +
            '<div class="search" style="margin-bottom:8px">' +
              '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>' +
              '<input id="ppmSearch" placeholder="输入考点前几个字联想" value="' + esc(keepSearch ? S._ppm.kw : '') + '">' +
            '</div>' +
            '<div id="ppmList">' + listHtml() + '</div>' +
            '<div class="field mt12"><label>没有匹配的？直接新建（内容与上方联想框同步）</label>' +
              '<div class="row" style="gap:8px;align-items:center">' +
                '<input class="input" id="ppmNew" placeholder="如：三角形面积求高" style="flex:1" autocomplete="off">' +
                '<button class="btn soft" data-act="ppm:polish" style="white-space:nowrap;padding:10px 12px">AI 简短</button>' +
                '<button class="btn soft" data-act="ppm:addNew" style="white-space:nowrap">＋加入</button>' +
              '</div>' +
            '</div>' +
            '<div class="row mt12" style="gap:8px">' +
              '<button class="btn ghost grow" data-act="ppm:cancel">取消</button>' + footerBtn() +
            '</div>',
          onMount: function (root) {
            const input = root.querySelector('#ppmSearch');
            const newEl = root.querySelector('#ppmNew');
            if (input) {
              if (keepSearch && S._ppm.kw) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
              input.addEventListener('input', function () {
                S._ppm.kw = input.value;
                root.querySelector('#ppmList').innerHTML = listHtml();
                // 联想输入与新建框同步，方便直接续写新建
                if (newEl) newEl.value = input.value;
              });
            }
          }
        });
      };
      S._ppm.render(false);
    });
  }

  /** 新建考点时选择归入单元（可多选）。返回单元数组（可为空数组=不归入）或 null 取消
   *  v1.51.0：back = 取消时返回上一个弹窗的回调（考点多选层/考点管理页），不再让取消看着像失效 */
  function pickUnitsForPointMulti(name, subject, grade, presetUnits, back) {
    return new Promise(function (resolve) {
      const cat = Catalog.get(subject, grade, S.defaults.term, S.defaults.version);
      const picked = {};
      (presetUnits || []).forEach(function (u) { if (cat.indexOf(u) >= 0) picked[u] = 1; });
      const knownLs = knownLessonsOf('');
      const lessonOpts = knownLs.map(function (L) { return '<option value="' + esc(L) + '">'; }).join('');
      function chipsHtml() {
        return '<div class="chips wrapv">' +
          '<button class="tag' + (!Object.keys(picked).length ? ' active' : '') + '" data-act="pu2:none">不归入单元</button>' +
          cat.map(function (u) {
            return '<button class="tag' + (picked[u] ? ' active' : '') + '" data-act="pu2:pick" data-v="' + esc(u) + '">' + esc(u) + '</button>';
          }).join('') + '</div>';
      }
      UI._resolve = resolve;
      function renderSheet() {
        UI.sheet({
          title: '「' + esc(name) + '」归到哪个单元？（可多选）',
          body: '<p class="muted" style="margin-bottom:8px">选择后考点名会带上「·第N单元」后缀（按第一个单元）；勾选多个单元时，题会同时归到这些单元的题库里。</p>' +
            chipsHtml() +
            '<div class="field mt8"><label>课时（选填，单元下按课时归类考点）</label>' +
              '<input class="input" id="puLesson" placeholder="如：第3课时" list="puLessonList">' +
              '<datalist id="puLessonList">' + lessonOpts + '</datalist></div>' +
            '<div class="row mt12" style="gap:8px">' +
              '<button class="btn ghost grow" data-act="pu2:cancel">取消</button>' +
              '<button class="btn primary grow" data-act="pu2:done">✓ 确定</button>' +
            '</div>',
          onMount: function (root) {
            const b = root.querySelector('.sheet-b');   // 绑在每次重建的 body 上，避免监听器累积
            if (!b) return;
            b.addEventListener('click', function (e) {
              const el = e.target.closest('[data-act^="pu2:"]');
              if (!el) return;
              const act = el.dataset.act;
              if (act === 'pu2:pick') {
                const v = el.dataset.v;
                if (picked[v]) delete picked[v]; else picked[v] = 1;
                const box = root.querySelector('.chips.wrapv');
                if (box) box.outerHTML = chipsHtml();
              } else if (act === 'pu2:none') {
                Object.keys(picked).forEach(k => delete picked[k]);
                const box = root.querySelector('.chips.wrapv');
                if (box) box.outerHTML = chipsHtml();
              } else if (act === 'pu2:done') {
                const li = root.querySelector('#puLesson');
                const r = UI._resolve; UI._resolve = null;
                if (r) r({ units: Object.keys(picked), lesson: (li && li.value.trim()) || '' });
              } else if (act === 'pu2:cancel') {
                /* v1.51.0：取消＝只退出这一步，把上一个弹窗原样请回来（已勾选的考点还在），不是结束整个考点选择 */
                const r = UI._resolve; UI._resolve = null;
                if (r) r(null);
                if (back) { try { const p = back(); if (p && p.catch) p.catch(function () {}); } catch (e) {} }
              }
            });
          }
        });
      }
      renderSheet();
    });
  }

  /* =========================================================
   * 配图构图（v1.26.1）：旋转 90° / 左右·上下镜像 / 拖框裁剪
   * 图形池、已入库配图里点图就打开，保存后原地替换原图
   * ======================================================= */
  let IE = null;   // { src, img, rot, flipH, flipV, onSave }

  function closeImgEditor() {
    const el = document.getElementById('imgEd');
    if (el) el.remove();
    IE = null;
  }

  /** 打开构图层：src 为 dataURI，onSave(newSrc) 保存回调 */
  function openImgEditor(src, onSave) {
    closeImgEditor();
    const el = document.createElement('div');
    el.id = 'imgEd';
    el.className = 'ie';
    el.innerHTML =
      '<div class="ie-top">' +
        '<button class="ie-t" data-ie="cancel">取消</button>' +
        '<b>构图</b>' +
        '<button class="ie-t ie-save" data-ie="save">保存</button>' +
      '</div>' +
      '<p class="ie-hint">拖白框四角裁出要保留的部分；按住上方<b style="color:#34c777">绿点</b>拖动可转到任意角度；旋转、镜像可以反复点，最后点「保存」替换原图。</p>' +
      '<div class="ie-stage"><div class="ie-frame" id="ieFrame">' +
        '<canvas id="ieCanvas"></canvas>' +
        '<div class="crop-box" id="ieBox">' +
          '<span class="ie-rot" title="按住绿点拖动，转到任意角度"><i></i></span>' +
          '<span class="h nw" data-h="nw"></span><span class="h ne" data-h="ne"></span>' +
          '<span class="h sw" data-h="sw"></span><span class="h se" data-h="se"></span>' +
        '</div>' +
      '</div></div>' +
      '<div class="ie-tools">' +
        '<button data-ie="rl">↺ 左转</button>' +
        '<button data-ie="rr">↻ 右转</button>' +
        '<button data-ie="fh">⇋ 左右镜像</button>' +
        '<button data-ie="fv">⇅ 上下镜像</button>' +
        '<button data-ie="reset">↺ 还原</button>' +
      '</div>' +
      '<div class="ie-foot"><span id="ieInfo">整图</span>' +
        '<button data-ie="full">选框铺满</button></div>';
    document.body.appendChild(el);
    ieBindRotate();

    IE = { src: src, img: null, rot: 0, flipH: false, flipV: false, onSave: onSave };

    const img = new Image();
    img.onload = function () {
      if (!IE) return;
      IE.img = img;
      ieRender();
      ieInitCrop();
      ieBindCrop();
    };
    img.onerror = function () { closeImgEditor(); UI.toast('这张图打不开，无法构图'); };
    img.src = src;

    el.querySelectorAll('[data-ie]').forEach(function (b) {
      b.addEventListener('click', function (ev) {
        ev.preventDefault();
        const k = b.dataset.ie;
        if (!IE) return;
        if (k === 'cancel') { closeImgEditor(); return; }
        if (k === 'save') { ieSave(); return; }
        if (!IE.img) return;
        if (k === 'rl') IE.rot = (IE.rot + 270) % 360;
        if (k === 'rr') IE.rot = (IE.rot + 90) % 360;
        if (k === 'fh') IE.flipH = !IE.flipH;
        if (k === 'fv') IE.flipV = !IE.flipV;
        if (k === 'full') { ieInitCrop(); return; }
        if (k === 'reset') { IE.rot = 0; IE.flipH = false; IE.flipV = false; }
        ieRender();
        ieInitCrop();     // 转完/镜像后原选框已失去意义，铺满重选
      });
    });
  }

  /** v1.43.0：构图 · 绿点旋转手柄 —— 按住拖动转到任意角度（靠近 90° 整数倍 4° 内自动吸附） */
  function ieBindRotate() {
    const box = document.getElementById('ieBox');
    const dot = box && box.querySelector('.ie-rot');
    if (!box || !dot) return;
    let st = null;   // { cx, cy, startAng, startRot }
    dot.addEventListener('pointerdown', function (e) {
      e.preventDefault(); e.stopPropagation();
      try { dot.setPointerCapture(e.pointerId); } catch (err) {}
      const r = box.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      st = { cx: cx, cy: cy, startAng: Math.atan2(e.clientY - cy, e.clientX - cx), startRot: IE ? IE.rot : 0 };
    });
    dot.addEventListener('pointermove', function (e) {
      if (!st || !IE) return;
      e.preventDefault();
      let deg = st.startRot + (Math.atan2(e.clientY - st.cy, e.clientX - st.cx) - st.startAng) * 180 / Math.PI;
      const near = Math.round(deg / 90) * 90;
      if (Math.abs(deg - near) < 4) deg = near;   // 快到正角度时吸附，方便对齐
      IE.rot = ((deg % 360) + 360) % 360;
      ieRender();
      ieInitCrop();
    });
    function end() { st = null; }
    dot.addEventListener('pointerup', end);
    dot.addEventListener('pointercancel', end);
  }

  /** 把「旋转（任意角度，v1.43.0）+ 镜像」画进画布（画布就是输出底图，裁剪在其上量） */
  function ieRender() {
    if (!IE || !IE.img) return;
    const img = IE.img;
    const rad = IE.rot * Math.PI / 180;
    const w = img.naturalWidth, h = img.naturalHeight;
    /* 任意角度 → 画布取旋转后的外接矩形（90° 整数倍时公式自动退化成交换宽高） */
    const W = Math.max(1, Math.round(Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad))));
    const H = Math.max(1, Math.round(Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad))));
    const cv = document.getElementById('ieCanvas');
    if (!cv) return;
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.scale(IE.flipH ? -1 : 1, IE.flipV ? -1 : 1);   // 先镜像再旋转 → 左右/上下按屏幕上看到的来
    ctx.rotate(rad);
    ctx.drawImage(img, -w / 2, -h / 2);
    ctx.restore();

    // 等比缩到舞台内（自己算尺寸，保证白框和画布严格对齐）
    const stage = document.querySelector('#imgEd .ie-stage');
    const aw = Math.max(120, (stage ? stage.clientWidth : window.innerWidth) - 4);
    const ah = Math.max(120, window.innerHeight - 300);
    const sc = Math.min(1, aw / W, ah / H);
    cv.style.width = Math.round(W * sc) + 'px';
    cv.style.height = Math.round(H * sc) + 'px';
  }

  /** 选框铺满整图，并更新底部尺寸提示 */
  function ieInitCrop() {
    const cv = document.getElementById('ieCanvas');
    const box = document.getElementById('ieBox');
    if (!cv || !box) return;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) { requestAnimationFrame(ieInitCrop); return; }
    box.style.left = '0px'; box.style.top = '0px';
    box.style.width = w + 'px'; box.style.height = h + 'px';
    ieInfo();
  }

  function ieInfo() {
    const cv = document.getElementById('ieCanvas');
    const box = document.getElementById('ieBox');
    const span = document.getElementById('ieInfo');
    if (!cv || !box || !span) return;
    const ratio = cv.width / Math.max(1, cv.clientWidth);
    const w = Math.round(parseFloat(box.style.width || 0) * ratio);
    const h = Math.round(parseFloat(box.style.height || 0) * ratio);
    span.textContent = (w && h) ? '输出 ' + w + ' × ' + h : '整图';
  }

  /** 拖框：拖角改大小、拖框内移动（和白框手势一致） */
  function ieBindCrop() {
    const cv = document.getElementById('ieCanvas');
    const box = document.getElementById('ieBox');
    if (!cv || !box) return;
    let mode = null, sx = 0, sy = 0, start = null;

    function rect() {
      return {
        left: parseFloat(box.style.left || 0), top: parseFloat(box.style.top || 0),
        width: parseFloat(box.style.width || 0), height: parseFloat(box.style.height || 0)
      };
    }

    box.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      try { box.setPointerCapture(e.pointerId); } catch (err) {}
      mode = (e.target.dataset && e.target.dataset.h) || 'move';
      sx = e.clientX; sy = e.clientY; start = rect();
    });

    box.addEventListener('pointermove', function (e) {
      if (!mode || !start) return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      const W = cv.clientWidth, H = cv.clientHeight;
      const r = Object.assign({}, start);
      const MIN = 36;
      if (mode === 'move') {
        r.left = Util.clamp(start.left + dx, 0, W - start.width);
        r.top = Util.clamp(start.top + dy, 0, H - start.height);
      } else {
        if (mode.indexOf('w') >= 0) {
          const nl = Util.clamp(start.left + dx, 0, start.left + start.width - MIN);
          r.width = start.width + (start.left - nl); r.left = nl;
        }
        if (mode.indexOf('e') >= 0) r.width = Util.clamp(start.width + dx, MIN, W - start.left);
        if (mode.indexOf('n') >= 0) {
          const nt = Util.clamp(start.top + dy, 0, start.top + start.height - MIN);
          r.height = start.height + (start.top - nt); r.top = nt;
        }
        if (mode.indexOf('s') >= 0) r.height = Util.clamp(start.height + dy, MIN, H - start.top);
      }
      box.style.left = Math.round(r.left) + 'px';
      box.style.top = Math.round(r.top) + 'px';
      box.style.width = Math.round(r.width) + 'px';
      box.style.height = Math.round(r.height) + 'px';
      ieInfo();
    });

    function end(e) {
      if (mode) { try { box.releasePointerCapture(e.pointerId); } catch (err) {} }
      mode = null; start = null;
    }
    box.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', end);
  }

  /** 导出：把选框区域画到新画布 → dataURI（文字图形优先无损 PNG） */
  async function ieSave() {
    if (!IE || !IE.img) return;
    const cv = document.getElementById('ieCanvas');
    const box = document.getElementById('ieBox');
    if (!cv || !box) return;
    const ratio = cv.width / Math.max(1, cv.clientWidth);
    const sx = Util.clamp(parseFloat(box.style.left || 0) * ratio, 0, cv.width - 1);
    const sy = Util.clamp(parseFloat(box.style.top || 0) * ratio, 0, cv.height - 1);
    const sw = Math.min(parseFloat(box.style.width || 0) * ratio, cv.width - sx);
    const sh = Math.min(parseFloat(box.style.height || 0) * ratio, cv.height - sy);
    if (!(sw > 1 && sh > 1)) { UI.toast('选框太小了，请拖大一点'); return; }

    const MAXS = 1600;   // 配图不需要超过 1600px，防止数据太大
    const k = Math.min(1, MAXS / Math.max(sw, sh));
    const ow = Math.max(1, Math.round(sw * k));
    const oh = Math.max(1, Math.round(sh * k));
    const out = document.createElement('canvas');
    out.width = ow; out.height = oh;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, ow, oh);
    if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(cv, sx, sy, sw, sh, 0, 0, ow, oh);

    const png = /^data:image\/png/i.test(IE.src) && ow * oh <= 1400 * 1400;
    let url = '';
    try { url = out.toDataURL(png ? 'image/png' : 'image/jpeg', 0.92); } catch (e) { url = ''; }
    if (!url) { UI.toast('保存失败，请重试'); return; }
    const cb = IE.onSave;
    closeImgEditor();
    if (cb) await cb(url);
  }

  /** 确认页图形池弹层：右上角「多选」→ 批量勾选 → 配到本题 / 删除；普通模式单图配到本题 / 删除 */
  function poolOwnerOf(src) {
    let owner = -1;
    S.drafts.forEach(function (dd, di) {
      if (owner < 0 && (dd.images || []).indexOf(src) >= 0) owner = di;
    });
    return owner;
  }

  /** 一个图形只归一道题：先从其他题上摘下来，再配给目标题 */
  function poolAssignSrcs(draftIndex, srcs) {
    const draft = S.drafts[draftIndex];
    if (!draft) return;
    (srcs || []).forEach(function (src) {
      S.drafts.forEach(function (dd) {
        if (dd === draft) return;
        const x = (dd.images || []).indexOf(src);
        if (x >= 0) dd.images.splice(x, 1);
      });
      draft.images = draft.images || [];
      if (draft.images.indexOf(src) < 0) draft.images.push(src);
    });
  }

  /** 图形池展示顺序（v1.27.0）：其余按题目顺序排，老师亲手配到题的沉到最下方（按配的先后） */
  function poolOrderIdx(s) {
    s.imgManual = s.imgManual || {};
    s.imgManualSeq = s.imgManualSeq || 0;
    const all = (s.imgPool || []).map(function (_, pi) { return pi; });
    const normal = [], manual = [];
    all.forEach(function (pi) {
      const src = s.imgPool[pi];
      if (s.imgManual[src]) manual.push(pi); else normal.push(pi);
    });
    normal.sort(function (a, b) {
      const oa = poolOwnerOf(s.imgPool[a]), ob = poolOwnerOf(s.imgPool[b]);
      const ka = oa < 0 ? 9999 : oa, kb = ob < 0 ? 9999 : ob;
      return ka !== kb ? ka - kb : a - b;
    });
    manual.sort(function (a, b) {
      return (s.imgManual[s.imgPool[a]] || 0) - (s.imgManual[s.imgPool[b]] || 0);
    });
    return normal.concat(manual);
  }
  /** 老师亲手选了「配到本题」→ 记一笔，池里排到最下方 */
  function poolMarkManual(srcs) {
    const s = S.session;
    if (!s) return;
    s.imgManual = s.imgManual || {};
    s.imgManualSeq = s.imgManualSeq || 0;
    (srcs || []).forEach(function (src) {
      if (src) s.imgManual[src] = ++s.imgManualSeq;
    });
  }

  function openPoolSheet(i) {
    const s = S.session;
    if (!s) return;
    s.imgPool = s.imgPool || [];
    S.poolSel = S.poolSel || {};
    // 记住当前弹层滚动位置，重渲染后恢复（操作不再跳回顶部）
    const keepScroll = (function () {
      const b = sheetRoot.querySelector('.sheet-b');
      return b ? b.scrollTop : 0;
    })();
    const multi = !!S.poolMulti;
    const n = s.imgPool.length;
    const selCount = Object.keys(S.poolSel).filter(function (k) { return S.poolSel[k]; }).length;
    const tiles = poolOrderIdx(s).map(function (pi) {
      const src = s.imgPool[pi];
      const owner = poolOwnerOf(src);
      const onThis = owner === i;
      const sel = !!S.poolSel[pi];
      if (multi) {
        // 多选模式：整块可点（命中面积大、不灵敏问题解决），选圈只改样式不重建
        return '<div class="pool-tile selectable' + (sel ? ' sel-on' : '') + (onThis ? ' picked' : '') + '" data-act="dpi:sel" data-i="' + i + '" data-pi="' + pi + '">' +
          '<div class="pool-sel' + (sel ? ' on' : '') + '">' + (sel ? '✓' : '') + '</div>' +
          '<img src="' + src + '" alt="图形' + (pi + 1) + '">' +
          '<span class="pool-tag">' + (onThis ? '✓ 本题' : owner >= 0 ? '第' + (owner + 1) + '题' : '未配置') + '</span>' +
          '</div>';
      }
      return '<div class="pool-tile' + (onThis ? ' picked' : '') + '">' +
        '<img src="' + src + '" alt="图形' + (pi + 1) + '" class="pool-edit" data-act="dpi:edit" data-i="' + i + '" data-pi="' + pi + '">' +
        '<span class="pool-tag">' + (onThis ? '✓ 本题' : owner >= 0 ? '第' + (owner + 1) + '题' : '未配置') + '</span>' +
        '<span class="pool-edit-hint">✎ 构图</span>' +
        '<div class="pool-ops">' +
          '<button data-act="draft:imgToggle" data-i="' + i + '" data-pi="' + pi + '">' + (onThis ? '取消配图' : '配到本题') + '</button>' +
          '<button class="del" data-act="draft:imgDel" data-pi="' + pi + '">删除</button>' +
        '</div></div>';
    }).join('');
    const head = '<div class="row between" style="margin-bottom:8px;align-items:center">' +
      '<span class="muted">' + (multi ? '多选模式：点图形勾选（再点取消）' : '按题目顺序排；你亲手配到题的沉到最下方。点图可旋转 / 裁剪 / 镜像') + '</span>' +
      '<button class="small" style="color:var(--brand);font-weight:600" data-act="dpi:mode" data-i="' + i + '">' +
        (multi ? '✕ 退出多选' : '☑ 多选') + '</button></div>';
    const ops = multi
      ? '<div class="row" style="gap:8px;margin-bottom:10px">' +
          '<button class="btn soft sm" data-act="dpi:all" data-i="' + i + '">' + (n && selCount === n ? '取消全选' : '全选') + '</button>' +
          '<button class="btn primary sm grow" data-act="dpi:assign" data-i="' + i + '"' + (selCount ? '' : ' disabled') + '>配到本题（' + selCount + '）</button>' +
          '<button class="btn danger-soft sm" data-act="dpi:delSel" data-i="' + i + '"' + (selCount ? '' : ' disabled') + '>删除所选</button>' +
        '</div>'
      : '';
    UI.sheet({
      title: '为第 ' + (i + 1) + ' 题配图（池内 ' + n + ' 张）',
      acts: '<button class="sheet-add" data-act="dpi:addLocal" data-i="' + i + '">＋ 本地图片</button>',      body: head + ops +
        '<div class="pool-grid">' + (tiles || '<div class="empty small" style="padding:14px">图形池是空的，点右上角「＋ 本地图片」添加</div>') + '</div>' +
        '<button class="btn ghost block mt12" data-act="dpi:addLocal" data-i="' + i + '">＋ 添加本地图片</button>',
      onMount: function () {
        if (keepScroll) {
          const b = sheetRoot.querySelector('.sheet-b');
          if (b) b.scrollTop = keepScroll;
        }
      }
    });
  }

  /** 多选模式下原地刷新勾选状态（不重建弹层，不丢滚动、不闪烁） */
  function poolSelUIRefresh() {
    const s = S.session;
    const selCount = Object.keys(S.poolSel || {}).filter(function (k) { return S.poolSel[k]; }).length;
    sheetRoot.querySelectorAll('[data-act="dpi:sel"]').forEach(function (el) {
      const on = !!S.poolSel[+el.dataset.pi];
      el.classList.toggle('sel-on', on);
      const c = el.querySelector('.pool-sel');
      if (c) { c.classList.toggle('on', on); c.textContent = on ? '✓' : ''; }
    });
    const ab = sheetRoot.querySelector('[data-act="dpi:assign"]');
    if (ab) { ab.disabled = !selCount; ab.textContent = '配到本题（' + selCount + '）'; }
    const db = sheetRoot.querySelector('[data-act="dpi:delSel"]');
    if (db) db.disabled = !selCount;
    const allBtn = sheetRoot.querySelector('[data-act="dpi:all"]');
    if (allBtn && s) allBtn.textContent = (s.imgPool.length && selCount === s.imgPool.length) ? '取消全选' : '全选';
  }

  /** 已入库题目的配图弹层：点图勾选（可多选批量删）、✕ 单张移除、＋ 添加图片
   *  删图后原地刷新弹层，不回题卡页面。 */
  function qImgsSheet(q) {
    S._qImgId = q.id;
    const imgs = q.images || [];
    const sel = S.imgSel || {};
    const selCount = imgs.filter(function (_, k) { return sel[k]; }).length;
    const list = imgs.map(function (src, k) {
      return '<div class="dimg-item' + (sel[k] ? ' sel-on' : '') + '" data-act="q:imgPick" data-k="' + k + '">' +
        '<span class="dimg-pick' + (sel[k] ? ' on' : '') + '">' + (sel[k] ? '✓' : '') + '</span>' +
        '<img src="' + src + '" alt="题目图形">' +
        '<button class="dimg-e" data-act="q:imgEdit" data-id="' + q.id + '" data-k="' + k + '" aria-label="旋转裁剪镜像">✎ 构图</button>' +
        '<button class="dimg-x" data-act="q:imgDel" data-id="' + q.id + '" data-k="' + k + '" aria-label="移除图形">✕</button></div>';
    }).join('') || '<div class="empty small" style="padding:14px">这道题还没有图形，点下面按钮添加</div>';
    UI.sheet({
      title: '配图 · ' + (q.pointName || '未分类'),
      body: (q.fromSync && !imgs.length
          ? '<p class="small" style="background:var(--warn-soft,#fff7ed);color:#8a5300;border-radius:8px;padding:8px 10px;line-height:1.7;margin-bottom:8px">这道题是从另一台设备自动同步来的，<b>配图不随自动同步走</b>。要看原图：回原来那台设备点「导出数据」，再到这台设备「导入 JSON」把图带过来。</p>'
          : '') +
        '<p class="muted" data-sheet="imgs" style="margin-bottom:10px">点图片勾选（可多选），再点「删除所选」一次删掉；点 ✎ 构图 可旋转 / 裁剪 / 镜像这张图。删完停在这里，不会跳回题目卡。</p>' +
        '<div>' + list + '</div>' +
        (imgs.length
          ? '<div class="lass-bar">' +
              '<div class="row between" style="margin-bottom:8px">' +
                '<span class="small" style="font-weight:600">已选 ' + selCount + ' 张</span>' +
                '<span class="row" style="gap:8px">' +
                  '<button class="small" style="color:var(--brand);font-weight:600" data-act="q:imgAll" data-v="1">全选</button>' +
                  '<button class="small" style="color:var(--ink-3)" data-act="q:imgAll" data-v="">取消全选</button>' +
                '</span>' +
              '</div>' +
              '<div class="row" style="gap:8px">' +
                '<button class="btn ghost grow" data-act="q:imgAdd" data-id="' + q.id + '">＋ 添加图形</button>' +
                '<button class="btn danger-soft' + (selCount ? ' grow' : '') + '" data-act="q:imgDelSel"' + (selCount ? '' : ' disabled') + '>删除所选' + (selCount ? '（' + selCount + '）' : '') + '</button>' +
              '</div>' +
            '</div>'
          : '<button class="btn ghost block mt12" data-act="q:imgAdd" data-id="' + q.id + '">＋ 添加图形</button>')
    });
  }

  /** 配图弹层原地刷新（保持滚动位置；弹层没开就什么都不做） */
  async function refreshQImgsSheet() {
    const id = S._qImgId;
    if (!id || !sheetRoot.classList.contains('show')) return;
    const fresh = await DB.get('questions', id);
    if (!fresh) return;
    sheetRedraw(function () { qImgsSheet(fresh); });
  }

  /* =========================================================
   * 举一反三
   * ======================================================= */
  async function openGenSheet(question) {
    UI.sheet({ title: '举一反三', body: '<div class="empty small" style="padding:24px 0">正在出题，请稍候…</div>' });
    const res = await Generator.generate({
      question: question, point: question.pointName, count: 3,
      subject: question.subject, grade: question.grade
    });
    S._gen = { question: question, items: res.items, mode: res.mode };
    renderGenSheet();
  }

  function renderGenSheet() {
    const g = S._gen;
    if (!g || !g.items.length) { UI.close(); return; }
    const modeText = { ai: 'AI 仿写', template: '模板出题', mutate: '数字变体' }[g.mode] || '';
    const body = '<p class="muted" style="margin-bottom:10px">' + modeText +
      ' · 文字、答案、思路都可以直接改，改完一起入库</p>' +
      g.items.map(function (it, i) {
        return '<div class="gen-item">' +
          '<textarea class="textarea" data-gen="text" data-i="' + i + '" style="min-height:92px">' + esc(it.text) + '</textarea>' +
          '<input class="input mt8" data-gen="answer" data-i="' + i + '" placeholder="答案" value="' + esc(it.answer || '') + '">' +
          '<input class="input mt8" data-gen="solution" data-i="' + i + '" placeholder="解题思路" value="' + esc(it.solution || '') + '">' +
          '<button class="btn ghost sm mt8" data-act="gen:del" data-i="' + i + '">删掉这道</button>' +
          '</div>';
      }).join('') +
      '<button class="btn primary block mt12" data-act="gen:saveall">全部入库（' + g.items.length + ' 题）</button>';
    UI.sheet({ title: '举一反三 · ' + (g.question.pointName || ''), body: body });
  }

  /** 组卷弹层：按考点/单元多选 + 锁定题型 + 自动抽题 / 手动勾题 */
  function pbuildSheet() {
    const st = S._pbuild;
    if (!st) return;
    const qs = S._pbuildQs || [];
    const unitSet = {}; const pointSet = {};
    qs.forEach(function (q) {
      qUnitsOf(q).forEach(function (u) { if (u !== '未归类') unitSet[u] = 1; });
      qPointsOf(q).forEach(function (p) { if (p.name !== '未分类') pointSet[p.name] = 1; });
    });
    const options = st.mode === 'point' ? Object.keys(pointSet) : Object.keys(unitSet);
    const typeChips = CONFIG.questionTypes.map(function (t) {
      return '<button class="tag' + (st.types[t] ? ' active' : '') + '" data-act="rv:pbT" data-v="' + esc(t) + '">' + esc(t) + '</button>';
    }).join('');
    const selChips = options.map(function (v) {
      return '<button class="tag' + (st.sel[v] ? ' active' : '') + '" data-act="rv:pbSel" data-v="' + esc(v) + '">' + esc(v) + '</button>';
    }).join('');
    UI.sheet({
      title: '组卷 · 按考点 / 单元',
      body: '<div class="field"><label>按什么筛选</label>' +
        '<div class="chips" style="flex-wrap:wrap;overflow:visible">' +
          '<button class="tag' + (st.mode === 'point' ? ' active' : '') + '" data-act="rv:pbMode" data-v="point">按考点</button>' +
          '<button class="tag' + (st.mode === 'unit' ? ' active' : '') + '" data-act="rv:pbMode" data-v="unit">按单元</button>' +
        '</div></div>' +
        '<div class="field"><label>选择' + (st.mode === 'point' ? '考点' : '单元') + '（可多选）</label>' +
          (options.length ? '<div class="chips wrapv">' + selChips + '</div>' : '<p class="muted">题库里还没有可选项目</p>') + '</div>' +
        '<div class="field"><label>锁定题型（可多选，只抽这些题型）</label>' +
          '<div class="chips" style="flex-wrap:wrap;overflow:visible">' + typeChips + '</div></div>' +
        '<div class="field"><label>每种题型抽几道</label>' +
          '<input class="input" type="number" id="rvPer" min="1" max="30" value="' + (st.per || 5) + '"></div>' +
        '<div class="row mt12" style="gap:8px">' +
          '<button class="btn ghost grow" data-act="rv:pbCancel">取消</button>' +
          '<button class="btn soft grow" data-act="rv:pbManual">去手动勾题</button>' +
          '<button class="btn primary grow" data-act="rv:pbAuto">🎯 自动抽题成卷</button>' +
        '</div>'
    });
  }

  /* =========================================================
   * 按单元合并考点（题库浏览模式 · 合并考点按钮）
   * ======================================================= */
  function unitMergeSheet(unit, fresh) {
    const qs = (S.cache.bankQ || []).filter(function (q) { return qUnitsOf(q).indexOf(unit) >= 0; });
    const byPoint = {};
    qs.forEach(function (q) {
      qPointsOf(q).forEach(function (p) {
        if (!p.id) return;   // 没有考点记录的（未分类）不参与合并
        const e = byPoint[p.id] || (byPoint[p.id] = { id: p.id, name: p.name, count: 0 });
        e.count++;
      });
    });
    const list = Object.keys(byPoint).map(function (k) { return byPoint[k]; });
    if (list.length < 2) {
      UI.sheet({ title: '合并考点 · ' + unit, body: '<p class="muted">这个单元里可选的考点少于 2 个，不需要合并。</p>' });
      return;
    }
    // 已选状态只在首次打开时初始化（重渲染时保留勾选）
    if (!S._mergeSel || fresh || S._mergeSel.unit !== unit) {
      S._mergeSel = { unit: unit, picked: {}, kw: '' };
    } else {
      S._mergeSel.unit = unit;
    }
    const mkw = (S._mergeSel.kw || '').trim().toLowerCase();
    const mlist = mkw ? list.filter(function (p) { return p.name.toLowerCase().indexOf(mkw) >= 0; }) : list;
    UI.sheet({
      title: '合并考点 · ' + unit,
      body: '<div class="search" style="margin:0 0 8px">' +
          '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>' +
          '<input id="umSearch" placeholder="搜考点名" value="' + esc(S._mergeSel.kw || '') + '">' +
        '</div>' +
        '<p class="muted" style="margin-bottom:8px">点选要合并的考点（可多选），下一步选一个作为保留的考点，其余考点的题都会归过去。' + (mlist.length !== list.length ? '（已筛出 ' + mlist.length + ' / ' + list.length + ' 个）' : '') + '</p>' +
        '<div class="chips wrapv">' + mlist.map(function (p) {
          return '<button class="tag' + (S._mergeSel.picked[p.id] ? ' active' : '') + '" data-act="um:sel" data-id="' + esc(p.id) + '" data-name="' + esc(p.name) + '">' +
            esc(p.name) + ' · ' + p.count + '</button>';
        }).join('') + '</div>' +
        '<button class="btn primary block mt12" data-act="um:chooseTarget"' + (Object.keys(S._mergeSel.picked).length >= 2 ? '' : ' disabled') + '>下一步：选保留的考点</button>'
    });
    const umInput = document.getElementById('umSearch');
    if (umInput) {
      umInput.addEventListener('input', function () {
        S._mergeSel.kw = umInput.value.trim();
        unitMergeSheet(unit);
        const again = document.getElementById('umSearch');
        if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
      });
    }
  }

  function unitMergeTargetSheet() {
    const st = S._mergeSel;
    const ids = Object.keys(st.picked);
    if (ids.length < 2) { UI.toast('至少选 2 个考点才能合并'); return; }
    UI.sheet({
      title: '合并到哪个考点？',
      body: '<p class="muted" style="margin-bottom:8px">选中的考点题目都会归到它名下，其余考点删除（别名保留）。</p>' +
        '<div class="chips wrapv">' + ids.map(function (id) {
          return '<button class="tag" data-act="um:do" data-id="' + esc(id) + '">' + esc(st.picked[id]) + '</button>';
        }).join('') + '</div>' +
        '<button class="btn ghost block mt12" data-act="um:back">← 重选考点</button>'
    });
  }

  /* =========================================================
   * 示例数据：苏教版五年级上册（2026 新教材）配套练习
   * ======================================================= */
  const SEED = [
    /* —— 图形的运动 —— */
    { text: '把一个图形绕某一点旋转 90° 后，什么变了，什么没变？',
      point: '图形的旋转与平移', unit: '图形的运动', batch: '苏教版五上 · P6 练一练',
      solution: '旋转后位置和方向变了，图形的形状、大小都不变。',
      answer: '位置和方向变了，形状、大小不变', type: '应用题', difficulty: 1 },
    { text: '在方格纸上，把三角形向右平移 5 格，再向下平移 3 格。平移后图形的形状和大小改变了吗？',
      point: '图形的旋转与平移', unit: '图形的运动', batch: '苏教版五上 · P8 练习',
      solution: '平移只改变位置，形状、大小不变。',
      answer: '没有改变', type: '应用题', difficulty: 1 },

    /* —— 多边形的面积 —— */
    { text: '一个平行四边形花坛的底是 6 米，高是 4.5 米，它的面积是多少平方米？',
      point: '平行四边形面积', unit: '多边形的面积', batch: '苏教版五上 · P36 练一练',
      solution: 'S=ah，用底×对应的高。',
      answer: '27 平方米', type: '应用题', difficulty: 1 },
    { text: '一块三角形玻璃的面积是 24 平方分米，底是 8 分米，它的高是多少分米？',
      point: '三角形面积求高', unit: '多边形的面积', batch: '苏教版五上 · P40 练一练',
      solution: '由 S=ah÷2 反解 h=2S÷a：先算 24×2=48，再除以 8。',
      answer: '6 分米', type: '应用题', difficulty: 2 },
    { text: '一个梯形上底 3 厘米，下底 7 厘米，高 5 厘米，它的面积是多少平方厘米？',
      point: '梯形面积', unit: '多边形的面积', batch: '苏教版五上 · P42 练一练',
      solution: 'S=(a+b)×h÷2，先算上下底之和，再乘高除以 2。',
      answer: '25 平方厘米', type: '应用题', difficulty: 2 },
    { text: '一块平行四边形麦田，底 250 米，高 160 米。这块麦田有多少公顷？',
      point: '公顷与平方千米', unit: '多边形的面积', batch: '苏教版五上 · P45 练习',
      solution: '先求面积 250×160=40000 平方米，再除以进率 10000 化成公顷。',
      answer: '4 公顷', type: '应用题', difficulty: 2 },

    /* —— 小数乘法和除法(一) —— */
    { text: '计算：0.72 × 5',
      point: '小数乘整数', unit: '小数乘法和除法(一)', batch: '苏教版五上 · P55 例1',
      solution: '先按 72×5 算出 360，因数里有一位小数，从右起数出一位点上小数点。',
      answer: '3.6', type: '计算题', difficulty: 1 },
    { text: '计算：12.6 ÷ 6（想一想：商的小数点要和谁对齐？）',
      point: '小数除以整数', unit: '小数乘法和除法(一)', batch: '苏教版五上 · P58 例2',
      solution: '按整数除法的方法计算，商的小数点要和被除数的小数点对齐。',
      answer: '2.1', type: '计算题', difficulty: 1 },

    /* —— 可能性 —— */
    { text: '袋子里有 3 个红球和 5 个白球，任意摸一个，摸到哪种球的可能性大？为什么？',
      point: '可能性大小', unit: '可能性', batch: '苏教版五上 · P66 练一练',
      solution: '先数总数 8 个，白球个数多，摸到白球的可能性大。',
      answer: '白球的可能性大', type: '应用题', difficulty: 1 },

    /* —— 因数与倍数 —— */
    { text: '在 4、7、12、15、18 这五个数中，哪些数是 3 的倍数？哪些数含有因数 5？',
      point: '因数与倍数', unit: '因数与倍数', batch: '苏教版五上 · P72 练习',
      solution: '用 3、5 逐一试除判断：12、15、18 是 3 的倍数；15 含因数 5。',
      answer: '3 的倍数：12、15、18；含因数 5：15', type: '填空题', difficulty: 1 },
    { text: '两个数的最大公因数是 4，最小公倍数是 24，其中一个数是 8，另一个数是多少？',
      point: '公因数与公倍数', unit: '因数与倍数', batch: '苏教版五上 · 单元测试',
      solution: '两数乘积 = 最大公因数 × 最小公倍数：4×24÷8=12。',
      answer: '12', type: '应用题', difficulty: 3 },

    /* —— 用字母表示数量关系(一) —— */
    { text: '一辆汽车每小时行 v 千米，行了 t 小时。用含有字母的式子表示一共行的千米数；当 v=80、t=3 时，一共行了多少千米？',
      point: '用字母表示数', unit: '用字母表示数量关系(一)', batch: '苏教版五上 · P80 例题',
      solution: '路程=速度×时间，写作 vt；代入 80×3 计算。',
      answer: 'vt；240 千米', type: '填空题', difficulty: 2 },

    /* —— 观察物体(三) —— */
    { text: '用 4 个同样大的正方体摆一个横着的长方体，从正面、上面和侧面看到的分别是什么形状？',
      point: '观察物体', unit: '观察物体(三)', batch: '苏教版五上 · P92 练一练',
      solution: '先摆一摆，再从三个方向逐一观察：正面和上面是长方形，侧面是两个正方形拼成。',
      answer: '正面、上面是长方形，侧面由 2 个正方形拼成（以实际摆法为准）', type: '应用题', difficulty: 1 }
  ];

  async function seedDemo() {
    const subject = S.defaults.subject || '数学';
    const grade = S.defaults.grade || '五年级';
    for (const s of SEED) {
      const res = await Normalize.resolve(s.point, { subject: subject, grade: grade });
      await Store.Questions.create({
        subject: subject, grade: grade,
        unit: s.unit || '',
        pointId: res.point.id, pointName: res.point.name,
        type: s.type, difficulty: s.difficulty,
        text: s.text, answer: s.answer, solution: s.solution,
        source: 'demo', confidence: 0.9, needsConfirm: false
      });
    }
    await Store.Points.recount();
    UI.toast('已载入苏教版五上新教材示例练习（' + SEED.length + ' 题）');
    await render();
  }

  /* =========================================================
   * 动作表
   * ======================================================= */
  /** 按 cf 分段结果替换第 i 道草稿（draft:split 与编辑保存里的 cf 拆分共用）
   *  v1.50.0：第一段＝原题本身，老师已编辑/确认的考点原样保留；只有新拆出来的题重新待确认考点 */
  function splitDraftAt(i, parts) {
    const draft = S.drafts[i];
    if (!draft) return;
    const merged = parts.map(function (p, k) {
      const base = Object.assign({}, draft, {
        key: Util.uid('d'), no: p.no, text: p.text, subs: p.subs, options: p.options,
        answer: p.answer, solution: p.solution, type: p.type, difficulty: p.difficulty,
        // 配图只留给第一段且各自独立副本：防止拆分后几段共用同一数组，改一段的图影响其他段
        images: k === 0 ? (draft.images || []).slice() : []
      });
      if (k === 0) return base;   // 原题：point / points / needsConfirm / pointUser / aiPending 全部照旧
      /* 新拆出来的题：不继承原题考点，重新走 AI 归类 → 待确认考点 */
      base.point = '';
      base.pointId = '';
      base.pointUnit = '';
      base.points = [];
      base.confidence = 0;
      base.needsConfirm = true;
      base.pointUser = false;
      base.aiPending = true;
      if (draft.reviewAuto) { base.reviewUnits = []; base.reviewAuto = false; }
      return base;
    });
    S.drafts.splice.apply(S.drafts, [i, 1].concat(merged));
  }

  const ACTIONS = {
    'goto': function (d) { return navigate(d.to, d.id ? { id: d.id } : {}); },
    'back': back,
    'sheet:close': function () { UI.close(); },
    'dlg:no': function () { UI.close(); const r = UI._resolve; UI._resolve = null; if (r) r(null); },
    'dlg:yes': function () { UI.close(); const r = UI._resolve; UI._resolve = null; if (r) r(true); },
    'dlg:pick': function (d) {
      const opts = UI._pickOpts || [];
      const op = opts[+d.v];
      UI.close();
      const r = UI._resolve;
      UI._resolve = null; UI._pickOpts = null;
      if (r) r(op ? op.value : null);
    },
    'dlg:ok': function () {
      const el = document.getElementById('dlgInput');
      const v = el ? el.value : '';
      UI.close();
      const r = UI._resolve; UI._resolve = null; if (r) r(v);
    },

    /* ---- 拍照 ---- */
    'cap:start': function () { ensureSession().mode = 'photo'; startCapture(); },
    'ot:start': function () {
      S.session = null;               // 全新解析会话
      const s = ensureSession();
      s.mode = 'text';
      navigate('capture');
    },
    'ot:more': function () {
      const s = ensureSession();
      s.mode = 'text';
      s.stage = 'pick';
      navigate('capture');
    },
    'ot:copy': async function (d) {
      const im = S.session && S.session.images[+d.i];
      if (!im) return;
      const ok = await copyText(im.text || '');
      UI.toast(ok ? '已复制到剪贴板' : '复制失败，请长按文字手动选择复制', 2200);
    },
    'ot:copyAll': async function () {
      const s = S.session;
      if (!s) return;
      const all = s.images.map(function (im, i) {
        return '【图 ' + (i + 1) + '】\n' + (im.text || '');
      }).join('\n\n');
      const ok = await copyText(all);
      UI.toast(ok ? '全部文字已复制' : '复制失败，请长按文字手动复制', 2200);
    },
    'ot:tobank': async function () {
      const s = S.session;
      if (!s) return;
      buildDrafts();
      if (!S.drafts.length) { UI.toast('没有解析出文字，请重新拍照'); return; }
      s.stage = 'confirm';
      await navigate('confirm');
      await classifyDrafts();
    },
    'cap:add': function () {
      UI.sheet({
        title: '添加图片',
        body: '<div class="row" style="gap:10px">' +
          '<button class="btn primary grow lg" data-act="cap:camera">拍照</button>' +
          '<button class="btn ghost grow lg" data-act="cap:album">从相册选择</button></div>' +
          '<p class="muted mt12">相册支持一次选多张，会自动按选择顺序排列。</p>'
      });
    },
    'cap:camera': function () { UI.close(); document.getElementById('fileCamera').click(); },
    'cap:album': function () { UI.close(); document.getElementById('fileAlbum').click(); },
    'cap:pick': function () { document.getElementById('fileAlbum').click(); },
    'doc:pick': function () { document.getElementById('fileDoc').click(); },
    'cap:rotate': async function (d) {
      const im = S.session.images[+d.i];
      im.blob = await ImageTool.rotate(im.blob, 90);
      URL.revokeObjectURL(im.url);
      im.url = URL.createObjectURL(im.blob);
      await render();
    },
    'cap:crop': function (d) { navigate('crop', { index: +d.i }); },
    'cap:retake': function (d) {
      const im = S.session.images[+d.i];
      URL.revokeObjectURL(im.url);
      S.session.images.splice(+d.i, 1);
      document.getElementById('fileCamera').click();
      render();
    },
    'cap:del': async function (d) {
      const ok = await UI.confirm('删除第 ' + (+d.i + 1) + ' 张图片？');
      if (!ok) return;
      const im = S.session.images[+d.i];
      URL.revokeObjectURL(im.url);
      S.session.images.splice(+d.i, 1);
      await render();
    },
    'cap:run': function () { runOCR(); },
    'cap:manual': async function () {
      const text = await UI.prompt({
        title: '粘贴题目文字', rows: 8,
        placeholder: '把题目文字粘贴到这里，支持 “1. … 2. …” 多题'
      });
      if (!text || !text.trim()) return;
      const s = ensureSession();
      s.images.forEach(im => URL.revokeObjectURL(im.url));
      s.images = [];
      s.images.push({ id: Util.uid('im'), blob: null, url: '', status: 'done', text: text, pct: 1 });
      buildDrafts();
      s.stage = 'confirm';
      await navigate('confirm');
      await classifyDrafts();
    },

    /* ---- 裁剪 ---- */
    'crop:apply': async function () {
      const im = S.session && S.session.images[S.params.index];
      if (!im || !S._crop) return back();
      const r = S._crop.rect();
      const scale = S._crop.img.naturalWidth / S._crop.img.clientWidth;
      const blob = await ImageTool.crop(im.blob, {
        x: r.left * scale, y: r.top * scale, w: r.width * scale, h: r.height * scale
      });
      URL.revokeObjectURL(im.url);
      im.blob = blob;
      im.url = URL.createObjectURL(blob);
      UI.toast('已裁剪');
      await back();
    },
    'crop:rotate': async function () {
      const im = S.session.images[S.params.index];
      im.blob = await ImageTool.rotate(im.blob, 90);
      URL.revokeObjectURL(im.url);
      im.url = URL.createObjectURL(im.blob);
      await render();
    },
    'crop:reset': function () { render(); },

    /* ---- 确认页 ---- */
    'confirm:cancel': async function () {
      S.session.stage = 'pick';
      await navigate('capture');
    },
    'confirm:add': function () {
      histPush();   // v1.61.0
      S.drafts.push({
        key: Util.uid('d'), imgIndex: 0, no: S.drafts.length + 1,
        text: '', subs: [], options: [], answer: '', solution: '',
        type: '应用题', difficulty: 2, point: '', pointId: '', confidence: 1,
        reviewUnits: [], needsConfirm: true, aiPending: false
      });
      render();
      setTimeout(function () {
        ACTIONS['draft:edit']({ i: String(S.drafts.length - 1) });
      }, 60);
    },
    /* 草稿卡题型 / 难度标签：点一下直接改（v1.19.0） */
    'draft:type': function (d) {
      const i = +d.i, dd = S.drafts[i];
      if (!dd) return;
      UI.sheet({
        title: '改题型（草稿）',
        body: '<p class="muted" style="margin-bottom:8px">当前：' + esc(dd.type) + '。点一个就改过去。</p>' +
          '<div class="chips wrapv">' +
          CONFIG.questionTypes.map(function (t) {
            return '<button class="tag' + (dd.type === t ? ' active' : '') + '" data-act="draft:typeSet" data-i="' + i + '" data-v="' + esc(t) + '">' + esc(t) + '</button>';
          }).join('') + '</div>'
      });
    },
    'draft:typeSet': function (d) {
      const dd = S.drafts[+d.i];
      if (!dd) return;
      histPush();   // v1.61.0
      dd.type = d.v;
      UI.close();
      render();
    },
    'draft:diff': function (d) {
      const i = +d.i, dd = S.drafts[i];
      if (!dd) return;
      UI.sheet({
        title: '改难度（草稿）',
        body: '<p class="muted" style="margin-bottom:8px">当前：难度 ' + Number(dd.difficulty) + '。点一档就改过去。</p>' +
          '<div class="chips wrapv">' +
          [1, 2, 3].map(function (n) {
            return '<button class="tag' + (Number(dd.difficulty) === n ? ' active' : '') + '" data-act="draft:diffSet" data-i="' + i + '" data-v="' + n + '">难度 ' + n + '</button>';
          }).join('') + '</div>'
      });
    },
    'draft:diffSet': function (d) {
      const dd = S.drafts[+d.i];
      if (!dd) return;
      histPush();   // v1.61.0
      dd.difficulty = Number(d.v);
      UI.close();
      render();
    },

    'draft:lesson': function (d) {
      const i = +d.i;
      const draft = S.drafts[i];
      const s = S.session;
      if (!draft || !s) return;
      // 复习章节（v1.23.0）：按复习单元多选课时，一题可进多个课时题库
      if (isReviewUnit(s.unit) || draftReviewUnits(draft).length) { reviewLessonSheet(i); return; }
      const unit = lessonUnitOfDraft(draft, s);
      lessonPickSheet({
        mode: 'draft', i: i, unit: unit,
        unitFrom: (!s.unit && unit) ? (draft.point || '') : '',
        subject: s.subject, grade: s.grade,
        cur: draft.lesson || s.lesson || '',
        multi: draftLessonsOf(draft, unit),
        text: draft.text
      });
    },
    /* 点题面直接改字（不用滑到底找「编辑」按钮） */
    'draft:inlineEdit': function (d) {
      S.inlineEdit = +d.i;
      render().then(function () {
        const ta = document.getElementById('ieText');
        if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
      });
    },
    'draft:inlineCancel': async function () {
      S.inlineEdit = null;
      await render();
    },
    'draft:inlineSave': async function (d) {
      const i = +d.i;
      const draft = S.drafts[i];
      const ta = document.getElementById('ieText');
      if (!draft || !ta) { S.inlineEdit = null; await render(); return; }
      const txt = ta.value.trim();
      if (!txt) { UI.toast('题干不能为空'); return; }
      // 跟编辑弹窗同一套：识别到独立一行的 cf 先问要不要拆
      const parts = Splitter.splitByMarker(txt);
      if (parts.length >= 2) {
        const ok = await UI.confirm('识别到独立一行的 cf。要根据它拆成 ' + parts.length + ' 题吗？\n（取消则把 cf 当普通文字保存）');
        if (ok) { S.inlineEdit = null; splitDraftAt(i, parts); await render(); await classifyDrafts(); return; }
      }
      const el = document.querySelector('[data-act="draft:inlineSave"]');
      if (el) { const card = el.closest('.qcard'); if (card) S._scrollAnchor = Math.max(0, card.getBoundingClientRect().top + window.scrollY); }
      histPush();   // v1.61.0：撤销栈记下改题干前
      S.inlineEdit = null;
      draft.text = txt;
      draft.subs = []; draft.options = [];
      // 不改 needsConfirm：黄标只跟考点是否已确认有关（v1.23.2 规则）
      await render();
      UI.toast('已保存题干', 1600);
    },
    /* 点解题思路文字直接改（确认页），可一键清空 */
    'draft:solEdit': function (d) {
      S.solEdit = +d.i;
      render().then(function () {
        const ta = document.getElementById('seSol');
        if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
      });
    },
    'draft:solCancel': async function () {
      S.solEdit = null;
      await render();
    },
    'draft:solClear': async function (d) {
      const i = +d.i;
      const draft = S.drafts[i];
      if (!draft) return;
      histPush();   // v1.61.0
      draft.solution = '';
      S.solEdit = null;
      await render();
      UI.toast('已清空这道题的思路', 1600);
    },
    'draft:solSave': async function (d) {
      const i = +d.i;
      const draft = S.drafts[i];
      const ta = document.getElementById('seSol');
      if (!draft || !ta) { S.solEdit = null; await render(); return; }
      const el = document.querySelector('[data-act="draft:solSave"]');
      if (el) { const card = el.closest('.qcard'); if (card) S._scrollAnchor = Math.max(0, card.getBoundingClientRect().top + window.scrollY); }
      histPush();   // v1.61.0
      draft.solution = ta.value.trim();
      S.solEdit = null;
      await render();
      UI.toast('已保存解题思路', 1600);
    },
    'draft:edit': function (d) {
      const i = +d.i;
      const draft = S.drafts[i];
      if (!draft) return;
      const body = [draft.text].concat(draft.subs || [], draft.options || []).join('\n');
      const typeOpts = CONFIG.questionTypes.map(function (t) {
        return '<option' + ((draft.type || '') === t ? ' selected' : '') + '>' + t + '</option>';
      }).join('');
      const diffOpts = [1, 2, 3].map(function (n) {
        return '<option value="' + n + '"' + (Number(draft.difficulty) === n ? ' selected' : '') + '>难度 ' + n + '</option>';
      }).join('');
      UI.sheet({
        title: '编辑第 ' + (i + 1) + ' 题',
        body: '<div class="field"><label>题干</label>' +
            '<textarea class="textarea" id="deText" data-kb="1" style="min-height:130px">' + esc(body) + '</textarea></div>' +
          '<div class="field"><label>答案（选填）</label>' +
            (isChoiceType(draft.type) ? choicePickHtml(draft.answer, 'de:ansPick', '', 'deAnsPick') : '') +
            (isJudgeType(draft.type) ? judgePickHtml(draft.answer, 'de:judgePick', '', 'deJudgePick') : '') +
            '<input class="input" id="deAns" data-kb="1" value="' + esc(draft.answer || '') + '" placeholder="可留空，入库后随时补"></div>' +
          (isJudgeType(draft.type)
            ? '<div class="field mt8 judge-reason" id="deJudgeReason"' + (judgeNorm(draft.answer) === '×' ? '' : ' style="display:none"') + '>' +
                '<label>错误原因（选填，判 × 时给学生的说明）</label>' +
                '<textarea class="textarea" id="deWrongReason" data-kb="1" style="min-height:60px" placeholder="这题为什么错，可留空">' + esc(draft.wrongReason || '') + '</textarea></div>'
            : '') +
          '<div class="row" style="gap:8px">' +
            '<div class="field" style="flex:1.4;margin:0"><label>题型（可改）</label>' +
              '<select class="select" id="deType">' + typeOpts + '</select></div>' +
            '<div class="field" style="flex:1;margin:0"><label>难度（可改）</label>' +
              '<select class="select" id="deDiff">' + diffOpts + '</select></div>' +
          '</div>' +
          '<div class="field mt8"><div class="row between" style="align-items:center;margin-bottom:2px"><label>解题思路（选填，自动识别的思路可直接清空重写）</label>' +
            '<button class="small muted" data-act="de:clearSol">清空思路</button></div>' +
            '<textarea class="textarea" id="deSol" data-kb="1" style="min-height:80px">' + esc(draft.solution || '') + '</textarea></div>' +
          '<div class="row mt12" style="gap:8px">' +
            '<button class="btn ghost grow" data-act="sheet:close">取消</button>' +
            '<button class="btn primary grow" data-act="draft:editSave" data-i="' + i + '">保存修改</button></div>',
        onMount: function () {
          const sel = document.getElementById('deType');
          if (!sel) return;
          // v1.62.0：题型切换时，选择题/判断题按钮组 + 错误原因框同步显隐
          const applyType = function () {
            const inp = document.getElementById('deAns');
            if (!inp) return;
            const cw = document.getElementById('deAnsPick');
            const jw = document.getElementById('deJudgePick');
            const jr = document.getElementById('deJudgeReason');
            if (cw) cw.style.display = isChoiceType(sel.value) ? '' : 'none';
            if (jw) jw.style.display = isJudgeType(sel.value) ? '' : 'none';
            if (jr) jr.style.display = (isJudgeType(sel.value) && judgeNorm(inp.value) === '×') ? '' : 'none';
            if (isChoiceType(sel.value)) { inp.value = inp.value.toUpperCase(); choicePickRefresh('deAnsPick', inp.value); }
            if (isJudgeType(sel.value)) judgePickRefresh('deJudgePick', inp.value);
          };
          sel.addEventListener('change', applyType);
          const deAnsEl = document.getElementById('deAns');
          if (deAnsEl) deAnsEl.addEventListener('input', function () {
            const jr = document.getElementById('deJudgeReason');
            if (jr && isJudgeType(sel.value)) jr.style.display = judgeNorm(deAnsEl.value) === '×' ? '' : 'none';
          });
          applyType();
        }
      });
    },
    'draft:editSave': async function (d) {
      const i = +d.i;
      const draft = S.drafts[i];
      if (!draft) return;
      const txt = ((document.getElementById('deText') || {}).value || '').trim();
      if (!txt) { UI.toast('题干不能为空'); return; }
      histPush();   // v1.61.0：编辑保存前（含下面可能的拆分分支）记一笔
      // 编辑里识别到独立一行的 cf → 先问要不要按它拆分；选「取消」就当普通文字保存
      const parts = Splitter.splitByMarker(txt);
      if (parts.length >= 2) {
        const ok = await UI.confirm('识别到独立一行的 cf。要根据它把这道题拆成 ' + parts.length + ' 题吗？\n（取消则把 cf 当普通文字保存）');
        if (ok) {
          UI.close();
          splitDraftAt(i, parts);
          await render();
          await classifyDrafts();
          UI.toast('已拆成 ' + parts.length + ' 题');
          return;
        }
      }
      draft.text = txt;
      draft.subs = []; draft.options = [];
      draft.answer = ((document.getElementById('deAns') || {}).value || '').trim();
      draft.answerFromRed = false;
      draft.answerFromDoc = false;
      const t = (document.getElementById('deType') || {}).value;
      if (t) draft.type = t;
      const df = Number((document.getElementById('deDiff') || {}).value);
      if (df) draft.difficulty = df;
      draft.solution = ((document.getElementById('deSol') || {}).value || '').trim();
      // v1.62.0：判断题错误原因（选填）
      const deWr = document.getElementById('deWrongReason');
      if (deWr) draft.wrongReason = deWr.value.trim();
      // v1.23.2：改题干（哪怕内容变了）都不再动「待确认」标记——
      // 黄标只表示「考点是系统自动配的、老师还没确认过」，跟改字无关
      UI.close();
      // 记下这张卡的位置，render 后原地恢复，不再跳卡
      const editCardEl = document.querySelector('[data-act="draft:edit"][data-i="' + i + '"]');
      if (editCardEl) { const card = editCardEl.closest('.qcard'); if (card) S._scrollAnchor = Math.max(0, card.getBoundingClientRect().top + window.scrollY); }
      render();
      UI.toast('已保存：' + draft.type + ' · 难度 ' + draft.difficulty);
    },
    'de:clearSol': function () {
      const el = document.getElementById('deSol');
      if (el) { el.value = ''; el.focus(); }
    },
    'qe:clearSol': function () {
      const el = document.getElementById('qeSol');
      if (el) { el.value = ''; el.focus(); }
    },
    'draft:split': async function (d) {
      const i = +d.i;
      const draft = S.drafts[i];
      const body = [draft.text].concat(draft.subs || [], draft.options || []).join('\n');
      const v = await UI.prompt({
        title: '拆分题目', value: body, rows: 8,
        hint: '在需要断开的位置单独输入一行 cf ，保存后按此拆成多题'
      });
      if (!v) return;
      const parts = Splitter.splitByMarker(v);
      if (parts.length < 2) { UI.toast('没有找到 cf 分隔符，未拆分'); return; }
      histPush();   // v1.61.0
      splitDraftAt(i, parts);
      await render();
      await classifyDrafts();
    },
    'draft:merge': async function (d) {
      const i = +d.i;
      if (i <= 0) return;
      const cur = S.drafts[i], prev = S.drafts[i - 1];
      const body = [cur.text].concat(cur.subs || [], cur.options || []).join('\n');
      histPush();   // v1.61.0
      prev.text = (prev.text + '\n' + body).trim();
      prev.subs = []; prev.options = [];
      prev.type = Splitter.detectType(prev);
      // 合并后只有「考点还没被老师确认过」的才算待确认
      if (!prev.pointUser) prev.needsConfirm = true;
      // 合并两题时，两道题各自的复习单元取并集（不错过任何一边）
      prev.reviewUnits = draftReviewUnits(prev);
      draftReviewUnits(cur).forEach(function (u) {
        if (prev.reviewUnits.indexOf(u) < 0) prev.reviewUnits.push(u);
      });
      // 被合并题的配图转给上一题（避免图形丢失）
      (cur.images || []).forEach(function (src) {
        prev.images = prev.images || [];
        if (prev.images.indexOf(src) < 0) prev.images.push(src);
      });
      S.drafts.splice(i, 1);
      await render();
    },
    'draft:del': async function (d) {
      histPush();   // v1.61.0
      S.drafts.splice(+d.i, 1);
      await render();
    },
    /* 单题「保存并入库」：这一题立刻入库并从草稿里移除，其余草稿继续编辑 */
    'draft:saveOne': async function (d) {
      const s = S.session;
      if (!s) return;
      const draft = S.drafts[+d.i];
      if (!draft) return;
      const batchInput = document.getElementById('batchName');
      if (batchInput && batchInput.value.trim()) s.batchName = batchInput.value.trim();
      const dateInput = document.getElementById('batchDate');
      if (dateInput && dateInput.value) s.batchDate = dateInput.value;
      const pageInput = document.getElementById('batchPage');
      if (pageInput) s.pageNo = pageInput.value.replace(/^[Pp]\.?\s*/, '').trim();
      const lessonInput = document.getElementById('batchLesson');
      if (lessonInput) s.lesson = lessonInput.value.trim();
      syncCurBatchMeta(s);   // v1.45.0：只用本批最新信息，老草稿照旧
      UI.toast('正在入库…');
      const im = s.images[draft.imgIndex];
      let assetId = '';
      if (im && im.blob) { try { assetId = await Store.Assets.save(im.blob); } catch (e) { /* 存图失败不挡入库 */ } }
      // 撤销用快照：入库前的这道题原样留一份（防误触「保存并入库」）
      const snap = JSON.parse(JSON.stringify(draft));
      const qid = await saveDraftOne(draft, s, assetId);
      // v1.61.0：入库也进通用历史栈——记下题库里那道题的完整 doc，撤销时删、恢复时按原 id 写回
      let savedDoc = null;
      if (qid) { try { savedDoc = await DB.get('questions', qid); } catch (e) {} }
      if (savedDoc) S.hist.docs[qid] = savedDoc;
      histPush(qid, savedDoc);
      S.lastSave = qid ? { id: qid, draft: snap, index: S.drafts.indexOf(draft), session: s } : null;
      // 入库后这张卡会被移除：先记下它的位置，render 后下一题正好顶到原位，不跳
      const savedCardEl = document.querySelector('[data-act="draft:saveOne"][data-i="' + (+d.i) + '"]');
      if (savedCardEl) { const card = savedCardEl.closest('.qcard'); if (card) S._scrollAnchor = Math.max(0, card.getBoundingClientRect().top + window.scrollY); }
      const idx = S.drafts.indexOf(draft);
      if (idx >= 0) S.drafts.splice(idx, 1);
      await Store.Points.recount();
      S.defaults.subject = s.subject; S.defaults.grade = s.grade; saveDefaults();
      if (!S.drafts.length) {
        clearSession();
        clearDraftStore();
        S.cache.homeDraft = null;
        UI.toast('已入库，这批题全部完成', 2600);   // v1.54.0：撤销按钮在题卡按钮栏最右边（同屏可点）
        await navigate('bank');
        return;
      }
      storeDraft();
      UI.toast('已入库 1 道，剩 ' + S.drafts.length + ' 道（撤销/恢复点题卡右边「↶ 撤销 / ↷ 恢复」）', 3000);
      await render();
    },
    /* v1.61.0：通用撤销/恢复（确认页所有改动） */
    'hist:undo': async function () { await histUndo(); },
    'hist:redo': async function () { await histRedo(); },
    /* v1.53.0：关掉撤销条（不再给撤销机会，但不撤销已入库的题） */
    'undo:saveHide': function () {
      S.lastSave = null;
      updateUndoSaveBar();
    },
    /* 撤销「保存并入库」：删掉刚入库的那道题，把草稿原样放回原位 */
    'undo:saveOne': async function () {
      const ls = S.lastSave;
      if (!ls) { UI.toast('没有可撤销的入库'); return; }
      S.lastSave = null;
      updateUndoSaveBar();   // v1.53.0：撤销后立刻收起顶部撤销条
      try { await Store.Questions.remove(ls.id); } catch (e) { /* 已不存在也继续恢复草稿 */ }
      if (!S.session) S.session = ls.session;
      S.session.stage = 'confirm';
      S.drafts = S.drafts || [];
      const at = Math.max(0, Math.min(ls.index, S.drafts.length));
      S.drafts.splice(at, 0, ls.draft);
      storeDraft();
      UI.toast('已撤销，题目回到草稿', 2000);
      if (S.page === 'confirm') await render();
      else await navigate('confirm', {}, true);
    },

    /* ---- 配图管理（确认页） ---- */
    'draft:imgs': function (d) {
      S.poolMulti = false; S.poolSel = {};
      openPoolSheet(+d.i);
    },
    'dpi:mode': function (d) {
      S.poolMulti = !S.poolMulti;
      if (!S.poolMulti) S.poolSel = {};
      openPoolSheet(+d.i);
    },
    'dpi:sel': function (d) {
      // 多选模式：只切换勾选状态并原地刷新，不重建弹层（不卡顿、不回顶）
      const pi = +d.pi;
      S.poolSel = S.poolSel || {};
      if (S.poolSel[pi]) delete S.poolSel[pi];
      else S.poolSel[pi] = 1;
      poolSelUIRefresh();
    },
    'dpi:all': function (d) {
      const s = S.session;
      if (!s) return;
      S.poolSel = S.poolSel || {};
      const all = s.imgPool.length && s.imgPool.every(function (src, pi) { return S.poolSel[pi]; });
      s.imgPool.forEach(function (src, pi) {
        if (all) delete S.poolSel[pi]; else S.poolSel[pi] = 1;
      });
      poolSelUIRefresh();
    },
    'dpi:assign': async function (d) {
      const i = +d.i;
      const s = S.session;
      const sel = Object.keys(S.poolSel || {}).map(Number).sort(function (a, b) { return a - b; });
      if (!sel.length) { UI.toast('先点图形选中要配的'); return; }
      const srcs = sel.map(function (pi) { return s.imgPool[pi]; }).filter(Boolean);
      histPush();   // v1.61.0
      poolAssignSrcs(i, srcs);
      poolMarkManual(srcs);
      S.poolSel = {};
      UI.toast('已把 ' + srcs.length + ' 张图形配给第 ' + (i + 1) + ' 题');
      openPoolSheet(i);
      await render();
    },
    'dpi:delSel': async function (d) {
      const i = +d.i;
      const s = S.session;
      const sel = Object.keys(S.poolSel || {}).map(Number);
      if (!sel.length) { UI.toast('先点图形选中要删除的'); return; }
      const srcs = sel.map(function (pi) { return s.imgPool[pi]; }).filter(Boolean);
      const ok = await UI.confirm('删除选中的 ' + srcs.length + ' 张图形？它们会从所有题和图形列表中移除。');
      if (!ok) return;
      histPush();   // v1.61.0
      s.imgPool = s.imgPool.filter(function (src) { return srcs.indexOf(src) < 0; });
      S.drafts.forEach(function (dd) {
        dd.images = (dd.images || []).filter(function (src) { return srcs.indexOf(src) < 0; });
      });
      S.poolSel = {};
      if (!s.imgPool.length) { S.poolMulti = false; UI.close(); UI.toast('已删除所选图形'); }
      else openPoolSheet(i);
      await render();
    },
    'dpi:addLocal': function (d) {
      const i = +d.i;
      const s = S.session;
      if (!s) return;
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.multiple = true;
      input.onchange = async function () {
        const files = Array.from(input.files || []);
        if (!files.length) return;
        s.imgPool = s.imgPool || [];
        const added = [];
        for (const f of files) {
          try {
            const r = await ImageTool.compress(f);
            const src = await blobToDataURL(r.blob);
            if (s.imgPool.indexOf(src) < 0) s.imgPool.push(src);
            if (added.indexOf(src) < 0) added.push(src);
          } catch (e) {
            UI.toast('有图片处理失败：' + (e.message || e));
          }
        }
        if (added.length) {
          // 新加的图直接配到当前题（独占：先从其他题摘下来）
          poolAssignSrcs(i, added);
          poolMarkManual(added);
        }
        UI.toast('已添加 ' + files.length + ' 张本地图片');
        if (s.imgPool.length) openPoolSheet(i);
        await render();
      };
      input.click();
    },
    /* 图形池：点图打开构图（旋转 / 镜像 / 裁剪），保存后替换池里这一张，已配到题上的同步换 */
    'dpi:edit': function (d) {
      const i = +d.i, pi = +d.pi;
      const s = S.session;
      const src = s && s.imgPool ? s.imgPool[pi] : '';
      if (!src) return;
      openImgEditor(src, async function (next) {
        s.imgPool[pi] = next;
        S.drafts.forEach(function (dd) {
          dd.images = (dd.images || []).map(function (x) { return x === src ? next : x; });
        });
        UI.toast('已应用构图');
        openPoolSheet(i);
        await render();
      });
    },
    /* 已入库题目：单张配图构图，保存后替换并可用顶栏 ↶ 撤销 */
    'q:imgEdit': async function (d) {
      await editQImage(d.id, +d.k);
    },
    'draft:imgToggle': async function (d) {
      const i = +d.i, pi = +d.pi;
      const s = S.session;
      const src = s && s.imgPool ? s.imgPool[pi] : null;
      if (!src || !S.drafts[i]) return;
      const draft = S.drafts[i];
      const k = (draft.images || []).indexOf(src);
      if (k >= 0) {
        draft.images.splice(k, 1);             // 取消配图：回到按题目顺序的位置
        if (s.imgManual) delete s.imgManual[src];
      } else {
        poolAssignSrcs(i, [src]);              // 独占配图 → 池里沉到最下方
        poolMarkManual([src]);
      }
      openPoolSheet(i);
      await render();
    },
    'draft:imgDel': async function (d) {
      const pi = +d.pi;
      const s = S.session;
      const src = s && s.imgPool ? s.imgPool[pi] : null;
      if (!src) return;
      const ok = await UI.confirm('删除这个识别出的图形？它会从所有题和图形列表中移除。');
      if (!ok) return;
      s.imgPool.splice(pi, 1);
      S.drafts.forEach(function (dd) {
        const x = (dd.images || []).indexOf(src);
        if (x >= 0) dd.images.splice(x, 1);
      });
      if (!s.imgPool.length) { S.poolMulti = false; UI.close(); }
      else openPoolSheet(+d.i);
      await render();
    },
    'draft:rimg': async function (d) {
      const draft = S.drafts[+d.i];
      if (!draft) return;
      histPush();   // v1.61.0
      (draft.images || []).splice(+d.k, 1);
      await render();
    },
    /* v1.43.0：确认页草稿配图长按拖动排序 */
    'draft:imgReorder': function (d) {
      const draft = S.drafts[+d.i];
      if (!draft || !draft.images) return;
      const order = (d.order || '').split(',').map(Number);
      const imgs = order.map(function (k) { return draft.images[k]; }).filter(Boolean);
      if (imgs.length !== draft.images.length) return;
      histPush();   // v1.61.0
      draft.images = imgs;
      storeDraft();
      render();
    },

    /* ---- 每日计算（首页） ---- */
    'dcalc:g': function (d) {
      S.dcalcPick = d.v;
      S.dcalcKinds = dcScopeDefaultKinds(d.v, S.dcalcTerm);   // 换年级 → 题型跟着本学期范围重来
      S.dcGrpOpen = {};
      dcSetupRedraw();
    },
    'dcalc:term': function (d) {
      S.dcalcTerm = d.v;
      S.dcalcKinds = dcScopeDefaultKinds(S.dcalcPick || S.defaults.grade, d.v);
      S.dcGrpOpen = {};
      dcSetupRedraw();
    },
    /* 题型选择框默认折叠；点开才出分组列表 */
    'dcalc:kindOpen': function () {
      S.dcKindOpen = !S.dcKindOpen;
      dcSetupRedraw();
    },
    /* 「已学过 · 非本学期重点」这类组默认折叠，点组名展开 */
    'dcalc:grp': function (d) {
      S.dcGrpOpen = S.dcGrpOpen || {};
      S.dcGrpOpen[d.g] = !S.dcGrpOpen[d.g];
      const box = document.querySelector('.dc-kindscroll');
      if (box) { const top = box.scrollTop; box.innerHTML = dcKindListHtml(); box.scrollTop = top; }
    },
    /* 保存本周题型（连同题数、倒计时、学期日期一起存） */
    'dcalc:saveKinds': function () {
      const cfg = readDcalcCfg() || {};
      if (!S.dcalcKinds || !S.dcalcKinds.length) { UI.toast('至少选一种计算题型'); return; }
      const startEl = document.getElementById('dcStart');
      const perEl = document.getElementById('dcPerDay');
      const hEl = document.getElementById('dcTimerH');
      const mEl = document.getElementById('dcTimerM');
      const sEl = document.getElementById('dcTimerS');
      const start = (startEl && startEl.value) || cfg.startDate || defaultStartOf(semKeyOf(new Date()));
      const perDay = Math.max(1, Math.min(30, parseInt(perEl && perEl.value, 10) || cfg.perDay || 5));
      /* v1.38.0：倒计时支持 时/分/秒 */
      const tH = Math.max(0, Math.min(9, parseInt(hEl && hEl.value, 10) || 0));
      const tM = Math.max(0, Math.min(59, parseInt(mEl && mEl.value, 10) || 0));
      const tS = Math.max(0, Math.min(59, parseInt(sEl && sEl.value, 10) || 0));
      const timerTotal = tH * 3600 + tM * 60 + tS;
      if (timerTotal < 1) { UI.toast('倒计时时长至少 1 秒'); return; }
      const timerMin = Math.max(1, Math.round(timerTotal / 60));
      const wk = dcWeekKeyOf(start);
      const weekKinds = Object.assign({}, cfg.weekKinds || {});
      weekKinds[wk] = S.dcalcKinds.slice();
      saveDcalcCfg(Object.assign({}, cfg, {
        grade: S.dcalcPick || cfg.grade, term: S.dcalcTerm,
        startDate: start, perDay: perDay, timerMin: timerMin,
        timerH: tH, timerM: tM, timerS: tS,
        kinds: S.dcalcKinds.slice(), diff: S.dcalcDiff || cfg.diff || 2,
        useBank: dcalcUseBankNow(), notes: (S.dcalcNotes || []).slice(),
        weekKey: wk, weekKinds: weekKinds, kindsSavedAt: Date.now()
      }));
      S.dcKindOpen = false;
      UI.toast('已保存第 ' + dcWeekNoOf(start) + ' 周题型：' + dcKindsSummary(S.dcalcKinds), 2600);
      dcSetupRedraw();
    },
    'dcalc:k': function (d) {
      const k = d.k;
      const i = S.dcalcKinds.indexOf(k);
      if (i >= 0) S.dcalcKinds.splice(i, 1); else S.dcalcKinds.push(k);
      document.querySelectorAll('[data-act="dcalc:k"]').forEach(function (b) {
        const on = S.dcalcKinds.indexOf(b.dataset.k) >= 0;
        b.classList.toggle('active', on);
        const t = b.querySelector('.tick');
        if (t) t.textContent = on ? '✓' : '';
      });
      dcKindCountRefresh();
      dcKindGroupRefresh();
    },
    'dcalc:kGroup': function (d) {
      const sc = dcScopeOf(S.dcalcPick || S.defaults.grade, dcTermNow());
      const grp = sc.groups.find(function (g) { return g.t === d.g; });
      if (!grp) return;
      const all = grp.ks.every(function (k) { return S.dcalcKinds.indexOf(k) >= 0; });
      grp.ks.forEach(function (k) {
        const i = S.dcalcKinds.indexOf(k);
        if (all) { if (i >= 0) S.dcalcKinds.splice(i, 1); }
        else if (i < 0) S.dcalcKinds.push(k);
      });
      const box = document.querySelector('.dc-kindscroll');
      if (box) { const top = box.scrollTop; box.innerHTML = dcKindListHtml(); box.scrollTop = top; }
      dcKindCountRefresh();
    },
    'dcalc:expand': function () { S.dcExpand = true; dcSetupRedraw(); },
    'dcalc:fold': function () { S.dcExpand = false; dcSetupRedraw(); },
    'dcalc:allK': function () {
      S.dcalcKinds = dcScopeOf(S.dcalcPick || S.defaults.grade, dcTermNow()).all.slice();
      const box = document.querySelector('.dc-kindscroll');
      if (box) box.innerHTML = dcKindListHtml();
      dcKindCountRefresh();
      dcKindGroupRefresh();
    },
    'dcalc:noneK': function () {
      S.dcalcKinds = [];
      const box = document.querySelector('.dc-kindscroll');
      if (box) box.innerHTML = dcKindListHtml();
      dcKindCountRefresh();
      dcKindGroupRefresh();
    },
    'dcalc:diff': function (d) {
      S.dcalcDiff = +d.v || 2;
      document.querySelectorAll('[data-act="dcalc:diff"]').forEach(function (b) {
        b.classList.toggle('active', +b.dataset.v === S.dcalcDiff);
      });
      const hint = document.getElementById('dcDiffHint');
      if (hint) {
        const perEl = document.getElementById('dcPerDay');
        const per = perEl ? (parseInt(perEl.value, 10) || 5) : ((readDcalcCfg() || {}).perDay || 5);
        hint.textContent = dcDiffDesc(S.dcalcDiff, per) + '，题目数字和平时一样大。';
      }
    },
    'dcalc:useBank': function () {
      S.dcalcUseBank = !dcalcUseBankNow();
      navigate('home');
    },
    'dcalc:impCalc': function () {
      const el = document.getElementById('dcCalcFile');
      if (el) el.click(); else UI.toast('请在每日计算设置卡里使用导入按钮');
    },
    /* 拍照识别计算题 → 确认层（可移除）→ 加入我的计算题库 */
    'dcalc:ocrCalc': function () {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.multiple = true;
      input.onchange = async function () {
        const files = Array.from(input.files || []);
        if (!files.length) return;
        let allText = '';
        let fail = 0;
        for (let i = 0; i < files.length; i++) {
          UI.toast('正在识别第 ' + (i + 1) + '/' + files.length + ' 张…', 60000);
          try {
            const r = await ImageTool.compress(files[i]);
            const t = await OCR.recognize(r.blob, null);
            allText += (t || '') + '\n';
          } catch (e) { fail++; }
        }
        const parsed = dcParseCalcText(allText);
        if (!parsed.items.length) {
          UI.toast('没识别出计算式题——需要一步加减乘除或分数式（如 3.6+2.7、1/2+1/4），字迹尽量清晰', 3600);
          return;
        }
        S._dcOcr = { items: parsed.items };
        dcOcrSheet();
        UI.toast('识别完成' + (fail ? '（' + fail + ' 张失败）' : '') + '，请核对后加入', 2600);
      };
      input.click();
    },
    'dcoc:rm': function (d) {
      if (!S._dcOcr) return;
      S._dcOcr.items.splice(+d.i, 1);
      if (!S._dcOcr.items.length) { S._dcOcr = null; UI.close(); UI.toast('已全部移除'); return; }
      dcOcrSheet();
    },
    'dcoc:save': function () {
      if (!S._dcOcr) return;
      const bank = readCalcBank();
      const key = s => String(s || '').replace(/\s/g, '');
      const exists = {}; bank.forEach(it => { exists[key(it.q)] = 1; });
      let added = 0, dup = 0;
      S._dcOcr.items.forEach(function (it) {
        if (exists[key(it.q)]) { dup++; return; }
        bank.push({ q: it.q, a: it.a, at: Date.now() });
        exists[key(it.q)] = 1;
        added++;
      });
      saveCalcBank(bank);
      S._dcOcr = null;
      UI.close();
      UI.toast('已加入 ' + added + ' 道计算题' + (dup ? '，跳过重复 ' + dup + ' 道' : '') + (bank.length >= 300 ? '（题库已达 300 道上限）' : ''), 3000);
      render();
    },
    'dcalc:clearBank': async function () {
      const n = readCalcBank().length;
      if (!n) return;
      const ok = await UI.confirm('清空计算题库', '确定删除已导入的 ' + n + ' 道计算题？此操作不可恢复。');
      if (!ok) return;
      saveCalcBank([]);
      UI.toast('已清空计算题库');
      navigate('home');
    },
    'dcalc:addNote': function () {
      const tEl = document.getElementById('dcNoteText');
      const nEl = document.getElementById('dcNoteN');
      const t = (tEl && tEl.value || '').trim();
      if (!t) { UI.toast('先填写题型备注，再点添加'); return; }
      const n = Math.max(1, Math.min(5, parseInt(nEl && nEl.value, 10) || 1));
      if (!S.dcalcNotes) S.dcalcNotes = [];
      if (S.dcalcNotes.some(function (nt) { return nt.t === t; })) { UI.toast('该备注已存在'); return; }
      S.dcalcNotes.push({ t: t, n: n });
      if (tEl) tEl.value = '';
      const list = document.getElementById('dcNoteList');
      if (list) list.innerHTML = S.dcalcNotes.map(function (nt, i) {
        return '<div class="row between" style="align-items:center;padding:6px 2px;border-bottom:1px dashed var(--line)">' +
          '<span style="font-size:13.5px">📌 ' + esc(nt.t) + ' · <b>每天 ' + nt.n + ' 道</b></span>' +
          '<button class="small" data-act="dcalc:delNote" data-i="' + i + '" style="color:var(--danger)">删除</button></div>';
      }).join('');
    },
    'dcalc:delNote': function (d) {
      if (S.dcalcNotes) S.dcalcNotes.splice(+d.i, 1);
      const list = document.getElementById('dcNoteList');
      if (list) list.innerHTML = S.dcalcNotes.map(function (nt, i) {
        return '<div class="row between" style="align-items:center;padding:6px 2px;border-bottom:1px dashed var(--line)">' +
          '<span style="font-size:13.5px">📌 ' + esc(nt.t) + ' · <b>每天 ' + nt.n + ' 道</b></span>' +
          '<button class="small" data-act="dcalc:delNote" data-i="' + i + '" style="color:var(--danger)">删除</button></div>';
      }).join('');
    },
    'dcalc:preview': async function (d) {
      /* v1.47.0：有没审完的预览 → 先问要不要接着审（「↻ 换一批」是明确要重生成，不问） */
      if (!(d && d.fresh)) {
        const savedPlan = readDcalcPlanDraft();
        if (savedPlan && savedPlan.plan && (savedPlan.plan.days || []).length) {
          const go = await UI.confirm(
            '有一份没审完的一周预览（保存于 ' + draftTimeStr(savedPlan.savedAt) +
            '，已审 ' + dcalcReviewedN(savedPlan.plan) + '/' + savedPlan.plan.days.length + ' 天）。\n\n' +
            '继续上次的审阅吗？\n（点「取消」＝丢弃上次进度，重新生成一批）'
          );
          if (go) {
            S.dcalcDraft = savedPlan.draft || S.dcalcDraft;
            S.dcalcPlan = savedPlan.plan;
            S.dcalcPlan._openDays = S.dcalcPlan._openDays || [];
            UI.sheet({ title: '一周预览 · 下周一～周五', body: dcalcPlanBody(S.dcalcPlan, 'preview', '', S.dcalcPlan._openDays) });
            UI.toast('已回到上次的审阅进度，接着审就行', 3000);
            return;
          }
          clearDcalcPlanDraft();
        }
      }
      // 读当前设置表单（折叠时表单不在 DOM 里 → 回落到已存配置）→ 采集常错计算 → 排一周
      const cfg0 = readDcalcCfg() || {};
      const startEl = document.getElementById('dcStart');
      const perEl = document.getElementById('dcPerDay');
      const hEl = document.getElementById('dcTimerH');
      const mEl = document.getElementById('dcTimerM');
      const sEl = document.getElementById('dcTimerS');
      const perDay = Math.max(1, Math.min(30, parseInt(perEl && perEl.value, 10) || cfg0.perDay || 5));
      /* v1.38.0：倒计时支持 时/分/秒（表单不在 DOM（折叠）→ 用已存配置） */
      const tH0 = Math.max(0, Math.min(9, parseInt(hEl && hEl.value, 10) || 0));
      const tM0 = Math.max(0, Math.min(59, parseInt(mEl && mEl.value, 10) || 0));
      const tS0 = Math.max(0, Math.min(59, parseInt(sEl && sEl.value, 10) || 0));
      let timerSec = tH0 * 3600 + tM0 * 60 + tS0;
      if (!timerSec) {
        if (cfg0.timerH !== undefined || cfg0.timerM !== undefined || cfg0.timerS !== undefined) {
          timerSec = (cfg0.timerH || 0) * 3600 + (cfg0.timerM || 0) * 60 + (cfg0.timerS || 0);
        } else {
          timerSec = Math.max(1, Math.min(60, cfg0.timerMin || 5)) * 60;
        }
      }
      if (timerSec < 1) timerSec = 300;
      const timerMin = Math.max(1, Math.round(timerSec / 60));
      const kinds = (S.dcalcKinds && S.dcalcKinds.length) ? S.dcalcKinds.slice()
        : (cfg0.kinds && cfg0.kinds.length ? cfg0.kinds.slice() : dcScopeDefaultKinds(S.dcalcPick || cfg0.grade || S.defaults.grade, S.dcalcTerm || cfg0.term));
      if (!S.dcalcWeak) S.dcalcWeak = await dcCollectWeak();
      S.dcalcDraft = {
        grade: S.dcalcPick || cfg0.grade || S.defaults.grade,
        term: S.dcalcTerm || cfg0.term || (S.defaults && S.defaults.term) || '上册',
        startDate: startEl && startEl.value ? startEl.value : (cfg0.startDate || ''),
        perDay: perDay, timerMin: timerMin,
        timerH: Math.floor(timerSec / 3600), timerM: Math.floor((timerSec % 3600) / 60), timerS: timerSec % 60,
        kinds: kinds,
        diff: S.dcalcDiff || cfg0.diff || 2,
        useBank: dcalcUseBankNow(),
        weak: S.dcalcWeak,
        notes: (S.dcalcNotes || cfg0.notes || []).slice(),
        planSeed: Date.now()
      };
      S.dcalcPlan = dcBuildPlan(S.dcalcDraft);
      const notes = '难度：<b>' + esc(dcDiffDesc(S.dcalcDraft.diff, perDay)) + '</b>（数字量级不变，只换易错样式）。' +
        (S.dcalcWeak.length ? '其中每天第 3 题参考题库<b>常错计算</b>改编。' : '') +
        (dcalcUseBankNow() && readCalcBank().length ? '开启了「我的计算题库」，隔题插入导入的式题。' : '') +
        ((S.dcalcNotes || []).length ? '备注题型<b>' + S.dcalcNotes.map(function (nt) { return esc(nt.t) + '（每天 ' + nt.n + ' 道）'; }).join('、') + '</b>已排在每天最前面。' : '') +
        ((S.dcalcPlan.noteSkipped || []).length ? '<span style="color:var(--danger)">⚠ 备注「' + S.dcalcPlan.noteSkipped.map(esc).join('、') + '」在所选题型里出不出来，已跳过——要么把对应题型勾上，要么改备注。</span>' : '');
      UI.sheet({ title: '一周预览 · 下周一～周五', body: dcalcPlanBody(S.dcalcPlan, 'preview', notes) });
      saveDcalcPlanDraft();   // v1.47.0：新生成的预览也存进度，中途关掉下次能接着审
    },
    'dcalc:confirmPlan': async function () {
      const draft = S.dcalcDraft, plan = S.dcalcPlan;
      if (!draft || !plan) return;
      const old = readDcalcCfg() || {};
      /* v1.49.0：本周还没结束就确认了下一周 → 快照旧计划（prevPlan），本周剩余几天照旧出今天的题 */
      let prevPlan;
      if (old.planStart) {
        const oS = new Date(old.planStart + 'T00:00:00');
        const oE = new Date(oS); oE.setDate(oE.getDate() + 4);
        const t0 = new Date(); t0.setHours(0, 0, 0, 0);
        if (t0 >= oS && t0 <= oE) prevPlan = old;
      }
      const wk = dcWeekKeyOf(draft.startDate);
      const weekKinds = Object.assign({}, old.weekKinds || {});
      weekKinds[wk] = (draft.kinds || []).slice();
      saveDcalcCfg(Object.assign({}, old, {
        grade: draft.grade, term: draft.term || old.term || '上册',
        startDate: draft.startDate, semKey: semKeyOf(new Date()),
        kinds: draft.kinds, perDay: draft.perDay, timerMin: draft.timerMin,
        timerH: draft.timerH, timerM: draft.timerM, timerS: draft.timerS,
        diff: draft.diff || 2, useBank: draft.useBank !== false, weak: draft.weak || [],
        notes: draft.notes || [],
        confirmed: true, planStart: plan.monday, planSeed: draft.planSeed,
        planEdits: plan.edits || {},
        prevPlan: prevPlan,   // v1.49.0：本周没过完时留给 dcalcBuild 接着用（过完则为 undefined，自然清掉）
        weekKey: wk, weekKinds: weekKinds
      }));
      clearDcalcPlanDraft();   // v1.47.0：已确认的预览不再是「未审完」，清掉进度草稿
      S.dcalcDraft = null; S.dcalcPlan = null;
      S.dcalcKinds = null; S.dcalcWeak = null; S.dcalcDiff = null; S.dcalcUseBank = null; S.dcalcNotes = null;
      S.dcalc.showAns = false;
      if (S.dcalc.tick) { clearInterval(S.dcalc.tick); S.dcalc.tick = null; }
      UI.close();
      const pmD = new Date(plan.monday + 'T00:00:00');
      UI.toast('已确认！' + plan.mondayMd + '（周' + '日一二三四五六'[pmD.getDay()] + '）开始按顺序发布');
      await navigate('home');
    },
    /* 导出 / 打印一周每日计算：预览中的计划优先，否则按已确认配置重排本周 */
    'dcalc:export': async function () {
      let days = null, mondayMd = '';
      if (S.dcalcPlan && S.dcalcPlan.days && S.dcalcPlan.days.length) {
        days = S.dcalcPlan.days; mondayMd = S.dcalcPlan.mondayMd;
      } else {
        const cfg = readDcalcCfg();
        if (!cfg || !cfg.planStart) { UI.toast('还没有可导出的每日计算计划'); return; }
        const base = new Date(cfg.planStart + 'T00:00:00');
        days = [];
        for (let i = 0; i < 5; i++) {
          const d = new Date(base);
          d.setDate(d.getDate() + i);
          const set = dcDaySet(cfg, i, d);
          days.push({ dateKey: dcDateKey(d), wd: '周' + '一二三四五'[i], md: (d.getMonth() + 1) + '月' + d.getDate() + '日', qs: set.qs, week: set.week, unit: set.unit });
        }
        mondayMd = (base.getMonth() + 1) + '月' + base.getDate() + '日';
      }
      S._dcPrint = { title: '每日计算 · ' + mondayMd + '起', days: days, ans: false };
      await navigate('dcPrint');
    },
    'dcPrint:ans': function () {
      if (!S._dcPrint) return;
      S._dcPrint.ans = !S._dcPrint.ans;
      render();
    },
    'dcalc:planView': function () {
      const cfg = readDcalcCfg();
      if (!cfg || !cfg.planStart) return;
      const base = new Date(cfg.planStart + 'T00:00:00');
      const days = [];
      for (let i = 0; i < 5; i++) {
        const d = new Date(base);
        d.setDate(d.getDate() + i);
        const set = dcDaySet(cfg, i, d);
        days.push({
          dateKey: dcDateKey(d), wd: '周' + '一二三四五'[i],
          md: (d.getMonth() + 1) + '月' + d.getDate() + '日',
          qs: set.qs, week: set.week, unit: set.unit
        });
      }
      UI.sheet({ title: '本周计划 · ' + cfg.grade, body: dcalcPlanBody({ mondayMd: (base.getMonth() + 1) + '月' + base.getDate() + '日', days: days }, 'view') });
    },
    'dcalc:editQ': function (d) {
      const plan = S.dcalcPlan;
      if (!plan) return;
      plan._openDays = dcOpenDays();   // 记下当前展开的天，编辑保存后还停在那里
      dcEditSheet(plan, +d.d, +d.i);
    },
    /* v1.48.0：编辑弹窗的「取消」/「关闭」= 只放弃这一题的修改，回到预览（不是取消整个预览） */
    'dcalc:editCancel': function () {
      const plan = S.dcalcPlan;
      if (!plan) { UI.close(); return; }
      UI.sheet({ title: '一周预览 · 下周一～周五', body: dcalcPlanBody(plan, 'preview', '', plan._openDays || []) });
    },
    /* v1.48.0：撤销粘贴 —— 恢复到最近一次粘贴前的内容（式子/答案框，可连续撤销多次） */
    'dcalc:editUndoPaste': function () {
      const st = S._dcPasteUndo || [];
      if (!st.length) { UI.toast('没有可撤销的粘贴（只有粘贴过的内容才能撤回）'); return; }
      const last = st.pop();
      const el = document.getElementById(last.id);
      if (!el) { UI.toast('找不到原输入框，无法撤销'); return; }
      el.value = last.v;
      el.focus();
      UI.toast('已撤销最近一次粘贴', 1800);
    },
    /* v1.47.0：审阅进度 —— 每天标记「审完了」＋手动保存进度（编辑时也会自动存） */
    'dcalc:dayDone': function (d) {
      const plan = S.dcalcPlan;
      if (!plan) return;
      const di = +d.d;
      plan.reviewed = plan.reviewed || {};
      plan.reviewed[di] = !plan.reviewed[di];
      plan._openDays = dcOpenDays();
      /* v1.48.0：标记「已审」→ 当天折叠、下一天自动展开（最后一天审完则只折叠）；
         取消「已审」→ 展开状态保持不动 */
      if (plan.reviewed[di]) {
        plan._openDays = plan._openDays.filter(function (x) { return x !== di; });
        if (plan.days[di + 1] && plan._openDays.indexOf(di + 1) < 0) plan._openDays.push(di + 1);
      }
      saveDcalcPlanDraft();
      UI.sheet({ title: '一周预览 · 下周一～周五', body: dcalcPlanBody(plan, 'preview', '', plan._openDays) });
      UI.toast(plan.reviewed[di] ? ('已记为「已审」并保存进度（' + dcalcReviewedN(plan) + '/' + plan.days.length + ' 天）') : '已取消这天的「已审」标记', 2600);
    },
    'dcalc:savePlan': function () {
      const plan = S.dcalcPlan;
      if (!plan) return;
      plan._openDays = dcOpenDays();
      saveDcalcPlanDraft();
      UI.toast('已保存审阅进度（已审 ' + dcalcReviewedN(plan) + '/' + plan.days.length + ' 天），下次点「生成一周预览」会问你是否接着审', 3600);
    },
    /* v1.49.0：调整开始发布日期 —— 预览里改（重排五天）/ 已确认未开始时改（直接改配置） */
    'dcalc:setStart': function (d) {
      const src = d.src || 'preview';
      let cur = '';
      if (src === 'cfg') {
        const cfg = readDcalcCfg() || {};
        cur = cfg.planStart || '';
        if (!cur) { UI.toast('还没有已确认的发布计划'); return; }
      } else {
        if (!S.dcalcPlan) { UI.toast('预览已关闭，请重新生成预览'); return; }
        cur = S.dcalcPlan.monday || '';
      }
      UI.sheet({
        title: '调整开始发布日期',
        body: '<p class="muted" style="font-size:12.5px;margin-bottom:8px">从这一天起按顺序每天发布一天的题（第 1 天＝这一天，共排 5 天）。改的是「开始按顺序发布的日期」，题量/题型/难度不变。</p>' +
          '<div class="field"><label>开始日期</label><input class="input" type="date" id="dcNewStart" value="' + esc(cur) + '"></div>' +
          '<button class="btn primary block mt8" data-act="dcalc:setStartGo" data-src="' + src + '">确定</button>'
      });
    },
    'dcalc:setStartGo': async function (d) {
      const v = (document.getElementById('dcNewStart') && document.getElementById('dcNewStart').value || '').trim();
      if (!v) { UI.toast('请先选一个日期'); return; }
      const d0 = new Date(v + 'T00:00:00');
      if (isNaN(d0.getTime())) { UI.toast('日期无效，请重选'); return; }
      const md = (d0.getMonth() + 1) + '月' + d0.getDate() + '日';
      if ((d.src || 'preview') === 'cfg') {
        const cfg = readDcalcCfg();
        if (!cfg || !cfg.planStart) { UI.toast('还没有已确认的发布计划'); return; }
        cfg.planStart = v;
        saveDcalcCfg(cfg);   // 云同步，教室浏览器跟着变
        UI.close();
        UI.toast('已调整：' + md + '（周' + '日一二三四五六'[d0.getDay()] + '）开始按顺序发布', 3200);
        await navigate('home');
        return;
      }
      const plan = S.dcalcPlan;
      if (!plan) { UI.toast('预览已关闭，请重新生成预览'); return; }
      const f = S.dcalcDraft || readDcalcCfg() || {};
      const days = [];
      for (let i = 0; i < 5; i++) {
        const dd = new Date(d0); dd.setDate(dd.getDate() + i);
        const set = dcDaySet(f, i, dd);
        days.push({ dateKey: dcDateKey(dd), wd: '周' + '日一二三四五六'[dd.getDay()],
          md: (dd.getMonth() + 1) + '月' + dd.getDate() + '日', qs: set.qs, week: set.week, unit: set.unit });
      }
      plan.monday = v;
      plan.mondayMd = md;
      plan.days = days;
      plan.reviewed = {};      // 日期变了，已审标记重新来
      plan._openDays = [0];
      UI.sheet({ title: '一周预览 · ' + md + ' 起', body: dcalcPlanBody(plan, 'preview', '', plan._openDays) });
      saveDcalcPlanDraft();
      UI.toast('开始日期已改为 ' + md + '，确认后从这天开始发布', 3200);
    },
    /* 式子 + 答案 + 题型 + 难度一起保存；答案与式子算出的不一致时先让老师选以哪个为准 */
    'dcalc:editSave': async function (d) {
      const plan = S.dcalcPlan;
      if (!plan) return;
      const di = +d.d, i = +d.i;
      const q = (document.getElementById('dcEq').value || '').trim();
      const ansIn = (document.getElementById('dcAnsv').value || '').trim();
      const kindIn = document.getElementById('dcKind').value;
      const diffIn = document.getElementById('dcDiff').value;
      if (!q) { UI.toast('式子不能为空'); return; }
      const computed = dcCalcAnswer(q);
      if (computed === '') {
        /* v1.46.0：不是一步加减乘除/分数式（如面积文字题）也能存——确认一下就按编辑的保存 */
        const msg = ansIn
          ? '这道式子算不出答案（不是一步加减乘除或分数式）。\n将按你填的答案「' + ansIn + '」保存。\n\n确定按编辑的保存吗？'
          : '这道式子算不出答案（不是一步加减乘除或分数式），且没有填参考答案。\n\n确定按编辑的保存吗？';
        const go = await UI.confirm(msg);
        if (!go) return;
        dcEditApply(plan, di, i, q, ansIn, kindIn, diffIn);
        return;
      }
      /* v1.48.0：不一致判定改数值比较（dcSameNum）——'2.40' vs '2.4' 这类写法不同但数值相同不再误报 */
      if (ansIn && !dcSameNum(ansIn, computed)) {
        // 答案与式子不一致：反推「保留哪个数、系统改另一个数」的精确方案，绝不保存错答案
        dcEditSheet(plan, di, i, {
          warn: '你填的答案是「' + ansIn + '」，原式算出是「' + computed + '」。两边对不上，选一个改法（或改回系统答案）。',
          vals: { q: q, a: ansIn, kindIn: kindIn, diffIn: diffIn, computed: computed },
          fixes: dcSolveFixes(q, ansIn),
          computed: computed
        });
        return;
      }
      dcEditApply(plan, di, i, q, ansIn, kindIn, diffIn);
    },
    /* 选了「保留某个数」：式子换成反推出的新式子（data-q），答案用老师填的。
       保存前再复核一次：新式子必须精确算出所填答案，否则拒绝保存。 */
    'dcalc:editFix': function (d) {
      const plan = S.dcalcPlan;
      if (!plan) return;
      const newQ = String(d.q || '').trim();
      const ansIn = (document.getElementById('dcAnsv').value || '').trim();
      const kindIn = document.getElementById('dcKind').value;
      const diffIn = document.getElementById('dcDiff').value;
      /* v1.48.0：复核改用分数精确运算——dcCalcAnswer 只留 2 位小数，16.032÷8=2.004 会被误判成 2 而拦下 */
      const fr = dcCalcFr(newQ);
      const X = ansIn ? dcFrVal(ansIn) : null;
      if (!newQ || !fr || !X || !dcFrEq(fr, X)) {
        UI.toast('这个改法算不出你填的答案，已拦下，请换一个选项', 2800);
        return;
      }
      dcEditApply(plan, +d.d, +d.i, newQ, ansIn, kindIn, diffIn);
    },
    /* 答案与式子不一致时：用系统重算的答案 */
    'dcalc:editSys': function (d) {
      const plan = S.dcalcPlan;
      if (!plan) return;
      dcEditApply(plan, +d.d, +d.i,
        (document.getElementById('dcEq').value || '').trim(),
        '',
        document.getElementById('dcKind').value,
        document.getElementById('dcDiff').value);
    },
    'dcalc:setup': function () {
      S.dcalcKinds = null; S.dcalcWeak = null; S.dcalcDiff = null; S.dcalcUseBank = null; S.dcalcNotes = null;   // 重新打开设置时按已存配置初始化题型
      S.dcExpand = false;                       // v1.26.0：设置过之后每次打开默认折叠
      S.dcKindOpen = false;                     // v1.27.0：题型选择框也默认折叠，只显示本周选中的题型
      S.dcGrpOpen = {};
      const cfg = readDcalcCfg() || {};
      S.dcalcPick = cfg.grade || S.dcalcPick || S.defaults.grade;
      S.dcalcTerm = cfg.term || (S.defaults && S.defaults.term) || '上册';
      UI.sheet({ title: '每日计算 · 设置', body: dcalcSetupBody() });
    },
    'dcalc:ans': function () {
      S.dcalc.showAns = !S.dcalc.showAns;
      document.querySelectorAll('.dc-ans').forEach(function (el) {
        el.style.display = S.dcalc.showAns ? '' : 'none';
      });
      const btn = document.querySelector('[data-act="dcalc:ans"]');
      if (btn) btn.textContent = S.dcalc.showAns ? '隐藏答案' : '对答案';
    },
    'dcalc:timer': function () {
      const st = S.dcalc;
      /* v1.38.0：主按钮 = 开始 / 暂停 / 继续（计时中点它默认暂停，再点继续） */
      if (st.tick) { dcTimerDoPause(); return; }
      if (st.paused) { dcTimerDoResume(); return; }
      st.total = dcTimerIdleSecs();
      st.end = Date.now() + st.total * 1000;
      st.paused = false; st.overtime = false;
      dcTickLoop();
      dcTimerMainRefresh();
    },
    /* v1.39.0：重置 → 弹「……分……秒」步进选择面板（v1.40.0 改＋/－布局），确认后回到所选时长 */
    'dcalc:reset': function () {
      const st = S.dcalc;
      const idle = Math.min(dcTimerIdleSecs(), 99 * 60 + 59);   // 面板只有分:秒，超过 99:59 按 99:59 起
      st.rsel = {
        m1: Math.floor(idle / 600) % 10, m2: Math.floor(idle / 60) % 10,
        s1: Math.floor((idle % 60) / 10), s2: idle % 10
      };
      UI.sheet({ title: '重置倒计时 · 选时长', body: dcResetSheetBody() });
    },
    /* 重置面板：＋/－ 调某一位（分十位/分个位 0-9，秒十位 0-5，秒个位 0-9，越界循环） */
    'dcalc:rd': function (d) {
      const st = S.dcalc;
      if (!st.rsel) st.rsel = { m1: 0, m2: 0, s1: 0, s2: 0 };
      const lim = { m1: 9, m2: 9, s1: 5, s2: 9 };
      const cur = st.rsel[d.p] || 0;
      let v = cur + (+d.d || 0);
      if (v < 0) v = lim[d.p];
      if (v > lim[d.p]) v = 0;
      st.rsel[d.p] = v;
      UI.sheet({ title: '重置倒计时 · 选时长', body: dcResetSheetBody() });
    },
    /* v1.40.0：恢复 → 清掉自定义时长和计时状态，回到设置里的默认倒计时长 */
    'dcalc:restore': function () {
      const st = S.dcalc;
      if (st.tick) { clearInterval(st.tick); st.tick = null; }
      st.paused = false; st.overtime = false; st.left = 0;
      st.customSecs = null; st.rsel = null;
      dcTimerMainRefresh();
      UI.toast('已恢复默认倒计时长 ' + dcFmtSec(dcTimerSecs()));
    },
    /* 重置面板：确认 → 全 0 拦下；否则清掉计时/暂停/超时，回到所选时长（只影响本次，不动设置默认值） */
    'dcalc:rconfirm': function () {
      const st = S.dcalc;
      const sel = st.rsel || {};
      const secs = ((sel.m1 || 0) * 10 + (sel.m2 || 0)) * 60 + (sel.s1 || 0) * 10 + (sel.s2 || 0);
      if (secs < 1) { UI.toast('至少选 1 秒（没选的位按 0 算）'); return; }
      st.customSecs = secs;
      st.rsel = null;
      if (st.tick) { clearInterval(st.tick); st.tick = null; }
      st.paused = false; st.overtime = false; st.left = 0;
      UI.close();
      dcTimerMainRefresh();
      UI.toast('已重置为 ' + dcTimerDesc(secs) + '，点「倒计时开始」计时');
    },

    /* ---- 学生投屏页 ---- */
    'dcalc:student': function () { location.href = location.pathname + '?dcalc=1'; },
    'dcalc:stuExit': function () { location.href = location.pathname; },
    /* v1.42.0：学生页 ＋/－ 缩放（步进 0.1，范围 0.5~2，比例存 localStorage） */
    'dcalc:zoom': function (d) {
      if (!Number.isFinite(S.dcStuZoom)) S.dcStuZoom = dcStuZoomGet();
      S.dcStuZoom = Math.min(2, Math.max(0.5, Math.round((S.dcStuZoom + (+d.d || 0)) * 10) / 10));
      try { localStorage.setItem('tiku:dcStuZoom', String(S.dcStuZoom)); } catch (e) {}
      dcStuZoomApply();
    },

    /* ---- 选择题答案点选（大写字母，可多选） ---- */
    'draft:ansPick': function (d) {
      const i = +d.i, draft = S.drafts[i];
      if (!draft) return;
      histPush();   // v1.61.0
      draft.answer = choiceToggle(draft.answer, d.v);
      draft.answerPick = true;
      const inp = document.querySelector('[data-draft-ans="' + i + '"]');
      if (inp) inp.value = draft.answer;
      choicePickRefresh('ansPick' + i, draft.answer);
    },
    'de:ansPick': function (d) {
      const el = document.getElementById('deAns');
      if (!el) return;
      el.value = choiceToggle(el.value, d.v);
      choicePickRefresh('deAnsPick', el.value);
    },
    /* ---- 判断题答案点选（√ / × 单选）  v1.62.0 ---- */
    'draft:judgePick': function (d) {
      const i = +d.i, draft = S.drafts[i];
      if (!draft) return;
      histPush();
      draft.answer = d.v;   // √ 或 ×，单选
      const inp = document.querySelector('[data-draft-ans="' + i + '"]');
      if (inp) inp.value = draft.answer;
      judgePickRefresh('judgePick' + i, draft.answer);
      // 判 × 才显示错误原因框
      const wr = document.getElementById('judgeReason' + i);
      if (wr) wr.style.display = d.v === '×' ? '' : 'none';
    },
    'de:judgePick': function (d) {
      const el = document.getElementById('deAns');
      if (!el) return;
      el.value = d.v;
      judgePickRefresh('deJudgePick', el.value);
      const wr = document.getElementById('deJudgeReason');
      if (wr) wr.style.display = d.v === '×' ? '' : 'none';
    },
    'qe:ansPick': function (d) {
      const el = document.getElementById('qeAns');
      if (!el) return;
      el.value = choiceToggle(el.value, d.v);
      choicePickRefresh('qeAnsPick', el.value);
    },

    /* ---- 数学键盘 ---- */
    'kb:open': function () {
      kbOpen(S.kb.target);
      if (!kbTargetOk(S.kb.target)) UI.toast('先点一下要填写的框（题干/答案/思路），再点符号', 2600);
    },
    'kb:close': function () { kbClose(); },
    'kb:key': function (d) { kbInsert(d.t || ''); },
    'kb:space': function () { kbInsert(' '); },
    'kb:back': function () { kbBackspace(); },
    'kb:more': function () {
      S.kb.more = !S.kb.more;
      const el = document.getElementById('mathKb');
      if (el) el.classList.toggle('more', S.kb.more);
      kbKeepVisible();
    },

    /* ---- 草稿：离开确认页的三选 / 首页恢复 ---- */
    'draft:keep': function () { UI.close(); const r = UI._resolve; UI._resolve = null; if (r) r('save'); },
    'draft:drop': function () { UI.close(); const r = UI._resolve; UI._resolve = null; if (r) r('discard'); },
    'draft:stay': function () { UI.close(); const r = UI._resolve; UI._resolve = null; if (r) r(null); },
    'draft:restore': async function () {
      const d = S.cache.homeDraft;
      if (!d || !d.drafts || !d.drafts.length) return;
      S.session = {
        images: [], subject: d.subject || S.defaults.subject, grade: d.grade || S.defaults.grade,
        unit: d.unit || '', batchName: d.batchName || '', batchDate: d.batchDate || '',
        practiceType: d.practiceType || '', pageNo: d.pageNo || '',
        stage: 'confirm', mode: 'photo', imgPool: [], baseDrafts: []
      };
      // 先载入草稿保存的图形池，再合并各题配图（保证后续可重新配图）
      (d.pool || []).forEach(function (src) {
        if (S.session.imgPool.indexOf(src) < 0) S.session.imgPool.push(src);
      });
      // 从草稿图形反推图形池
      d.drafts.forEach(function (x) {
        (x.images || []).forEach(function (src) {
          if (S.session.imgPool.indexOf(src) < 0) S.session.imgPool.push(src);
        });
      });
      S.drafts = d.drafts.map(function (x) {
        const dd = Object.assign({
          key: Util.uid('d'), imgIndex: 0, subs: [], options: [],
          images: [], aiPending: false, pointUser: false
        }, x);
        // 老草稿：整批只有一个 reviewOf → 迁到每道题上（之后可逐题改）
        if (!Array.isArray(dd.reviewUnits)) dd.reviewUnits = (x.reviewOf || d.reviewOf) ? [x.reviewOf || d.reviewOf] : [];
        return dd;
      });
      S.aiFallback = '';
      S.cache.homeDraft = null;
      await navigate('confirm');
      await classifyDrafts();
      UI.toast('已恢复草稿（' + S.drafts.length + ' 题）');
    },
    'draft:discard': async function () {
      const ok = await UI.confirm('丢弃这份草稿？');
      if (!ok) return;
      pushDraftBak(readDraftStore());   // v1.44.0：丢弃前留一份，可在「找回更早的草稿」里撤回
      clearDraftStore();
      S.cache.homeDraft = null;
      UI.toast('草稿已丢弃');
      await render();
    },
    /* v1.44.0：草稿历史备份 —— 导入覆盖/手滑丢弃后能找回 */
    'draft:baks': function () {
      const list = readDraftBaks();
      if (!list.length) { UI.toast('还没有可以找回的旧草稿'); return; }
      const body = '<p class="muted" style="margin-bottom:10px">草稿内容每次变化前都会自动留一份（最多 3 份）。导入新文件把旧草稿顶掉、或误点丢弃后，都能从这里找回。</p>' +
        list.map(function (b, i) {
          const first = (b.data && b.data.drafts && b.data.drafts[0]) || {};
          return '<div class="card" style="padding:10px 12px;margin-bottom:8px">' +
            '<div class="row between" style="gap:8px">' +
              '<div style="min-width:0"><b>' + b.n + ' 题</b>' +
                '<p class="muted" style="font-size:12px;margin-top:2px">' + draftTimeStr(b.at) +
                (b.withImg ? ' · 含配图' : ' · 配图没存下（只有文字）') + '</p></div>' +
              '<button class="btn primary sm" data-act="draft:bakRestore" data-i="' + i + '">找回这份</button>' +
            '</div>' +
            '<p class="muted" style="font-size:12px;margin-top:6px">' + esc(Util.cut(first.text || '', 40)) + '</p>' +
          '</div>';
        }).join('');
      UI.sheet({ title: '找回更早的草稿', body: body });
    },
    'draft:bakRestore': async function (d) {
      const b = readDraftBaks()[+d.i];
      if (!b || !b.data || !(b.data.drafts || []).length) { UI.toast('这份备份已经不在了'); return; }
      const data = JSON.parse(JSON.stringify(b.data));
      const ok = await UI.confirm('找回「' + b.n + ' 题 · ' + draftTimeStr(b.at) + '」这份草稿？\n当前草稿会先自动备份一份，不会丢。');
      if (!ok) return;
      S.session = {
        images: [], subject: data.subject || S.defaults.subject, grade: data.grade || S.defaults.grade,
        unit: data.unit || '', batchName: data.batchName || '', batchDate: data.batchDate || '',
        practiceType: data.practiceType || '', pageNo: data.pageNo || '',
        stage: 'confirm', mode: 'photo', imgPool: [], baseDrafts: []
      };
      (data.pool || []).forEach(function (src) {
        if (S.session.imgPool.indexOf(src) < 0) S.session.imgPool.push(src);
      });
      S.drafts = draftsFromStoreData(data);
      S.drafts.forEach(function (x) {
        (x.images || []).forEach(function (src) {
          if (S.session.imgPool.indexOf(src) < 0) S.session.imgPool.push(src);
        });
      });
      S.aiFallback = '';
      S.cache.homeDraft = null;
      await navigate('confirm');
      await classifyDrafts();
      UI.toast('已找回草稿（' + S.drafts.length + ' 题）', 2600);
    },
    'draft:point': async function (d) {
      const i = +d.i;
      const s = S.session;
      const draft = S.drafts[i];
      const curNames = (draft.points && draft.points.length)
        ? draft.points.map(p => p.name)
        : (draft.point && draft.point !== '未分类' ? [draft.point] : []);
      const picked = await pickPoints(curNames, s.subject, s.grade);
      if (!picked || !picked.length) return;
      draft.points = picked.map(function (p) { return { id: p.id || '', name: p.name, units: p.units || [] }; });
      draft.point = picked[0].name;
      draft.pointId = picked[0].id || '';
      draft.pointUnit = (picked[0].units && picked[0].units[0]) || '';
      draft.needsConfirm = false;
      draft.pointUser = true;   // 老师亲手选过考点 → 以后再怎么改题干都不再标黄
      // v1.23.0：考点落在第 N 单元 → 复习单元直接填成那个单元，不再让老师看到「复习单元待选」
      if (isReviewUnit(s.unit) && !draft.reviewManual) {
        const u0 = draftPointUnit(draft, s);
        if (u0) { draft.reviewUnits = [u0]; draft.reviewAuto = true; }
      }
      await render();
    },
    /* 一键确认：考点是系统配的，老师看一眼觉得没问题，点黄标就确认掉（不改考点） */
    'draft:pointOk': async function (d) {
      const draft = S.drafts[+d.i];
      if (!draft) return;
      if (!draft.point || draft.point === '未分类') { UI.toast('这题还没有考点，先点考点选一个'); return; }
      draft.needsConfirm = false;
      draft.pointUser = true;
      await render();
      UI.toast('已确认考点：' + draft.point, 1800);
    },
    /* ---- 多选考点弹层 ---- */
    'ppm:toggle': function (d) {
      if (!S._ppm) return;
      if (S._ppm.sel[d.key]) delete S._ppm.sel[d.key];
      else {
        // 勾选已有考点时带上它自己归属的单元（确认层能看到、能核对）
        const hit = (S._ppm.points || []).find(function (p) { return d.id && p.id === d.id; });
        S._ppm.sel[d.key] = { id: d.id || '', name: d.name, units: (hit && hit.units || []).slice() };
      }
      // 原地刷新选中样式与底部计数（不重建弹层、不丢滚动）
      sheetRoot.querySelectorAll('[data-act="ppm:toggle"]').forEach(function (el) {
        const on = !!S._ppm.sel[el.dataset.key];
        el.style.background = on ? 'var(--brand-soft)' : '';
        const c = el.querySelector('.bcheck');
        if (c) c.classList.toggle('on', on);
      });
      const btn = sheetRoot.querySelector('[data-act="ppm:done"]');
      if (btn) {
        const keys = Object.keys(S._ppm.sel);
        const first = S._ppm.sel[keys[0]];
        btn.textContent = '✓ 核对并完成（' + (keys.length
          ? '主分类：' + (first ? first.name : '') + (keys.length > 1 ? ' 等 ' + keys.length + ' 个考点' : '')
          : '未选') + '）';
        btn.disabled = !keys.length;
      }
    },
    'ppm:cancel': function () {
      const r = S._ppm && S._ppm.resolve;
      S._ppm = null;
      UI.close();
      if (r) r(null);
    },
    'ppm:done': function () {
      if (!S._ppm) return;
      if (!Object.keys(S._ppm.sel).length) { UI.toast('先勾选至少一个考点'); return; }
      // 保存前先核对考点与单元（可删除错误的项）
      S._ppm.confirmSheet();
    },
    'ppmc:rm': function (d) {
      if (!S._ppm) return;
      const it = S._ppm.sel[d.key];
      delete S._ppm.sel[d.key];
      if (!Object.keys(S._ppm.sel).length) {
        // 全部移除：回到考点选择层继续勾选
        S._ppm.render(true);
        UI.toast(it ? '已移除：' + it.name + '，请重新勾选考点' : '已全部移除');
        return;
      }
      S._ppm.confirmSheet();
      UI.toast(it ? '已移除：' + it.name : '已移除');
    },
    'ppmc:rmu': function (d) {
      if (!S._ppm) return;
      Object.keys(S._ppm.sel).forEach(function (k) {
        const it = S._ppm.sel[k];
        it.units = (it.units || []).filter(function (u) { return u !== d.u; });
      });
      S._ppm.confirmSheet();
      UI.toast('已从考点单元中移除：' + d.u);
    },
    'ppmc:back': function () {
      if (!S._ppm) return;
      S._ppm.render(true);
    },
    /* 核对层：把某个考点挪到第一位（成为主分类） */
    'ppmc:top': function (d) {
      if (!S._ppm || !S._ppm.sel[d.key]) return;
      const keys = Object.keys(S._ppm.sel).filter(function (k) { return k !== d.key; });
      ppmApplyOrder([d.key].concat(keys));
      S._ppm.confirmSheet();
      const it = S._ppm.sel[d.key];
      UI.toast('已设为主分类：' + (it ? it.name : ''), 2000);
    },
    'ppmc:save': async function () {
      if (!S._ppm) return;
      const arr = Object.keys(S._ppm.sel).map(function (k) { return S._ppm.sel[k]; });
      if (!arr.length) { UI.toast('先勾选至少一个考点'); return; }
      const unitPick = S._ppm.unitPick || '';
      const r = S._ppm.resolve;
      S._ppm = null;
      /* v1.34.0：选择框里选了单元（或「无单元」）→ 先把这些考点的归属单元改掉（题目跟着换），再走原来的保存 */
      if (unitPick) {
        try {
          const n = await setPointsUnit(arr, unitPick);
          if (n) UI.toast('已把 ' + n + ' 个考点归到「' + unitPick + '」', 2200);
        } catch (e) { /* 不阻断录题 */ }
      }
      UI.close();
      if (r) r(arr);
    },
    'ppm:polish': async function () {
      const el = document.getElementById('ppmNew');
      const raw = el ? el.value.trim() : '';
      if (!raw) { UI.toast('先输入考点说法，再点「AI 简短」'); return; }
      const btn = document.querySelector('[data-act="ppm:polish"]');
      if (btn) { btn.disabled = true; btn.textContent = '润色中…'; }
      try {
        const out = await AI.polish(raw);
        if (el) el.value = out;
        UI.toast(out ? '已提炼：' + out : '没有提炼出结果', 2200);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'AI 简短'; }
      }
    },
    'ppm:addNew': async function () {
      if (!S._ppm) return;
      const el = document.getElementById('ppmNew');
      const name = el ? el.value.trim() : '';
      if (!name) { UI.toast('请输入考点名'); return; }
      if (S._ppm.sel['n:' + name] || S._ppm.sel[name]) { UI.toast('这个考点已在所选里'); return; }
      // 练习已选章节时默认预选该单元（可再勾选多个，也可保持这一个）；可顺带填课时
      const preset = (S.session && S.session.unit) ? [S.session.unit] : [];
      const r2 = await pickUnitsForPointMulti(name, S._ppm.subject, S._ppm.grade, preset, function () {
        if (S._ppm) S._ppm.render(true);   // v1.51.0：取消选单元 → 回到考点多选弹窗，保留已勾选考点和搜索词
      });
      if (r2 === null) return;   // 取消选单元 → 回到考点弹层
      const units = r2.units || [];
      const lesson = r2.lesson || '';
      // v1.63.0：用户手动新建考点——原样保留名字，只认完全同名复用，不再归一到已有考点
      const u0 = units[0] || '';
      const res = await resolveUnitPoint(name, u0, S._ppm.subject, S._ppm.grade, true);
      const p = res.point;
      // 插入联想快照：本次弹层内输入前几个字立刻能搜到
      if (!S._ppm.points.some(function (x) { return x.id === p.id; })) S._ppm.points.push(p);
      // 新旧考点都保留：新选的追加在后面，进「核对考点」层后再决定删一个还是都留、拖动调主分类
      S._ppm.sel[p.id] = { id: p.id, name: p.name, units: units, lesson: lesson };
      // 确认页还没选章节时，把这道题默认归入新建考点所选的单元
      if (S.session && !S.session.unit && u0) S.session.unit = u0;
      if (el) el.value = '';
      S._ppm.render(true);
      const n = Object.keys(S._ppm.sel).length;
      UI.toast((res.isNew ? '已新建并选用：' : '已选用：') + p.name + (n > 1 ? '（原有 ' + (n - 1) + ' 个考点保留，核对时可删可留）' : ''), 2800);
    },
    'pp:pick': function (d) {
      const v = { name: d.name, id: d.id };
      UI.close();
      const r = UI._resolve; UI._resolve = null; if (r) r(v);
    },
    'pp:cancel': function () { UI.close(); const r = UI._resolve; UI._resolve = null; if (r) r(null); },
    'pu:pick': function (d) {
      UI.close();
      const r = UI._resolve; UI._resolve = null; if (r) r(d.v);
    },
    'pp:polish': async function () {
      const el = document.getElementById('ppNew');
      const raw = el ? el.value.trim() : '';
      if (!raw) { UI.toast('先输入考点说法，再点「AI 简短」'); return; }
      const btn = document.querySelector('[data-act="pp:polish"]');
      if (btn) { btn.disabled = true; btn.textContent = '润色中…'; }
      try {
        const out = await AI.polish(raw);
        if (el) el.value = out;
        UI.toast(out ? '已提炼：' + out : '没有提炼出结果', 2200);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'AI 简短'; }
      }
    },
    'pp:new': function () {
      const el = document.getElementById('ppNew');
      const name = el ? el.value.trim() : '';
      if (!name) { UI.toast('请输入考点名'); return; }
      UI.close();
      const r = UI._resolve; UI._resolve = null; if (r) r({ name: name, id: '' });
    },
    'confirm:save': function () { saveDrafts(); },

    'confirm:unit': function (d, el) {
      if (!S.session) return;
      S.session.unit = (S.session.unit === d.v) ? '' : d.v;
      document.querySelectorAll('[data-act="confirm:unit"]').forEach(function (b) {
        b.classList.toggle('active', b.dataset.v === S.session.unit);
      });
      const picked = document.getElementById('unitPicked');
      if (picked) picked.textContent = S.session.unit || '未选择';
      // 换章节后课时联想跟着变：重建整个确认页（草稿内容已实时写回，不丢）
      render();
    },

    /* 复习章节：每道题各自选复习单元（可多选），见 reviewPickSheet */
    'draft:review': function (d) { reviewPickSheet(+d.i); },
    'confirm:reviewAll': function () { reviewPickSheet(-1); },
    'rv:toggle': function (d) {
      const st = S._rv;
      if (!st) return;
      const u = String(d.v || '').trim();
      if (!u) return;
      if (st.sel[u]) delete st.sel[u]; else st.sel[u] = 1;
      if (st.draw) st.draw();
    },
    'rv:clear': function () {
      const st = S._rv;
      if (!st) return;
      st.sel = {};
      if (st.draw) st.draw();
    },
    'rv:ok': function () {
      const st = S._rv;
      if (!st || st.i < 0) return;
      const units = applyReviewUnits([S.drafts[st.i]], Object.keys(st.sel));
      S._rv = null;
      UI.close();
      UI.toast(units.length ? ('第 ' + (S.drafts[st.i] ? (S.drafts[st.i].no || '') : '') + ' 题复习单元：' + units.join('、')) : '已清空这道题的复习单元', 2600);
      render();
    },
    'rv:okBatch': function () {
      const st = S._rv;
      if (!st) return;
      const todo = S.drafts.filter(function (d) { return !draftReviewUnits(d).length; });
      if (!todo.length) { UI.toast('本批每道题都已经选过了'); return; }
      const units = applyReviewUnits(todo, Object.keys(st.sel));
      S._rv = null;
      UI.close();
      UI.toast('已给 ' + todo.length + ' 道题指定复习单元：' + units.join('、'), 3000);
      render();
    },
    'rv:okAll': function () {
      const st = S._rv;
      if (!st) return;
      const units = applyReviewUnits(S.drafts.slice(), Object.keys(st.sel));
      S._rv = null;
      UI.close();
      UI.toast('已把 ' + S.drafts.length + ' 道题都归到：' + units.join('、'), 3000);
      render();
    },

    /* 复习课时（v1.23.0）：勾多个课时，题同时进这几个课时的题库 */
    'confirm:lessonAll': function () { reviewLessonSheet(-1); },
    'rl:toggle': function (d) {
      const st = S._rl;
      if (!st) return;
      const u = String(d.u || '').trim(), v = String(d.v || '').trim();
      if (!u || !v || !st.sel[u]) return;
      if (st.sel[u][v]) delete st.sel[u][v]; else st.sel[u][v] = 1;
      if (st.draw) st.draw();
    },
    'rl:clear': function () {
      const st = S._rl;
      if (!st) return;
      st.units.forEach(function (u) { st.sel[u] = {}; });
      if (st.draw) st.draw();
    },
    'rl:ok': function () {
      const st = S._rl;
      if (!st) return;
      if (st.batch) {
        const n = applyReviewLessons(S.drafts.slice(), st.sel);
        S._rl = null; UI.close();
        UI.toast('已给 ' + n + ' 道题设好课时', 2600);
        render();
        return;
      }
      const i = st.i;
      const n = applyReviewLessons([S.drafts[i]], st.sel);
      S._rl = null; UI.close();
      UI.toast(n ? '第 ' + ((S.drafts[i] && S.drafts[i].no) || (i + 1)) + ' 题课时已更新' : '没有变化');
      render();
    },
    'rl:okTodo': function () {
      const st = S._rl;
      if (!st) return;
      const todo = S.drafts.filter(function (d) { return !draftHasLesson(d); });
      if (!todo.length) { UI.toast('本批每道题都已经设过课时了'); return; }
      const n = applyReviewLessons(todo, st.sel);
      S._rl = null; UI.close();
      UI.toast('已补 ' + n + ' 道题的课时', 2600);
      render();
    },

    /* 课时（选填）：点联想课时快速填入 */
    'confirm:lesson': function (d) {
      if (!S.session) return;
      S.session.lesson = (S.session.lesson === d.v) ? '' : d.v;
      render();
    },
    'confirm:ptype': function (d) {
      if (!S.session) return;
      S.session.practiceType = (S.session.practiceType === d.v) ? '' : d.v;
      render();
    },

    /* 复制红笔识别出的答案文本 */
    'confirm:copyRed': async function () {
      const s = S.session;
      if (!s) return;
      const lines = [];
      (s.images || []).forEach(function (im) {
        if (im.redAns && im.redAns.found && im.redAns.text) lines.push(im.redAns.text);
      });
      const ok = await copyText(lines.join('\n'));
      UI.toast(ok ? '已复制，可粘贴到各题答案框' : '复制失败，请手动选择文字复制');
    },

    /* 文档答案表里没对上题号的那些答案：复制出来手填 */
    'confirm:copyDocLeft': async function () {
      const left = S.docAnsLeft || [];
      if (!left.length) return;
      const ok = await copyText(left.map(function (x) { return x.no + '. ' + x.ans; }).join('\n'));
      UI.toast(ok ? '已复制，可粘贴到各题答案框' : '复制失败，请手动选择文字复制');
    },

    /* 查重提示：一键移除题库里已有的题 / 都保留 */
    'confirm:dropDup': function () {
      const before = S.drafts.length;
      S.drafts = S.drafts.filter(function (d) { return !d.dup; });
      S.dupNote = null;
      S._scrollAnchor = null;
      UI.toast('已移除 ' + (before - S.drafts.length) + ' 道重复题', 2400);
      render();
    },
    'confirm:keepDup': function () {
      S.drafts.forEach(function (d) { d.dup = false; });
      S.dupNote = null;
      render();
    },

    'confirm:addUnit': async function () {
      const s = S.session;
      if (!s) return;
      const name = await UI.prompt({ title: '新增章节', rows: 1, placeholder: '章节名称，如：期末专项复习' });
      const clean = (name || '').trim();
      if (!clean) return;
      Catalog.addUnit(s.subject, s.grade, S.defaults.term, S.defaults.version, clean);
      s.unit = clean;
      UI.toast('已添加并选中：' + clean);
      await render();
    },

    'confirm:unitMgr': function () {
      const s = S.session;
      if (!s) return;
      const cat = Catalog.get(s.subject, s.grade, S.defaults.term, S.defaults.version);
      const body = cat.map(function (u) {
        return '<div class="row between" style="padding:9px 2px;border-bottom:0.5px solid var(--color-border-tertiary)">' +
          '<span style="font-size:14px">' + esc(u) + '</span>' +
          '<button class="small" style="color:#b3261e" data-act="confirm:delUnit" data-v="' + esc(u) + '">删除</button></div>';
      }).join('') +
        '<p class="muted mt8">删除只影响章节列表，已入库的题目不受影响。误删可在「我的 → 设置 → 教材目录」恢复默认。</p>';
      UI.sheet({ title: '管理章节（' + cat.length + ' 个）', body: body });
    },

    'confirm:delUnit': function (d) {
      const s = S.session;
      if (!s) return;
      Catalog.removeUnit(s.subject, s.grade, S.defaults.term, S.defaults.version, d.v);
      if (s.unit === d.v) s.unit = '';
      UI.toast('已删除：' + d.v);
      UI.close();
      render();
    },

    /* ---- 举一反三 ---- */
    'gen:del': function (d) {
      if (!S._gen) return;
      S._gen.items.splice(+d.i, 1);
      if (!S._gen.items.length) { UI.close(); return; }
      renderGenSheet();
    },
    'gen:saveall': async function () {
      const g = S._gen;
      if (!g) return;
      const root = document.getElementById('sheet-root');
      const items = g.items.map(function (it, i) {
        const get = function (k) {
          const el = root.querySelector('[data-gen="' + k + '"][data-i="' + i + '"]');
          return el ? el.value.trim() : '';
        };
        return {
          text: get('text'), answer: get('answer'), solution: get('solution'),
          type: it.type, difficulty: it.difficulty
        };
      }).filter(x => x.text);
      if (!items.length) { UI.toast('没有可保存的题目'); return; }
      const q = g.question;
      for (const it of items) {
        await Store.Questions.create({
          subject: q.subject, grade: q.grade, unit: q.unit || '',
          pointId: q.pointId, pointName: q.pointName,
          points: qPointsOf(q), units: qUnitsOf(q),
          type: it.type, difficulty: it.difficulty,
          text: it.text, answer: it.answer, solution: it.solution,
          batchName: '举一反三', source: 'generated',
          confidence: 0.9, needsConfirm: false
        });
      }
      await Store.Points.recount();
      S._gen = null;
      UI.close();
      UI.toast('已入库 ' + items.length + ' 道同类题');
      await render();
    },

    /* ---- 题库 ---- */
    'bank:subject': function (d) { S.bank.subject = d.v; S.bank.multiUnit = []; S.bank.multiPoint = []; S.bank.unit = ''; S.bank.lesson = ''; S.bank.point = ''; S._bf = null; render(); },
    'bank:grade': function (d) { S.bank.grade = d.v; S.bank.multiUnit = []; S.bank.multiPoint = []; S.bank.unit = ''; S.bank.lesson = ''; S.bank.point = ''; S._bf = null; render(); },
    'bank:unit': function (d) {
      const u = d.unit || d.v || '';
      S.bank.unit = u;
      if (u) {
        S.bank.subject = S.defaults.subject;
        S.bank.grade = S.defaults.grade;
        S.bank.keyword = ''; S.bank.status = '全部'; S.bank.type = '全部'; S.bank.difficulty = '';
        navigate('bank');
      } else {
        render();
      }
    },
    'unit:paper': function (d) {
      const qs = (S.cache.bankQ || []).filter(q => qUnitsOf(q).indexOf(d.unit) >= 0);
      if (!qs.length) { UI.toast('这个章节还没有题目'); return; }
      Paper.setIds(qs.map(q => q.id));
      S.paperTitle = d.unit + ' 单元练习';
      UI.toast('已选 ' + qs.length + ' 道题进组卷篮');
      navigate('paper');
    },
    /* ---- 按单元合并考点 ---- */
    'unit:mergePoints': function (d) { unitMergeSheet(d.unit, true); },

    /* 单元卡里的课时切换：点课时只列该课时的考点；再点一次或点「全部考点」恢复 */
    /* 课时标签：可多选（再点一次取消，点「全部课时」清空）；已选的会自动排到最前面 */
    'bank:lesson': function (d) {
      S.bank.lessonSel = S.bank.lessonSel || {};
      const cur = S.bank.lessonSel[d.unit];
      let arr = typeof cur === 'string' ? (cur ? [cur] : []) : (Array.isArray(cur) ? cur.slice() : []);
      if (!d.v) {
        arr = [];
      } else {
        const i = arr.indexOf(d.v);
        if (i >= 0) arr.splice(i, 1); else arr.push(d.v);
      }
      if (arr.length) S.bank.lessonSel[d.unit] = arr;
      else delete S.bank.lessonSel[d.unit];
      render();
    },

    /* 批量分配课时（按考点）：点课时或「无」，该考点下未分配的题一次归入 */
    'bank:lessonAssign': function (d) {
      S._lassSel = {}; S._lassPick = []; S._lassPickKey = null; S._lassPt = {}; S._lassOpen = {};
      lessonAssignSheet(d.unit);
    },
    'bank:lessonEdit': function (d) { lessonEditSheet(d.unit); },

    /* 改课时弹层：切模式 / 勾题 / 全选 / 多选课时 / 保存 */
    'bank:lassMode': function (d) {
      S._lassMode = d.v;
      S._lassPickKey = null;
      sheetRedraw(function () { lessonAssignSheet(d.unit); });
    },
    /** 课时标签多选：点一下加/减（不动库，点保存才写） */
    'bank:lassPick': function (d) {
      const v = d.v || '';
      const pick = (S._lassPick || []).slice();
      if (!v) S._lassPick = [];
      else if (pick.indexOf(v) >= 0) S._lassPick = pick.filter(function (x) { return x !== v; });
      else { pick.push(v); S._lassPick = pick; }
      sheetRedraw(function () { lessonAssignSheet(S._lassUnit); });
    },
    /** 保存：把多选出来的课时写到勾住的题上 */
    'bank:lassSave': async function () {
      const unit = S._lassUnit;
      const sel = S._lassSel || {};
      const ids = Object.keys(sel).filter(function (id) { return sel[id]; });
      if (!ids.length) { UI.toast('先勾选要改的题（可多选）'); return; }
      const arr = S._lassPick || [];
      const before = await Undo.begin(ids);
      await setLessonArrayForQuestions(ids, unit, arr);
      await Undo.end(ids.length + ' 题改课时', before);
      S._lassSel = {};                  // 清空勾选 → 下次自动勾下一道没分课时的题
      S._lassPickKey = null;
      UI.toast('已把 ' + ids.length + ' 道题的课时存成「' + (arr.length ? arr.join('、') : '无') + '」', 2600);
      try {
        await PAGES.bank.load();
        const fq = (S.cache.bankQ || []).find(function (q) { return qUnitsOf(q).indexOf(unit) >= 0; });
        if (fq && (S.bank.subject === '全部' || S.bank.grade === '全部')) await syncCatalogLessons(fq.subject, fq.grade);
      } catch (e) { /* 保底不阻断 */ }
      sheetRedraw(function () { lessonAssignSheet(unit); });
      await render();
    },
    /** 按考点整批：课时多选 */
    'bank:lassPtPick': function (d) {
      const k = d.k, v = d.v || '';
      S._lassPt = S._lassPt || {};
      const pick = (S._lassPt[k] || []).slice();
      if (!v) S._lassPt[k] = [];
      else if (pick.indexOf(v) >= 0) S._lassPt[k] = pick.filter(function (x) { return x !== v; });
      else { pick.push(v); S._lassPt[k] = pick; }
      sheetRedraw(function () { lessonAssignSheet(S._lassUnit); });
    },
    /** 按考点整批：展开/收起题目（每题可放大看） */
    'bank:lassPtOpen': function (d) {
      S._lassOpen = S._lassOpen || {};
      S._lassOpen[d.k] = !S._lassOpen[d.k];
      sheetRedraw(function () { lessonAssignSheet(S._lassUnit); });
    },
    /** 按考点整批：保存这个考点下所有题的课时 */
    'bank:lassPtSave': async function (d) {
      const unit = S._lassUnit;
      const k = d.k;
      const arr = ((S._lassPt || {})[k] || []).slice();
      const targets = (S.cache.bankQ || []).filter(function (q) {
        if (qUnitsOf(q).indexOf(unit) < 0) return false;
        return qPointsOf(q).some(function (p) { return (p.id || 'n:' + p.name) === k; });
      });
      if (!targets.length) { UI.toast('没有需要处理的题'); return; }
      const before = await Undo.begin(targets.map(function (q) { return q.id; }));
      await setLessonArrayForQuestions(targets.map(function (q) { return q.id; }), unit, arr);
      await Undo.end(targets.length + ' 题改课时', before);
      UI.toast('已把 ' + targets.length + ' 道题的课时存成「' + (arr.length ? arr.join('、') : '无') + '」', 2600);
      try {
        await PAGES.bank.load();
        const fq = targets[0];
        if (fq && (S.bank.subject === '全部' || S.bank.grade === '全部')) await syncCatalogLessons(fq.subject, fq.grade);
      } catch (e) { /* 保底不阻断 */ }
      sheetRedraw(function () { lessonAssignSheet(unit); });
      await render();
    },
    /** 放大看题：在改课时弹层里看某道题的完整题面（不关原弹层） */
    'bank:lassZoom': function (d) {
      const q = (S.cache.bankQ || []).find(function (x) { return x.id === d.id; });
      if (q) openQTextLight(q);
    },
    'bank:lassSel': function (d) {
      S._lassSel = S._lassSel || {};
      if (S._lassSel[d.id]) delete S._lassSel[d.id]; else S._lassSel[d.id] = 1;
      sheetRedraw(function () { lessonAssignSheet(S._lassUnit); });
    },
    'bank:lassAll': function (d) {
      const unit = d.unit;
      const qs = (S.cache.bankQ || []).filter(function (q) { return qUnitsOf(q).indexOf(unit) >= 0; });
      S._lassSel = {};
      if (d.v) qs.forEach(function (q) { S._lassSel[q.id] = 1; });
      sheetRedraw(function () { lessonAssignSheet(unit); });
    },
    'bank:lassApply': async function (d) {
      const unit = d.unit, v = d.v;
      const sel = S._lassSel || {};
      const ids = Object.keys(sel).filter(function (id) { return sel[id]; });
      if (!ids.length) { UI.toast('先勾选要改的题（可多选）'); return; }
      const before = await Undo.begin(ids);
      await setLessonForQuestions(ids, unit, v);
      await Undo.end(ids.length + ' 题改课时', before);
      S._lassSel = {};
      UI.toast('已把 ' + ids.length + ' 道题的课时改成「' + (v === '无' ? '无' : v) + '」', 2400);
      try {
        await PAGES.bank.load();
        const fq = (S.cache.bankQ || []).find(function (q) { return qUnitsOf(q).indexOf(unit) >= 0; });
        if (fq && (S.bank.subject === '全部' || S.bank.grade === '全部')) {
          await syncCatalogLessons(fq.subject, fq.grade);
        }
      } catch (e) { /* 保底不阻断 */ }
      sheetRedraw(function () { lessonAssignSheet(unit); });
      await render();
    },

    /* 修改已分配的课时：该考点在这个单元下的题整批改成新课时（覆盖旧的） */
    'bank:reassignLesson': async function (d) {
      const unit = d.unit, v = d.v, pname = d.point;
      const targets = (S.cache.bankQ || []).filter(function (q) {
        return qUnitsOf(q).indexOf(unit) >= 0 &&
          qPointsOf(q).some(function (p) { return p.name === pname; });
      });
      const before = await Undo.begin(targets.map(function (q) { return q.id; }));
      await setLessonForQuestions(targets.map(function (q) { return q.id; }), unit, v);
      await Undo.end(targets.length + ' 题改课时', before);
      UI.toast(targets.length ? '已把 ' + targets.length + ' 道题的课时改成「' + v + '」' : '没有需要处理的题', 2400);
      try {
        await PAGES.bank.load();
        const fq = targets[0];
        if (fq && (S.bank.subject === '全部' || S.bank.grade === '全部')) {
          await syncCatalogLessons(fq.subject, fq.grade);
        }
      } catch (e) { /* 保底不阻断 */ }
      sheetRedraw(function () { lessonAssignSheet(unit); });
      await render();
    },

    'bank:assignLesson': async function (d) {
      const unit = d.unit, v = d.v, pname = d.point;
      const targets = (S.cache.bankQ || []).filter(function (q) {
        return qUnitsOf(q).indexOf(unit) >= 0 && unassignedOf(q, unit) &&
          qPointsOf(q).some(function (p) { return p.name === pname; });
      });
      const before = await Undo.begin(targets.map(function (q) { return q.id; }));
      await setLessonForQuestions(targets.map(function (q) { return q.id; }), unit, v);
      await Undo.end(targets.length + ' 题分配课时', before);
      UI.toast(targets.length ? '已把 ' + targets.length + ' 道题归到「' + v + '」' : '没有需要处理的题', 2400);
      // 刷新题库缓存（顺带把新课时配对进目录）后重开弹层
      try {
        await PAGES.bank.load();
        // 题库筛选是「全部」时 load() 不知道科目，用被分配题目自己的科目/年级补一次配对
        const fq = targets[0];
        if (fq && (S.bank.subject === '全部' || S.bank.grade === '全部')) {
          await syncCatalogLessons(fq.subject, fq.grade);
        }
      } catch (e) { /* 保底不阻断 */ }
      sheetRedraw(function () { lessonAssignSheet(unit); });
      await render();
    },
    'um:sel': function (d) {
      if (!S._mergeSel) return;
      if (S._mergeSel.picked[d.id]) delete S._mergeSel.picked[d.id];
      else S._mergeSel.picked[d.id] = d.name;
      unitMergeSheet(S._mergeSel.unit);
    },
    'um:chooseTarget': function () { unitMergeTargetSheet(); },
    'um:back': function () { unitMergeSheet(S._mergeSel.unit); },
    'um:do': async function (d) {
      const st = S._mergeSel;
      if (!st) return;
      const fromIds = Object.keys(st.picked).filter(function (x) { return x !== d.id; });
      if (!fromIds.length) { UI.toast('请选至少两个不同的考点'); return; }
      const targetName = st.picked[d.id];
      UI.close();
      for (const from of fromIds) {
        try { await Store.Points.merge(from, d.id); }
        catch (e) { UI.toast('合并失败：' + e.message); }
      }
      S._mergeSel = null;
      await Store.Points.recount();
      UI.toast('已合并到「' + targetName + '」（' + fromIds.length + ' 个考点并入）');
      await render();
    },
    'bank:status': function (d) { S.bank.status = d.v; render(); },
    'bank:clear': function () {
      const b = S.bank;
      b.keyword = ''; b.unit = ''; b.point = ''; b.lesson = '';
      b.practice = ''; b.ptype = ''; b.page = '';
      b.type = '全部'; b.difficulty = '';
      b.multiUnit = []; b.multiPoint = [];
      S._bf = null;
      S.batch.on = false; S.batch.set = {};
      render();
    },
    'bank:confirmList': function () {
      if (S.page !== 'bank') { S.bank.status = 'confirm'; navigate('bank'); return; }
      S.bank.status = S.bank.status === 'confirm' ? '全部' : 'confirm'; render();
    },
    /* 筛选弹层：所有条件先存草稿，点「确认筛选」才一次性生效（选完一个不会退出弹层） */
    'bank:filter': function () { S._bf = bankFilterDraft(); bankFilterSheet(); },
    /* 题库页「全部考点」快速筛选 */
    'bank:pointPick': function () { S._pp = { kw: '' }; pointPickDraw(); },
    'pp:sel': async function (d) {
      S.bank.point = (S.bank.point === d.v) ? '' : d.v;
      UI.close();
      S._pp = null;
      await render();
    },
    'bf:set': function (d) {
      if (!S._bf) S._bf = bankFilterDraft();
      const k = d.k, v = d.v || '';
      if (k === 'type') S._bf.type = v || '全部';
      else S._bf[k] = (String(S._bf[k] || '') === String(v)) ? '' : v;
      bfClean(S._bf);
      sheetRedraw(function () { bankFilterSheet(); });
    },
    'bf:reset': function () {
      S._bf = { practice: '', ptype: '', page: '', unit: '', lesson: '', point: '', type: '全部', difficulty: '' };
      sheetRedraw(function () { bankFilterSheet(); });
    },
    'bf:apply': function () {
      const f = S._bf || bankFilterDraft();
      const b = S.bank;
      b.practice = f.practice || ''; b.ptype = f.ptype || ''; b.page = f.page || '';
      b.unit = f.unit || ''; b.lesson = f.lesson || ''; b.point = f.point || '';
      b.type = f.type || '全部'; b.difficulty = f.difficulty || '';
      b.multiUnit = []; b.multiPoint = [];
      S._bf = null;
      UI.close();
      render();
    },
    'bf:pointMgr': function () { pointMgrSheet(); },
    /* 勾选 / 取消单个考点：只就地改勾选状态，不重建整个弹层（v1.30.0：原来会跳回顶部） */
    'pm:sel': function (d) {
      const st = S._pm;
      if (!st) return;
      if (st.sel[d.id]) delete st.sel[d.id]; else st.sel[d.id] = 1;
      pmPaintSelection();
    },
    /* 一组（单元）考点整体勾选 / 取消 */
    'pm:selGrp': function (d) {
      const st = S._pm;
      if (!st) return;
      const kw = st.kw.trim().toLowerCase();
      const hits = lessonPointHits();
      const inGrp = pointMgrBase().filter(function (p) {
        if (kw && (p.name || '').toLowerCase().indexOf(kw) < 0 && ((p.units || []).join(' ') || '').toLowerCase().indexOf(kw) < 0) return false;
        if (st.junk && !junkPointName(p.name)) return false;
        const hit = S.bank.lesson && hits[p.name] ? 1 : 0;
        const u = hit ? '⏱ ' + S.bank.lesson + '（已选课时）' : pointGroupUnit(p);
        return u === d.u;
      });
      const allOn = inGrp.every(function (p) { return st.sel[p.id]; });
      inGrp.forEach(function (p) { if (allOn) delete st.sel[p.id]; else st.sel[p.id] = 1; });
      pmPaintSelection();
    },
    /* 只看疑似垃圾考点（名字带数字 / 序号，如「A考点0-5」「B考点1」），勾上批量删除即可 */
    'pm:junk': function () {
      const st = S._pm;
      if (!st) return;
      st.junk = !st.junk;
      const keepTop = 0;
      pointMgrDraw();
      const list = document.getElementById('pmList');
      if (list) list.scrollTop = keepTop;
      const n = pointMgrBase().filter(function (p) { return junkPointName(p.name); }).length;
      UI.toast(st.junk ? ('已只看疑似垃圾考点 · ' + n + ' 个（勾选后点「删除所选」）') : '已显示全部考点', 2200);
    },
    /* 长按单元卡进来后想改回全部：一键取消单元限制 */
    'pm:scopeAll': function () {
      const st = S._pm;
      if (!st) return;
      st.scope = '';
      pointMgrDraw();
    },
    'pm:all': function () {
      const st = S._pm;
      if (!st) return;
      const n = Object.keys(st.sel).length;
      const base = pointMgrBase();
      st.sel = {};
      if (n !== base.length) base.forEach(function (p) { st.sel[p.id] = 1; });
      pmPaintSelection();
    },
    'pm:merge': async function () {
      const st = S._pm;
      if (!st) return;
      const ids = Object.keys(st.sel);
      if (ids.length < 2) { UI.toast('至少勾选 2 个考点'); return; }
      const first = await DB.get('points', ids[0]);
      if (!first) return;
      const picked = await pickPoint('', first.subject, first.grade);
      if (!picked) return;
      if (!picked.id) { UI.toast('请选择一个已存在的考点作为合并目标'); return; }
      let m = 0;
      for (const id of ids) {
        if (id === picked.id) continue;
        await Store.Points.merge(id, picked.id);
        m++;
      }
      await Store.Points.recount();
      UI.toast('已把 ' + m + ' 个考点合并到「' + picked.name + '」', 3000);
      S.cache.bankQ = null;
      await pointMgrSheet('', (S._pm && S._pm.scope) || '');
    },
    'pm:del': async function () {
      const st = S._pm;
      if (!st) return;
      const ids = Object.keys(st.sel);
      if (!ids.length) { UI.toast('先勾选考点'); return; }
      const names = st.pts.filter(function (p) { return st.sel[p.id]; }).map(function (p) { return p.name; }).join('、');
      const ok = await UI.confirm('删除选中的 ' + ids.length + ' 个考点（' + names.slice(0, 40) + (names.length > 40 ? '…' : '') + '）及其下所有题目？不可恢复。');
      if (!ok) return;
      const qs = await DB.all('questions');
      let nq = 0;
      for (const q of qs) {
        if (!qPointsOf(q).some(function (p) { return p.id && st.sel[p.id]; })) continue;
        await Store.Questions.remove(q.id);
        nq++;
      }
      await Store.Points.remove(ids);        // v1.34.0：留删除墓碑，另一台设备同步时不会把它推回来
      UI.toast('已删除 ' + ids.length + ' 个考点、' + nq + ' 道题（两端会一起删）', 3000);
      S.cache.bankQ = null;
      await pointMgrSheet('', (S._pm && S._pm.scope) || '');
    },
    /* 编辑单个考点：改名字 + 改所属单元（引用它的题同步改） */
    'pm:edit': async function (d) {
      const p = await DB.get('points', d.id);
      if (!p) return;
      const v = await UI.prompt({ title: '改考点「' + Util.cut(p.name, 18) + '」', value: p.name, rows: 2, placeholder: '改成什么名字？确认后还可以改所属单元' });
      const newName = (v || '').trim();
      if (!newName) return;
      /* v1.34.0：名字里自带「·第三单元」就按名字预选那个单元（原来一律用旧单元，改完还是旧单元） */
      const sufUnit = pointSuffixUnitOf(newName, p.subject, p.grade);
      const preset = sufUnit ? [sufUnit] : (p.units || []);
      const ru = await pickUnitsForPointMulti(newName, p.subject, p.grade, preset, function () {
        return pointMgrSheet('', (S._pm && S._pm.scope) || '');   // v1.51.0：取消 → 回到考点管理弹窗
      });
      if (!ru) return;
      const oldUnits = (p.units || []).slice();
      p.units = (ru.units || []).filter(Boolean).slice();
      p.noUnit = false;          // 在这里选了单元（或清空）都算「按单元算」，不是明确的「无单元」
      /* 名字后缀跟着所选单元走（先剥旧后缀再补新的），不会出现「·第三单元·第十单元」这种双后缀 */
      p.name = pointNameWithUnit(newName, p.units[0] || sufUnit || '', p.subject, p.grade);
      p.norm = Normalize.norm(p.name);
      p.updatedAt = Date.now();
      await DB.put('points', p);
      const nq = await syncPointToQuestions(p, oldUnits);
      UI.toast('已更新「' + p.name + '」' + (nq ? '，' + nq + ' 道题的名字和单元同步改了' : ''), 3200);
      S.cache.bankQ = null;
      S.cache.pointsByName = null;
      await pointMgrSheet('', (S._pm && S._pm.scope) || '');
    },
    /* 旧动作保留（兼容旧测试/脚本）：直接设值并生效 */
    'bank:setUnit': function (d) { S.bank.unit = d.v; S.bank.lesson = ''; S.bank.point = ''; S.bank.multiUnit = []; UI.close(); render(); },
    'bank:setPoint': function (d) { S.bank.point = d.v; S.bank.multiPoint = []; UI.close(); render(); },
    'bank:setType': function (d) { S.bank.type = d.v; UI.close(); render(); },
    'bank:setDiff': function (d) { S.bank.difficulty = d.v; UI.close(); render(); },
    'bank:resetFilter': function () { S.bank.type = '全部'; S.bank.difficulty = ''; UI.close(); render(); },

    /* ---- 一键撤销 / 恢复 ---- */
    'undo:do': async function () {
      const st = Undo.state();
      if (!st.canUndo) { UI.toast('还没有可撤销的操作'); return; }
      const label = await Undo.undo();
      UI.toast('已撤销：' + label, 2400);
      S.cache.same = {};
      await render();
      if (sheetRoot.querySelector('[data-sheet="imgs"]')) await refreshQImgsSheet();
    },
    'undo:redo': async function () {
      const st = Undo.state();
      if (!st.canRedo) { UI.toast('还没有可恢复的操作'); return; }
      const label = await Undo.redo();
      UI.toast('已恢复：' + label, 2400);
      S.cache.same = {};
      await render();
      if (sheetRoot.querySelector('[data-sheet="imgs"]')) await refreshQImgsSheet();
    },

    /* ---- 题库批量选择 ---- */
    'bank:batch': function () {
      const b = S.bank;
      const browsing = !b.keyword.trim() && !hasFilter(b);
      if (!S.batch.on && browsing) { UI.toast('先搜索或筛选出题目列表，再批量操作'); return; }
      S.batch.on = !S.batch.on;
      S.batch.set = {};
      render();
    },
    'batch:sel': function (d) {
      if (S.batch.set[d.id]) delete S.batch.set[d.id];
      else S.batch.set[d.id] = 1;
      render();
    },
    'batch:all': function () {
      const ids = S.cache.bankListIds || [];
      const all = ids.length && ids.every(id => S.batch.set[id]);
      if (all) ids.forEach(id => { delete S.batch.set[id]; });
      else ids.forEach(id => { S.batch.set[id] = 1; });
      render();
    },
    'batch:done': function () { S.batch.on = false; S.batch.set = {}; render(); },
    'batch:basket': async function () {
      const ids = Object.keys(S.batch.set);
      if (!ids.length) { UI.toast('先勾选题目'); return; }
      ids.forEach(id => { if (!Paper.has(id)) Paper.toggle(id); });
      UI.toast('已加入组卷篮（' + Paper.count() + ' 题）');
      S.batch.on = false; S.batch.set = {};
      render();
    },
    'batch:del': async function () {
      const ids = Object.keys(S.batch.set);
      if (!ids.length) { UI.toast('先勾选题目'); return; }
      const ok = await UI.confirm('删除选中的 ' + ids.length + ' 道题？删错了可以点顶栏 ↶ 撤销。');
      if (!ok) return;
      const firstCard = document.querySelector('.view [data-id="' + ids[0] + '"]');
      if (firstCard) S._scrollAnchor = Math.max(0, firstCard.getBoundingClientRect().top + window.scrollY);
      const before = await Undo.begin(ids);
      for (const id of ids) await Store.Questions.remove(id);
      await Undo.end('删除 ' + ids.length + ' 道题', before);
      UI.toast('已删除 ' + ids.length + ' 道题（可点 ↶ 撤销）', 2600);
      S.batch.on = false; S.batch.set = {};
      render();
    },
    'batch:point': async function () {
      const ids = Object.keys(S.batch.set);
      if (!ids.length) { UI.toast('先勾选题目'); return; }
      const first = await DB.get('questions', ids[0]);
      if (!first) return;
      const picked = await pickPoints([], first.subject, first.grade);
      if (!picked || !picked.length) return;
      const before = await Undo.begin(ids);
      let n = 0;
      for (const id of ids) {
        const q = await DB.get('questions', id);
        if (!q) continue;
        const pts = [];
        for (const e of picked) {
          if (e.id) { pts.push({ id: e.id, name: e.name }); continue; }
          // 新建考点：v1.63.0 按用户输入原样保留，不再归一到已有考点
          try {
            const res = await resolveUnitPoint(e.name, (e.units && e.units[0]) || q.unit, q.subject, q.grade, true);
            pts.push({ id: res.point.id, name: res.point.name });
          } catch (err) {
            pts.push({ id: '', name: e.name });
          }
        }
        await Store.Questions.update(id, {
          points: pts, pointId: pts[0].id, pointName: pts[0].name, needsConfirm: false
        });
        n++;
      }
      await Store.Points.recount();
      await Undo.end(n + ' 题改考点', before);
      UI.toast('已把 ' + n + ' 道题挂上 ' + picked.length + ' 个考点');
      S.batch.on = false; S.batch.set = {};
      render();
    },

    /* ---- 题目 ---- */
    'q:toggle': async function (d) {
      const id = d.id;
      S.open[id] = !S.open[id];
      if (S.open[id]) {
        const q = await DB.get('questions', id);
        if (q && q.assetId && !S.imgUrls[id]) {
          S.imgUrls[id] = await Store.Assets.url(q.assetId);
        }
        // 拉取同考点历史题（同类题关联）
        if (q && !S.cache.same[id]) {
          const all = await Store.Questions.list({ subject: q.subject, grade: q.grade });
          S.cache.same[id] = all
            .filter(x => x.pointId && x.pointId === q.pointId && x.id !== q.id)
            .slice(0, 8)
            .map(x => ({ id: x.id, text: x.text, date: x.createdAt, batch: x.batchName, batchDate: x.batchDate }));
        }
      }
      await render();
    },
    'q:same': async function (d) {
      const q = await DB.get('questions', d.id);
      if (!q) return;
      UI.sheet({
        title: Paper.dateStr(q.createdAt) + (q.batchName ? ' · ' + q.batchName : ''),
        body: '<p class="qtext" style="padding:0 0 10px">' + esc(q.text) + optionsHtml(q) + '</p>' +
          '<div class="solution-box" style="margin:0 0 12px"><b>解题思路</b>' + esc(q.solution || '（暂无）') +
          (q.wrongReason ? '<div class="muted" style="font-size:12.5px;margin-top:4px"><b>错误原因：</b>' + esc(q.wrongReason) + '</div>' : '') +
          (q.answer ? '<div class="answer-line"><b>答案：</b>' + esc(isJudgeType(q.type) ? judgeNorm(q.answer) : q.answer) + '</div>' : '') + '</div>' +
          '<div class="row" style="gap:8px">' +
            '<button class="btn ghost grow" data-act="sheet:close">关闭</button>' +
            '<button class="btn soft grow" data-act="q:samePoint" data-id="' + q.pointId + '">查看考点</button>' +
          '</div>'
      });
    },
    'q:samePoint': function (d) {
      UI.close();
      navigate('point', { id: d.id });
    },
    'q:basket': function (d) {
      const inBasket = Paper.toggle(d.id);
      UI.toast(inBasket ? '已加入组卷篮（' + Paper.count() + '）' : '已移出组卷篮');
      render();
    },
    /* ---- 讲评 ---- */
    'q:jp': function (d) {
      const ids = jpLoad();
      const i = ids.indexOf(d.id);
      if (i >= 0) { ids.splice(i, 1); UI.toast('已移出讲评'); }
      else { ids.push(d.id); UI.toast('已加入讲评（' + ids.length + ' 题）'); }
      jpSave(ids);
      render();
    },
    'jp:tags': function () {
      S.jpTags = !S.jpTags;
      try { localStorage.setItem('tiku.jp.tags', S.jpTags ? '1' : '0'); } catch (e) {}
      render();
    },
    'jp:batch': function () {
      S.jpSel.on = !S.jpSel.on;
      S.jpSel.set = {};
      render();
    },
    'jp:sel': function (d) {
      if (S.jpSel.set[d.id]) delete S.jpSel.set[d.id];
      else S.jpSel.set[d.id] = 1;
      render();
    },
    'jp:all': function () {
      const ids = (S.cache.jpQs || []).map(function (q) { return q.id; });
      const all = ids.length && ids.every(function (id) { return S.jpSel.set[id]; });
      if (all) ids.forEach(function (id) { delete S.jpSel.set[id]; });
      else ids.forEach(function (id) { S.jpSel.set[id] = 1; });
      render();
    },
    /* 批量标为已讲评：移出讲评单，留一批记录供撤回 */
    'jp:markDone': async function () {
      const ids = Object.keys(S.jpSel.set);
      if (!ids.length) { UI.toast('先勾选题目'); return; }
      jpSave(jpLoad().filter(function (x) { return ids.indexOf(x) < 0; }));
      S.jpLast = { ids: ids, at: Date.now() };
      S.jpSel.on = false; S.jpSel.set = {};
      await PAGES.jp.load();
      UI.toast('已标为已讲评 ' + ids.length + ' 道', 2600);
      render();
    },
    'jp:undone': async function () {
      if (!S.jpLast) { UI.toast('没有可撤回的讲评记录'); return; }
      const ids = jpLoad();
      S.jpLast.ids.forEach(function (id) { if (ids.indexOf(id) < 0) ids.unshift(id); });
      jpSave(ids);
      S.jpLast = null;
      await PAGES.jp.load();
      UI.toast('已撤回，题目回到讲评单');
      render();
    },
    'jp:rm': async function (d) {
      const ids = jpLoad().filter(function (x) { return x !== d.id; });
      jpSave(ids);
      await PAGES.jp.load();
      render();
    },
    /* ---- 讲评包 ---- */
    'pack:open': function () { packSheet(); },
    'pack:keep': function (d) {
      localStorage.setItem(PACK_KEEP_KEY, String(d.v));
      sheetRedraw(function () { packSheet(); });
    },
    'pack:link': async function () {
      const p = S._pack;
      if (!p) { UI.toast('先重新打开「生成讲评包」'); return; }
      const t = document.getElementById('packTitle');
      if (t && t.value.trim()) p.title = t.value.trim();
      p.keepDays = packKeepDays();
      UI.toast('正在打包并上传，稍等（首次会慢一点）…', 4000);
      let j;
      try {
        const r = await fetch(packServiceUrl() + '/api/pack', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(p)
        });
        j = await r.json();
      } catch (e) {
        throw new Error('连不上电脑上的题库服务：请确认这台电脑上已运行 node server/ocr-proxy.mjs（或直接用下面的「导出单文件」）');
      }
      if (!j || j.error) throw new Error((j && j.error) || '生成失败');
      packResultSheet(j);
    },
    'pack:file': async function () { await packExportFile(); },
    'pack:copy': async function () {
      const el = document.getElementById('packUrl');
      if (!el) return;
      try {
        await navigator.clipboard.writeText(el.value);
        UI.toast('链接已复制');
      } catch (e) {
        el.select();
        UI.toast('已选中，按 Ctrl+C 复制');
      }
    },

    'jp:clear': async function () {
      const ok = await UI.confirm('清空讲评单？只移出讲评列表，题目本身不会删除。');
      if (!ok) return;
      jpSave([]);
      S.jpSel.on = false; S.jpSel.set = {}; S.jpLast = null;
      await PAGES.jp.load();
      render();
    },
    'jp:cmp': function (d) { jpCmpSheet(d.id); },
    'jp:cmpShow': async function (d) {
      const a = await DB.get('questions', S._jpCmpId);
      const b = await DB.get('questions', d.id);
      if (!a || !b) { UI.toast('题目不存在'); return; }
      UI.sheet({ title: '对比分析', body: '<div class="cmp-grid">' + jpCmpBox(a, '讲评题') + jpCmpBox(b, '对比题') + '</div>' +
        '<p class="muted" style="margin-top:10px">并排看两边：考点相同在哪、解法差在哪、易错点在哪，讲给全班听。</p>' });
    },
    'q:gen': async function (d) {
      const q = await DB.get('questions', d.id);
      if (!q) return;
      await openGenSheet(q);
    },
    'q:master': async function (d) {
      const q = await DB.get('questions', d.id);
      if (!q) return;
      if (q.status === 'mastered') {
        await Store.Questions.update(d.id, { status: 'todo', box: 0, nextReviewAt: Date.now() });
      } else {
        const iv = CONFIG.reviewIntervals;
        const box = Math.min((q.box || 0) + 1, iv.length);
        await Store.Questions.update(d.id, {
          status: 'mastered', box: box,
          lastReviewedAt: Date.now(),
          nextReviewAt: Date.now() + iv[Math.max(0, box - 1)] * 86400e3
        });
      }
      await render();
    },
    /* ---- 题目编辑 / 配图（已入库） ---- */
    'q:edit': async function (d) {
      const q = await DB.get('questions', d.id);
      if (!q) return;
      const typeOpts = CONFIG.questionTypes.map(function (t) {
        return '<option' + (q.type === t ? ' selected' : '') + '>' + t + '</option>';
      }).join('');
      // 单元选项（没归过单元也能在这里选定）
      const cat = Catalog.get(q.subject, q.grade, S.defaults.term, S.defaults.version);
      const curUnit = q.unit || '';
      const unitOpts = '<option value=""' + (curUnit ? '' : ' selected') + '>未归类单元</option>' +
        cat.map(function (u) {
          return '<option value="' + esc(u) + '"' + (curUnit === u ? ' selected' : '') + '>' + esc(u) + '</option>';
        }).join('');
      // 考点选项（本学段已有考点 + 当前值，没设考点也能在这里选定）
      const curPoint = q.pointName || '未分类';
      const points = await Store.Points.listBy(q.subject, q.grade);
      const seen = {}; const pnames = [];
      points.forEach(function (p) { if (p.name && !seen[p.name]) { seen[p.name] = 1; pnames.push(p.name); } });
      if (!seen[curPoint]) pnames.unshift(curPoint);
      pnames.sort(function (a, b) { return a === curPoint ? -1 : b === curPoint ? 1 : a.localeCompare(b, 'zh'); });
      const pointOpts = pnames.map(function (p) {
        return '<option' + (p === curPoint ? ' selected' : '') + '>' + esc(p) + '</option>';
      }).join('');
      // 课时（选填）：当前单元下的课时
      const curLesson = qLessonOf(q, curUnit) || '';
      const knownLs = knownLessonsOf(curUnit);
      const lessonOptsHtml = knownLs.map(function (L) { return '<option value="' + esc(L) + '">'; }).join('');
      UI.sheet({
        title: '编辑题目',
        body: '<div class="field"><label>题干</label>' +
            '<textarea class="textarea" id="qeText" data-kb="1" style="min-height:120px">' + esc(q.text) + '</textarea></div>' +
          '<div class="field"><label>答案</label>' +
            (isChoiceType(q.type) ? choicePickHtml(q.answer, 'qe:ansPick', '', 'qeAnsPick') : '') +
            '<input class="input" id="qeAns" data-kb="1" value="' + esc(q.answer || '') + '"></div>' +
          '<div class="field"><div class="row between" style="align-items:center;margin-bottom:2px"><label>解题思路</label>' +
            '<button class="small muted" data-act="qe:clearSol">清空思路</button></div>' +
            '<textarea class="textarea" id="qeSol" data-kb="1" style="min-height:90px">' + esc(q.solution || '') + '</textarea></div>' +
          '<div class="row" style="gap:8px">' +
            '<div class="field" style="flex:1.4;margin:0"><label>题型（可改）</label>' +
              '<select class="select" id="qeType">' + typeOpts + '</select></div>' +
            '<div class="field" style="flex:1;margin:0"><label>难度（可改）</label>' +
              '<select class="select" id="qeDiff">' +
                [1, 2, 3].map(function (n) {
                  return '<option value="' + n + '"' + (Number(q.difficulty) === n ? ' selected' : '') + '>难度 ' + n + '</option>';
                }).join('') +
              '</select></div>' +
          '</div>' +
          '<div class="row mt8" style="gap:8px">' +
            '<select class="select" id="qeUnit" style="flex:1">' + unitOpts + '</select>' +
            '<select class="select" id="qePoint" style="flex:1.4">' + pointOpts + '</select>' +
          '</div>' +
          '<div class="field mt8"><label>课时（选填，单元下按课时归类考点）</label>' +
            '<input class="input" id="qeLesson" placeholder="如：第3课时" value="' + esc(curLesson) + '" list="qeLessonList">' +
            '<datalist id="qeLessonList">' + lessonOptsHtml + '</datalist></div>' +
          '<div class="row mt8" style="gap:8px">' +
            '<div class="field" style="flex:1.7;margin:0"><label>练习名称（筛题用）</label>' +
              '<input class="input" id="qeBatch" placeholder="如：数学练习册P23" value="' + esc(q.batchName || '') + '"></div>' +
            '<div class="field" style="flex:.7;margin:0"><label>页码</label>' +
              '<input class="input" id="qePage" inputmode="numeric" placeholder="如 23" value="' + esc(pageNoOf(q)) + '"></div>' +
          '</div>' +
          '<div class="field mt8"><label>练习类型（筛题用）</label>' +
            '<select class="select" id="qePType">' +
              '<option value="">（未标注）</option>' +
              PracticeTypes.list().map(function (t) {
                return '<option value="' + esc(t) + '"' + (practiceTypeOf(q) === t ? ' selected' : '') + '>' + esc(t) + '</option>';
              }).join('') +
            '</select></div>' +
          '<button class="btn primary block mt12" data-act="q:editSave" data-id="' + q.id + '">保存修改</button>',
        onMount: function () {
          const sel = document.getElementById('qeType');
          if (!sel) return;
          sel.addEventListener('change', function () {
            const inp = document.getElementById('qeAns');
            const wrap = document.getElementById('qeAnsPick');
            if (!inp || !wrap) return;
            wrap.style.display = isChoiceType(sel.value) ? '' : 'none';
            if (isChoiceType(sel.value)) {
              inp.value = inp.value.toUpperCase();
              choicePickRefresh('qeAnsPick', inp.value);
            }
          });
        }
      });
    },
    'q:editSave': async function (d) {
      const text = document.getElementById('qeText').value.trim();
      if (!text) { UI.toast('题干不能为空'); return; }
      const q = await DB.get('questions', d.id);
      if (!q) return;
      const patch = {
        text: text,
        answer: document.getElementById('qeAns').value.trim(),
        solution: document.getElementById('qeSol').value.trim(),
        type: document.getElementById('qeType').value,
        difficulty: Number(document.getElementById('qeDiff').value)
      };
      // 练习名称 / 类型 / 页码（筛题用；老题目按名称推断，这里可改准）
      const bnEl = document.getElementById('qeBatch');
      const ptEl = document.getElementById('qePType');
      const pgEl = document.getElementById('qePage');
      if (bnEl) patch.batchName = bnEl.value.trim();
      if (ptEl) patch.practiceType = ptEl.value;
      if (pgEl) patch.pageNo = pgEl.value.replace(/^[Pp]\.?\s*/, '').trim();
      // 考点 / 单元：原来没设置也能在这里选定；换单元时自动换对应后缀考点；课时与单元对齐
      const unitSel = document.getElementById('qeUnit');
      const pointSel = document.getElementById('qePoint');
      const lessonEl = document.getElementById('qeLesson');
      if (unitSel && pointSel) {
        const unit = unitSel.value || '';
        let base = pointSel.value || '未分类';
        if (unit && /·第\d+单元$/.test(base)) base = base.replace(/·第\d+单元$/, '');
        try {
          // v1.63.0：用户手动选/改考点，原样保留，不归一到别的考点
          const res = await resolveUnitPoint(base, unit, q.subject, q.grade, true);
          patch.pointId = res.point.id;
          patch.pointName = res.point.name;
          patch.unit = unit;
        } catch (e) {
          patch.pointName = base;
          patch.unit = unit;
        }
        // units / lessons 数组与所选单元对齐（保留其他次要单元）
        const oldU = qUnitsOf(q).filter(function (x) { return x && x !== '未归类'; });
        const others = oldU.filter(function (x) { return unit && x !== unit && x !== (q.unit || ''); });
        const units = unit ? [unit].concat(others) : oldU;
        const lessonVal = lessonEl ? lessonEl.value.trim() : '';
        patch.units = units;
        patch.lessons = units.map(function (x) { return x === unit ? lessonVal : qLessonOf(q, x); });
        patch.lesson = lessonVal;
      }
      const before = await Undo.begin([d.id]);
      await Store.Questions.update(d.id, patch);
      await Undo.end('编辑题目', before);
      UI.close();
      UI.toast('已保存修改');
      const editCard = document.querySelector('.view [data-id="' + d.id + '"]');
      if (editCard) S._scrollAnchor = Math.max(0, editCard.getBoundingClientRect().top + window.scrollY);
      await render();
    },
    'q:imgs': async function (d) {
      const q = await DB.get('questions', d.id);
      if (!q) return;
      S.imgSel = {};
      qImgsSheet(q);
    },
    'q:imgPick': function (d) {
      const k = +d.k;
      S.imgSel = S.imgSel || {};
      if (S.imgSel[k]) delete S.imgSel[k]; else S.imgSel[k] = 1;
      refreshQImgsSheet();
    },
    'q:imgAll': async function (d) {
      const q = S._qImgId ? await DB.get('questions', S._qImgId) : null;
      const n = q ? (q.images || []).length : 0;
      S.imgSel = {};
      if (d.v) for (let k = 0; k < n; k++) S.imgSel[k] = 1;
      refreshQImgsSheet();
    },
    /* v1.43.0：长按拖动排序 → 按 DOM 顺序重排一张题的配图（可撤销） */
    'q:imgReorder': async function (d) {
      const q = await DB.get('questions', d.id);
      if (!q || !q.images) return;
      const order = (d.order || '').split(',').map(Number);
      const imgs = order.map(function (k) { return q.images[k]; }).filter(Boolean);
      if (imgs.length !== q.images.length) return;   // 下标异常就不动
      const before = await Undo.begin([q.id]);
      await Store.Questions.update(q.id, { images: imgs });
      await Undo.end('配图排序', before);
      S.imgSel = {};
      UI.toast('已保存配图顺序（可撤销）', 2000);
      await render();
    },
    'q:imgDel': async function (d) {
      const q = await DB.get('questions', d.id);
      if (!q || !q.images) return;
      const before = await Undo.begin([q.id]);
      q.images.splice(+d.k, 1);
      await Store.Questions.update(d.id, { images: q.images });
      await Undo.end('移除 1 张配图', before);
      S.imgSel = {};
      UI.toast('已移除 1 张图形（可撤销）');
      await refreshQImgsSheet();
      await render();
    },
    'q:imgDelSel': async function () {
      const id = S._qImgId;
      const q = id ? await DB.get('questions', id) : null;
      if (!q) return;
      const sel = S.imgSel || {};
      const idx = Object.keys(sel).filter(function (k) { return sel[k]; }).map(Number).sort(function (a, b) { return b - a; });
      if (!idx.length) { UI.toast('先点图勾选要删的图形'); return; }
      const ok = await UI.confirm('删除选中的 ' + idx.length + ' 张图形？（可用顶栏 ↶ 撤销）');
      if (!ok) { refreshQImgsSheet(); return; }
      const before = await Undo.begin([q.id]);
      const imgs = (q.images || []).slice();
      idx.forEach(function (k) { imgs.splice(k, 1); });
      await Store.Questions.update(id, { images: imgs });
      await Undo.end('移除 ' + idx.length + ' 张配图', before);
      S.imgSel = {};
      UI.toast('已删除 ' + idx.length + ' 张图形', 2400);
      const fresh = await DB.get('questions', id);
      if (fresh) qImgsSheet(fresh);
      await render();
    },
    'q:imgToggle': function (d) {
      S.openImg[d.id] = S.openImg[d.id] === false ? true : false;
      render();
    },
    /* 点配图放大 / 再点任意处恢复（带 qid+k 的入库题、draft+k 的草稿题都可以顺手构图） */
    'img:zoom': function (d, el) {
      const img = el && el.querySelector ? el.querySelector('img') : null;
      if (!img || !img.src) return;
      const opt = { k: el.dataset.k };
      if (el.dataset.draft !== undefined && el.dataset.draft !== '') opt.draft = +el.dataset.draft;
      else opt.qid = el.dataset.id;
      openImgLight(img.src, opt);
    },
    /* ---- 入库题的解题思路：默认折叠 ---- */
    'q:solToggle': function (d) {
      S.openSol[d.id] = !(S.openSol[d.id] === true);
      if (!S.openSol[d.id]) S.solEditQ = null;
      render();
    },
    'q:solAdd': function (d) {
      S.openSol[d.id] = true;
      S.solEditQ = d.id;
      render().then(function () {
        const ta = document.getElementById('qsSol');
        if (ta) ta.focus();
      });
    },
    'q:solEdit': function (d) {
      S.openSol[d.id] = true;
      S.solEditQ = d.id;
      render().then(function () {
        const ta = document.getElementById('qsSol');
        if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
      });
    },
    'q:solCancel': function () {
      S.solEditQ = null;
      render();
    },
    'q:solClear': async function (d) {
      await saveQSolution(d.id, '');
      S.solEditQ = null;
      S.openSol[d.id] = false;
      UI.toast('已清空解题思路', 1600);
      await render();
    },
    'q:solSave': async function (d) {
      const ta = document.getElementById('qsSol');
      if (!ta) return;
      await saveQSolution(d.id, ta.value.trim());
      S.solEditQ = null;
      S.openSol[d.id] = false;   // 存完收起来，回到「只露标签」的状态
      UI.toast('已保存解题思路', 1600);
      await render();
    },
    'q:imgAdd': function (d) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.multiple = true;
      input.onchange = async function () {
        const files = Array.from(input.files || []);
        if (!files.length) return;
        const q = await DB.get('questions', d.id);
        if (!q) return;
        const before = await Undo.begin([d.id]);
        const imgs = q.images || [];
        for (const f of files) {
          try {
            const r = await ImageTool.compress(f);
            imgs.push(await blobToDataURL(r.blob));
          } catch (e) {
            UI.toast('有图片处理失败：' + (e.message || e));
          }
        }
        await Store.Questions.update(d.id, { images: imgs });
        await Undo.end('添加配图', before);
        UI.toast('已添加 ' + files.length + ' 张图形');
        const fresh = await DB.get('questions', d.id);
        if (fresh && sheetRoot.classList.contains('show')) qImgsSheet(fresh);
        await render();
      };
      input.click();
    },

    /* ---- 卡片标签快捷编辑：课时 / 题型 / 难度（考点复用 q:point） ---- */
    'q:lessonSel': async function (d) {
      const q = await DB.get('questions', d.id);
      if (!q) return;
      const unit = lessonUnitOf(q);
      const unitFrom = !qUnitsOf(q)[0] && unit ? qPointsOf(q)[0].name : '';
      lessonPickSheet({
        mode: 'q', id: q.id, unit: unit, unitFrom: unitFrom,
        subject: q.subject, grade: q.grade,
        cur: qLessonOf(q, unit || qUnitsOf(q)[0] || ''),
        multi: qLessonListOf(q, unit || qUnitsOf(q)[0] || ''),
        text: q.text
      });
    },
    /* v1.34.0：课时标签多选——点一下加/减，最后点「保存课时」才写库 */
    'lesson:pick': function (d) {
      const st = S._lp;
      if (!st) return;
      const v = String(d.v || '').trim();
      st.multi = Array.isArray(st.multi) ? st.multi.slice() : [];
      if (!v) st.multi = [];
      else if (st.multi.indexOf(v) >= 0) st.multi = st.multi.filter(function (x) { return x !== v; });
      else st.multi.push(v);
      const box = document.getElementById('lpChips');
      if (box) box.innerHTML = lessonChipsHtml();
      const info = document.getElementById('lpSelInfo');
      if (info) info.innerHTML = lessonSelInfoHtml();
    },
    'lesson:save': function () { return applyLessonList((S._lp && S._lp.multi) || []); },
    'lesson:new': async function (d) {
      const st = S._lp;
      if (!st) return;
      const v = String(d.v || '').trim();
      if (!v) return;
      if (st.unit) {
        const sbj = st.subject || S.defaults.subject;
        const gd = st.grade || S.defaults.grade;
        const cur = Catalog.lessonsOf(sbj, gd, S.defaults.term, S.defaults.version, st.unit);
        if (cur.indexOf(v) < 0) {
          cur.push(v);
          Catalog.setLessons(sbj, gd, S.defaults.term, S.defaults.version, st.unit, cur);
        }
      }
      st.multi = Array.isArray(st.multi) ? st.multi.slice() : [];
      if (st.multi.indexOf(v) < 0) st.multi.push(v);
      const box = document.getElementById('lpChips');
      if (box) box.innerHTML = lessonChipsHtml();
      const info = document.getElementById('lpSelInfo');
      if (info) info.innerHTML = lessonSelInfoHtml();
    },
    'q:lessonSet': async function (d) {
      const q = await DB.get('questions', d.id);
      if (!q) return;
      const us = qUnitsOf(q);
      const unit = us[0] || q.unit || '';
      const idx = us.indexOf(unit);
      const v = (d.v || '').trim();
      const lessons = us.map(function (u, i) { return i === idx ? v : qLessonOf(q, u); });
      const before = await Undo.begin([d.id]);
      await Store.Questions.update(d.id, { lessons: lessons, lesson: idx === 0 ? v : (q.lesson || '') });
      await Undo.end('改课时', before);
      UI.close();
      UI.toast(v ? '课时已改为「' + v + '」（可撤销）' : '已清除课时（可撤销）');
      await render();
    },
    'q:typeSel': async function (d) {
      const q = await DB.get('questions', d.id);
      if (!q) return;
      UI.sheet({
        title: '改题型',
        body: '<p class="muted" style="margin-bottom:8px">当前：' + esc(q.type) + '。点一个就改过去。</p>' +
          '<div class="chips wrapv">' +
          CONFIG.questionTypes.map(function (t) {
            return '<button class="tag' + (q.type === t ? ' active' : '') + '" data-act="q:typeSet" data-id="' + q.id + '" data-v="' + esc(t) + '">' + esc(t) + '</button>';
          }).join('') +
          '</div>'
      });
    },
    'q:typeSet': async function (d) {
      const before = await Undo.begin([d.id]);
      await Store.Questions.update(d.id, { type: d.v });
      await Undo.end('改题型', before);
      UI.close();
      UI.toast('题型已改为「' + d.v + '」');
      await render();
    },
    'q:diffSel': async function (d) {
      const q = await DB.get('questions', d.id);
      if (!q) return;
      UI.sheet({
        title: '改难度',
        body: '<p class="muted" style="margin-bottom:8px">当前：难度 ' + Number(q.difficulty) + '。点一档就改过去。</p>' +
          '<div class="chips wrapv">' +
          [1, 2, 3].map(function (n) {
            return '<button class="tag' + (Number(q.difficulty) === n ? ' active' : '') + '" data-act="q:diffSet" data-id="' + q.id + '" data-v="' + n + '">难度 ' + n + '</button>';
          }).join('') +
          '</div>'
      });
    },
    'q:diffSet': async function (d) {
      const before = await Undo.begin([d.id]);
      await Store.Questions.update(d.id, { difficulty: Number(d.v) });
      await Undo.end('改难度', before);
      UI.close();
      UI.toast('难度已改为 ' + Number(d.v));
      await render();
    },

    'q:point': async function (d) {
      const q = await DB.get('questions', d.id);
      if (!q) return;
      const curNames = qPointsOf(q).map(function (p) { return p.name; })
        .filter(function (n) { return n && n !== '未分类'; });
      const picked = await pickPoints(curNames, q.subject, q.grade);
      if (!picked || !picked.length) return;
      const pts = [];
      for (const e of picked) {
        if (e.id) { pts.push({ id: e.id, name: e.name }); continue; }
        // 按题目所在章节给新考点带上「·第N单元」后缀；v1.63.0 用户新建原样保留不归一
        try {
          const res = await resolveUnitPoint(e.name, (e.units && e.units[0]) || q.unit, q.subject, q.grade, true);
          pts.push({ id: res.point.id, name: res.point.name });
        } catch (err) {
          pts.push({ id: '', name: e.name });
        }
      }
      const patch = {
        points: pts, pointId: pts[0].id, pointName: pts[0].name, needsConfirm: false
      };
      // 新建/勾选考点时所选的单元并入该题的多单元归属（题目同时在各单元题库里可见）
      const unitAdd = [];
      picked.forEach(function (e) { (e.units || []).forEach(function (u) { if (u && unitAdd.indexOf(u) < 0) unitAdd.push(u); }); });
      if (unitAdd.length) {
        const curU = qUnitsOf(q).filter(function (u) { return u && u !== '未归类'; });
        const merged = curU.slice();
        unitAdd.forEach(function (u) { if (merged.indexOf(u) < 0) merged.push(u); });
        patch.units = merged;
        if (!patch.unit && merged.length) patch.unit = merged[0];
        // 新建考点时选了课时：写到对应单元位置（与 units 对齐），已有时课时不覆盖
        const lessonByUnit = {};
        picked.forEach(function (e) { if (e.lesson) (e.units || []).forEach(function (u) { if (u && !lessonByUnit[u]) lessonByUnit[u] = e.lesson; }); });
        if (Object.keys(lessonByUnit).length) {
          const curLessons = qLessonsOf(q);
          patch.lessons = merged.map(function (u, i) {
            return lessonByUnit[u] || curLessons[curU.indexOf(u)] || (i === 0 ? (q.lesson || '') : '');
          });
          patch.lesson = patch.lessons.filter(Boolean)[0] || q.lesson || '';
        }
      }
      const before = await Undo.begin([d.id]);
      await Store.Questions.update(d.id, patch);
      await Store.Points.recount();
      await Undo.end('改考点', before);
      UI.toast('已挂上 ' + pts.length + ' 个考点');
      await render();
    },
    'q:del': async function (d) {
      const ok = await UI.confirm('删除这道题？原图也会一起删除。删错了可以点顶栏 ↶ 撤销。');
      if (!ok) return;
      const card = document.querySelector('.view [data-id="' + d.id + '"]');
      if (card) S._scrollAnchor = Math.max(0, card.getBoundingClientRect().top + window.scrollY);
      const before = await Undo.begin([d.id]);
      await Store.Questions.remove(d.id);
      await Undo.end('删除 1 道题', before);
      delete S.imgUrls[d.id];
      UI.toast('已删除（可点 ↶ 撤销）', 2400);
      await render();
    },
    'q:openPoint': function (d) { navigate('point', { id: d.id }); },
    /* v1.30.0：题卡上的「待确认」标签点一下就算确认（不用进改考点弹层），待确认列表当场消失这张卡 */
    'q:ok': async function (d) {
      const before = await Undo.begin([d.id]);
      await Store.Questions.update(d.id, { needsConfirm: false });
      await Undo.end('确认考点', before);
      UI.toast('已确认这道题的考点', 1600);
      if (S.page === 'bank' && S.bank.status === 'confirm') {
        S.cache.bankQ = (S.cache.bankQ || []).filter(function (q) { return q.id !== d.id; });
        const list = document.getElementById('bankList');
        if (list) { list.innerHTML = bankContentHtml(); return; }
      }
      await render();
    },

    /* ---- 考点 ---- */
    'point:review': function (d) {
      S.params = {};
      navigate('review', { pointId: d.id, auto: true });
    },
    'point:mastery': async function (d) {
      const p = S.cache.point;
      if (!p) return;
      await Store.Mastery.set(p.id, d.v);
      const m = Store.Mastery.LEVELS.find(x => x[0] === d.v);
      UI.toast('已标记：' + (m ? m[1] : d.v));
      await render();
    },
    'point:masternote': async function () {
      const p = S.cache.point;
      if (!p) return;
      const v = await UI.prompt({
        title: '掌握情况备注', rows: 3,
        value: (p.mastery && p.mastery.note) || '',
        placeholder: '如：一半学生忘记 ÷2，需再练变式'
      });
      if (v == null) return;
      await Store.Mastery.set(p.id, Store.Mastery.levelOf(p) || 'part', v);
      await render();
    },
    'point:rename': async function (d) {
      const p0 = S.cache.point;
      if (!p0) return;
      const v = await UI.prompt({ title: '重命名考点', value: p0.name, rows: 2 });
      if (!v || !v.trim()) return;
      const newName = v.trim();
      /* v1.63.0：用户手动改名——只有在库里存在「一字不差的同名考点」时才合并；
         否则按用户输入的新名原样改名，不再因「的/解决问题/别名/相似」自作聪明并入别的考点。 */
      const dup = (await DB.all('points')).find(function (x) {
        return x.id !== p0.id && x.subject === p0.subject && x.grade === p0.grade &&
          String(x.name || '').trim().replace(/\s+/g, '') === newName.replace(/\s+/g, '');
      });
      if (dup) {
        await Store.Points.merge(p0.id, dup.id);
        UI.toast('已并入同名考点「' + dup.name + '」');
        await navigate('point', { id: dup.id });
        return;
      }
      /* v1.64.0：改名后若有「相近但不同名」的考点，先问用户是否并入；
         选是→并入，选否→按新名原样改名（一字不差的同名上面已直接合并）。 */
      const near = await Normalize.findNear(newName, { subject: p0.subject, grade: p0.grade }, p0.id);
      if (near && near.point && (await askPointMerge(near, newName, 'rename'))) {
        await Store.Points.merge(p0.id, near.point.id);
        UI.toast('已并入相近考点「' + near.point.name + '」');
        await navigate('point', { id: near.point.id });
        return;
      }
      const p = (await DB.get('points', p0.id)) || p0;
      const oldUnits = (p.units || []).slice();
      /* v1.34.0：以前只改 points 表，题上存的考点名还是旧的 → 单元题卡里罗列不变。
         现在把引用它的题一起改；名字里写了「·第N单元」的，单元也跟着走。 */
      const sufUnit = pointSuffixUnitOf(newName, p.subject, p.grade);
      if (sufUnit) { p.units = [sufUnit]; p.noUnit = false; }
      p.name = sufUnit ? pointNameWithUnit(newName, sufUnit, p.subject, p.grade) : newName;
      p.norm = Normalize.norm(p.name);
      p.updatedAt = Date.now();
      await DB.put('points', p);
      const nq = await syncPointToQuestions(p, oldUnits);
      UI.toast('已重命名为「' + p.name + '」' + (nq ? '，' + nq + ' 道题同步改名' : ''), 3000);
      S.cache.bankQ = null;
      S.cache.pointsByName = null;
      await render();
    },
    'point:more': async function () {
      const p = S.cache.point;
      const body = '<button class="btn ghost block" data-act="point:merge">合并到其他考点</button>' +
        '<button class="btn ghost block mt8" data-act="point:rename">重命名</button>' +
        '<button class="btn danger-soft block mt8" data-act="point:delete">删除考点及题目</button>' +
        ((p.aliases || []).length ? '<p class="muted mt12">别名：' + esc(p.aliases.join('、')) + '</p>' : '');
      UI.sheet({ title: '考点管理', body: body });
    },
    'point:merge': async function () {
      const p = S.cache.point;
      UI.close();
      const picked = await pickPoint('', p.subject, p.grade);
      if (!picked || picked.id === p.id) return;
      if (!picked.id) { UI.toast('请选择一个已存在的考点'); return; }
      await Store.Points.merge(p.id, picked.id);
      UI.toast('已合并');
      await navigate('point', { id: picked.id });
    },
    'point:delete': async function () {
      const p = S.cache.point;
      UI.close();
      const ok = await UI.confirm('删除考点「' + p.name + '」及其下的 ' + (S.cache.pointList || []).length + ' 道题？');
      if (!ok) return;
      for (const q of (S.cache.pointList || [])) await Store.Questions.remove(q.id);
      await Store.Points.remove(p.id);
      UI.toast('已删除（两端一起删）');
      await navigate('bank');
    },

    /* ---- 复习 ---- */
    'review:subject': function (d) { S.reviewCfg.subject = d.v; saveDefaults(); render(); },
    'review:scope': function (d) { S.reviewCfg.scope = d.v; saveDefaults(); render(); },
    'review:limit': function (d) { S.reviewCfg.limit = +d.v; saveDefaults(); render(); },
    'review:start': function () { startReview(); },
    'review:again': function () { startReview(); },
    'review:reveal': function () { S.review.revealed = true; render(); },
    'review:mark': async function (d) {
      const r = S.review;
      const q = r.queue[r.idx];
      const iv = CONFIG.reviewIntervals;
      if (d.v === 'ok') {
        const box = Math.min((q.box || 0) + 1, iv.length);
        await Store.Questions.update(q.id, {
          status: 'mastered', box: box, reviewCount: (q.reviewCount || 0) + 1,
          lastReviewedAt: Date.now(), nextReviewAt: Date.now() + iv[Math.max(0, box - 1)] * 86400e3
        });
        r.ok++;
      } else {
        await Store.Questions.update(q.id, {
          status: 'todo', box: 0, wrongCount: (q.wrongCount || 0) + 1,
          reviewCount: (q.reviewCount || 0) + 1,
          lastReviewedAt: Date.now(), nextReviewAt: Date.now() + 86400e3
        });
        r.again++;
      }
      nextReview();
    },
    'review:next': function () {
      if (S.review) { S.review.skipped = (S.review.skipped || 0) + 1; }
      nextReview();
    },
    'review:gen': async function () {
      if (!S.review) return;
      const q = S.review.queue[S.review.idx];
      await openGenSheet(q);
    },
    'review:quit': function () {
      S.review = null;
      render();
    },

    /* ---- 复习 · 组卷（按考点/单元筛选 + 锁定题型） ---- */
    'rv:pbuild': async function () {
      const qs = await Store.Questions.list({
        subject: S.defaults.subject, grade: S.defaults.grade, status: '全部'
      });
      S._pbuildQs = qs;
      if (!S._pbuild) S._pbuild = { mode: 'point', sel: {}, types: {}, per: 5 };
      pbuildSheet();
    },
    'rv:pbMode': function (d) {
      if (!S._pbuild) return;
      S._pbuild.mode = d.v;
      S._pbuild.sel = {};
      pbuildSheet();
    },
    'rv:pbSel': function (d) {
      if (!S._pbuild) return;
      if (S._pbuild.sel[d.v]) delete S._pbuild.sel[d.v];
      else S._pbuild.sel[d.v] = 1;
      pbuildSheet();
    },
    'rv:pbT': function (d) {
      if (!S._pbuild) return;
      if (S._pbuild.types[d.v]) delete S._pbuild.types[d.v];
      else S._pbuild.types[d.v] = 1;
      pbuildSheet();
    },
    'rv:pbCancel': function () { S._pbuild = null; UI.close(); },
    'rv:pbAuto': function () {
      const st = S._pbuild;
      if (!st) return;
      const perEl = document.getElementById('rvPer');
      st.per = Math.max(1, Math.min(30, parseInt(perEl && perEl.value, 10) || 5));
      const selNames = Object.keys(st.sel);
      if (!selNames.length) { UI.toast('先选' + (st.mode === 'point' ? '考点' : '单元')); return; }
      const types = Object.keys(st.types);
      if (!types.length) { UI.toast('先勾选要锁定的题型'); return; }
      const pool = (S._pbuildQs || []).filter(function (q) {
        return st.mode === 'point'
          ? qPointsOf(q).some(p => st.sel[p.name])
          : qUnitsOf(q).some(u => st.sel[u]);
      });
      const ids = [];
      types.forEach(function (t) {
        const list = pool.filter(q => (q.type || '应用题') === t);
        for (let i = list.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const tmp = list[i]; list[i] = list[j]; list[j] = tmp;
        }
        list.slice(0, st.per).forEach(q => ids.push(q.id));
      });
      if (!ids.length) { UI.toast('选的范围里没有匹配题型的题目'); return; }
      Paper.setIds(ids);
      S.paperTitle = selNames.slice(0, 2).join('、') + (selNames.length > 2 ? '等' : '') +
        (st.mode === 'point' ? ' 考点练习' : ' 单元练习');
      S._pbuild = null;
      UI.close();
      UI.toast('已组卷：' + ids.length + ' 题进试卷篮，可调整顺序后保存 / 打印');
      navigate('paper');
    },
    'rv:pbManual': function () {
      const st = S._pbuild;
      if (!st) return;
      const selNames = Object.keys(st.sel);
      if (!selNames.length) { UI.toast('先选' + (st.mode === 'point' ? '考点' : '单元')); return; }
      const b = S.bank;
      b.keyword = ''; b.status = '全部'; b.type = '全部'; b.difficulty = '';
      b.unit = ''; b.point = '';
      if (st.mode === 'point') { b.multiPoint = selNames; b.multiUnit = []; }
      else { b.multiUnit = selNames; b.multiPoint = []; }
      S.batch.on = true; S.batch.set = {};
      S._pbuild = null;
      UI.close();
      navigate('bank');
      UI.toast('已按范围过滤题库并进入批量模式：勾题后点「入组卷」', 3000);
    },

    /* ---- 设置 ---- */
    'settings:save': async function () {
      const provider = document.querySelector('[data-change="settings:provider"]').value;
      const proxy = document.getElementById('cfgProxy');
      CONFIG.ocr.provider = provider;
      if (proxy) CONFIG.ocr.proxyUrl = proxy.value.trim();
      CONFIG.llm.enabled = document.getElementById('cfgLlmEnabled').checked;
      CONFIG.llm.baseUrl = document.getElementById('cfgBaseUrl').value.trim() || CONFIG.llm.baseUrl;
      CONFIG.llm.model = document.getElementById('cfgModel').value.trim() || CONFIG.llm.model;
      CONFIG.llm.apiKey = document.getElementById('cfgApiKey').value.trim();
      S.defaults.subject = document.getElementById('defSubject').value;
      S.defaults.grade = document.getElementById('defGrade').value;
      saveDefaults();
      localStorage.setItem('tiku.config', JSON.stringify({
        ocr: { provider: CONFIG.ocr.provider, proxyUrl: CONFIG.ocr.proxyUrl },
        llm: CONFIG.llm
      }));
      UI.toast('配置已保存');
      await render();
    },
    'settings:test': async function () {
      UI.toast('正在测试…');
      try {
        await AI.testConnect();
        UI.toast('连接成功 ✓');
      } catch (e) {
        UI.toast('连接失败：' + e.message, 3000);
      }
    },

    /* ---- 组卷 ---- */
    'paper:up': async function (d) {
      const ids = Paper.ids(), i = ids.indexOf(d.id);
      if (i > 0) { Paper.setIds(ids.slice(0, i - 1).concat([ids[i], ids[i - 1]], ids.slice(i + 1))); }
      PAGES.paper.load(S.params); render();
    },
    'paper:down': async function (d) {
      const ids = Paper.ids(), i = ids.indexOf(d.id);
      if (i >= 0 && i < ids.length - 1) {
        const next = ids.slice();
        next[i] = next[i + 1]; next[i + 1] = ids[i];
        Paper.setIds(next);
      }
      PAGES.paper.load(S.params); render();
    },
    'paper:del': async function (d) {
      Paper.toggle(d.id);
      PAGES.paper.load(S.params); render();
    },
    'paper:clear': async function () {
      const ok = await UI.confirm('清空试卷篮？');
      if (!ok) return;
      Paper.clear();
      PAGES.paper.load(S.params); render();
    },
    'paper:save': async function () {
      const el = document.getElementById('paperTitle');
      const title = (el && el.value.trim()) || '单元练习';
      S.paperTitle = title;
      await Store.Papers.save({ title: title, questionIds: Paper.ids() });
      UI.toast('试卷已保存');
      PAGES.paper.load(S.params); render();
    },
    'paper:preview': function () {
      const el = document.getElementById('paperTitle');
      S.paperTitle = (el && el.value.trim()) || '单元练习';
      S._pv = null;
      navigate('paperView', {});
    },
    'paper:view': async function (d) {
      S._pv = null;
      navigate('paperView', { id: d.id });
    },
    'paper:delSaved': async function (d) {
      const ok = await UI.confirm('删除这份保存的试卷？');
      if (!ok) return;
      await Store.Papers.remove(d.id);
      PAGES.paper.load(S.params); render();
    },
    'paper:answer': function () {
      if (S._pv) S._pv.ans = !S._pv.ans;
      render();
    },
    'paper:print': function () { window.print(); },

    /* ---- 教材切换 ---- */
    'book:switch': function () {
      const def = S.defaults;
      S._bookTerm = def.term;
      UI.sheet({
        title: '当前教材',
        body: '<div class="row" style="gap:8px">' +
            '<select class="select" id="bookSubject" style="flex:1">' +
              CONFIG.subjects.map(x => '<option' + (def.subject === x ? ' selected' : '') + '>' + x + '</option>').join('') +
            '</select>' +
            '<select class="select" id="bookGrade" style="flex:1">' +
              CONFIG.grades.map(x => '<option' + (def.grade === x ? ' selected' : '') + '>' + x + '</option>').join('') +
            '</select>' +
          '</div>' +
          '<div class="field mt12"><label>学期</label><div class="chips" style="padding-bottom:0">' +
            ['上册', '下册'].map(t => '<button class="tag' + (S._bookTerm === t ? ' active' : '') + '" data-act="book:term" data-v="' + t + '">' + t + '</button>').join('') +
          '</div></div>' +
          '<div class="field"><label>教材版本</label>' +
            '<select class="select" id="bookVersion">' +
              Catalog.versions.map(v => '<option' + (def.version === v ? ' selected' : '') + '>' + v + '</option>').join('') +
            '</select></div>' +
          '<p class="muted">目录按此生成；其他版本可用「我的 → 教材目录」自定义编辑。</p>' +
          '<button class="btn primary block" data-act="book:save">确定</button>'
      });
    },
    'book:term': function (d) {
      S._bookTerm = d.v;
      ACTIONS['book:switch']();
    },
    'book:save': function () {
      S.defaults.subject = document.getElementById('bookSubject').value;
      S.defaults.grade = document.getElementById('bookGrade').value;
      S.defaults.term = S._bookTerm || '上册';
      S.defaults.version = document.getElementById('bookVersion').value;
      saveDefaults();
      UI.close();
      UI.toast('已切换教材');
      render();
    },

    /* ---- 教材目录编辑 ---- */
    'settings:catsave': function () {
      const cv = S._catVersion || S.defaults.version;
      const t = document.getElementById('catText');
      Catalog.setCustom(S.defaults.subject, S.defaults.grade, S.defaults.term, cv, Catalog.fromText(t ? t.value : ''));
      S._catVersion = null;
      UI.toast('目录已保存');
      render();
    },
    'settings:catreset': function () {
      const cv = S._catVersion || S.defaults.version;
      Catalog.setCustom(S.defaults.subject, S.defaults.grade, S.defaults.term, cv, []);
      S._catVersion = null;
      UI.toast('已恢复默认目录');
      render();
    },

    /* ---- 每单元的课时（编辑 + 保存后自动归类） ---- */
    /* ---- 练习类型管理（我的 → 练习类型） ---- */
    'ptype:mgr': function () { ptypeMgrSheet(); },
    'ptype:add': function () {
      const el = document.getElementById('ptypeNew');
      const name = el ? el.value.trim() : '';
      if (!name) { UI.toast('先输入类型名'); return; }
      const list = PracticeTypes.list();
      if (list.indexOf(name) >= 0) { UI.toast('已经有这个类型了'); return; }
      PracticeTypes.save(list.concat([name]));
      UI.toast('已添加「' + name + '」');
      ptypeMgrSheet();
    },
    'ptype:rename': async function (d) {
      const old = d.v || '';
      const v = await UI.prompt({ title: '给「' + old + '」改个名', value: old, rows: 1 });
      const name = (v || '').trim();
      if (!name || name === old) return;
      const list = PracticeTypes.list().map(function (t) { return t === old ? name : t; });
      PracticeTypes.save(list);
      // 已标这个类型的题一起改，筛选不会断
      const qs = (await DB.all('questions')).filter(function (q) { return (q.practiceType || '') === old; });
      for (const q of qs) await DB.put('questions', Object.assign(q, { practiceType: name, updatedAt: Date.now() }));
      UI.toast('已改名，' + qs.length + ' 道题同步', 2600);
      ptypeMgrSheet();
    },
    'ptype:del': async function (d) {
      const old = d.v || '';
      const n = (await DB.all('questions')).filter(function (q) { return (q.practiceType || '') === old; }).length;
      const ok = await UI.confirm('从练习类型里删掉「' + old + '」？' + (n ? '（已标这个类型的 ' + n + ' 道题保留原类型，筛选题库时仍能看到）' : ''));
      if (!ok) return;
      PracticeTypes.save(PracticeTypes.list().filter(function (t) { return t !== old; }));
      UI.toast('已删除「' + old + '」');
      ptypeMgrSheet();
    },
    'ptype:reset': async function () {
      const ok = await UI.confirm('恢复成默认 5 个练习类型？（自己加的类型会没有，已录题目不受影响）');
      if (!ok) return;
      PracticeTypes.reset();
      ptypeMgrSheet();
    },

    'settings:lessonsEdit': function (d) { lessonEditSheet(d.unit); },
    'lesson:add': function () {
      const inp = document.getElementById('lessonNew');
      const name = inp ? inp.value.trim() : '';
      const box = document.getElementById('lessonRows');
      if (!box) return;
      if (!name) { UI.toast('先输入课时名'); return; }
      const has = Array.prototype.slice.call(box.querySelectorAll('[data-les]')).some(function (r) { return r.dataset.les === name; });
      if (has) { UI.toast('已经有这个课时了'); return; }
      const i = box.querySelectorAll('[data-les]').length;
      const tmp = document.createElement('div');
      tmp.innerHTML = lessonRowHtml(name, i);
      box.appendChild(tmp.firstElementChild);
      lessonRenumber(box);
      if (inp) { inp.value = ''; inp.focus(); }
    },
    'lesson:del': function (d, el) {
      const row = el && el.closest ? el.closest('[data-les]') : null;
      if (!row) return;
      const box = document.getElementById('lessonRows');
      row.remove();
      lessonRenumber(box);
    },
    'lesson:bulk': function (d) { lessonBulkSheet(d.unit); },
    'lesson:back': function (d) { lessonEditSheet(d.unit); },
    'settings:lessonsSave': async function (d) {
      const cv2 = S._catVersion || S.defaults.version;
      Catalog.setLessons(S.defaults.subject, S.defaults.grade, S.defaults.term, cv2, d.unit, lessonNamesFromSheet());
      UI.close();
      try {
        const r = await autoAssignLessons(S.defaults.subject, S.defaults.grade);
        UI.toast(r.assigned
          ? '已按考点自动归类 ' + r.assigned + ' 道题' + (r.pending ? '，' + r.pending + ' 道判断不出，可去题库「分配课时」' : '')
          : (r.pending ? r.pending + ' 道题判断不出课时，可去题库该单元卡「分配课时」批量归' : '没有需要归类的题'), 3400);
      } catch (e) {
        UI.toast('自动归类失败：' + (e.message || e), 2800);
      }
      render();
    },

    /* ---- 数据 ---- */
    'data:seed': async function () { await seedDemo(); },
    'data:export': async function () { await exportSheet(); },
    'data:doExport': async function (d) {
      const st = S._exp;
      if (!st) { UI.toast('请重新打开导出'); return; }
      let out;
      const now = new Date().toISOString();
      if (d.mode === 'inc' && st.last) {
        const qs = st.data.questions.filter(function (q) { return (q.createdAt || 0) > st.last; });
        const need = {};
        qs.forEach(function (q) {
          (q.points || []).forEach(function (p) { if (p && p.id) need[p.id] = 1; });
          if (q.pointId) need[q.pointId] = 1;
        });
        out = { app: '题点', version: 2, exportedAt: now, exportMode: '新增',
          questions: qs, points: st.data.points.filter(function (p) { return need[p.id]; }), papers: [],
          draft: draftForExport(true) };
      } else {
        out = { app: '题点', version: 2, exportedAt: now, exportMode: '全部',
          questions: st.data.questions, points: st.data.points, papers: st.data.papers,
          draft: draftForExport(false) };
      }
      localStorage.setItem('tiku.lastExportAt', String(Date.now()));
      Util.download('tiku-backup-' + Util.fmtDate(Date.now()) + '-' + out.exportMode + '.json', JSON.stringify(out, null, 2));
      UI.close();
      UI.toast('已导出 ' + out.questions.length + ' 题（' + out.exportMode + '）');
    },
    'data:syncUp': async function () {
      const ok = await UI.confirm('把本机全部数据备份到电脑？（会覆盖电脑上的上次备份）');
      if (!ok) return;
      try {
        const data = await Store.exportAll();
        const r = await fetch('/api/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        });
        const j = await r.json();
        if (j.error) throw new Error(j.error);
        UI.toast('已备份到电脑（' + j.questions + ' 题）');
      } catch (e) {
        throw new Error(e.message.indexOf('fetch') >= 0
          ? '连不上电脑服务：请确认与电脑同一 Wi-Fi 且电脑上的服务在运行'
          : e.message);
      }
    },
    'data:syncDown': async function () {
      let meta;
      try {
        meta = await (await fetch('/api/sync')).json();
      } catch (e) {
        throw new Error('连不上电脑服务：请确认与电脑同一 Wi-Fi 且电脑上的服务在运行');
      }
      if (meta.error) throw new Error(meta.error);
      if (!meta.exists) { UI.toast('电脑上还没有备份，先在任一设备点「备份本机数据到电脑」'); return; }
      const when = String(meta.savedAt || '').replace('T', ' ').slice(0, 16);
      const data = await (await fetch('/api/sync?full=1')).json();
      const chk = await importCheck(data, '电脑备份（' + when + '）');
      if (!chk) return;
      const res = await Store.importAll(data, { force: chk.force });
      UI.toast('已合并 ' + res.questions + ' 题（新增 ' + res.added + '、更新 ' + res.updated +
        (res.skipped ? '、保留本机 ' + res.skipped : '') + '）');
      await render();
    },
    'data:import': function () {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.onchange = async function () {
        const f = input.files[0];
        if (!f) return;
        try {
          const text = await f.text();
          const parsed = JSON.parse(text);
          const chk = await importCheck(parsed, 'JSON 备份');
          if (!chk) return;
          const res = await Store.importAll(parsed, { force: chk.force });
          const dn = mergeImportedDraft(parsed.draft);
          UI.toast('导入 ' + res.questions + ' 题（新增 ' + res.added + '、更新 ' + res.updated +
            (res.skipped ? '、保留本机 ' + res.skipped : '') + '）' +
            (dn ? '；草稿并入 ' + dn + ' 道（回首页继续编辑）' : ''), 3800);
          await render();
        } catch (e) {
          UI.toast('导入失败：' + e.message, 2600);
        }
      };
      input.click();
    },
    /* ---- v1.56.0 教室消息：手机 ⇄ 教室桌面 ---- */
    'room:open': async function () {
      const fab = document.getElementById('roomFab');
      if (fab && fab.dataset.suppressClick) return; // 拖动小球后不误开弹层
      if (window.CloudSync && syncReady()) { await roomPull(true); }
      roomSheet();
    },
    'room:send': async function () {
      const el = document.getElementById('roomText');
      const text = ((el && el.value) || '').trim();
      if (!text) { UI.toast('先写点内容再发'); return; }
      roomAdd(roomNew('text', text));
      if (el) el.value = '';
      UI.toast('已发送，正在上传云端…');
      roomSheet();
    },
    'room:ack': async function (d) {
      roomAdd(roomNew('ack', '', d.id));
      if (S.room.replyingTo === d.id) { S.room.replyingTo = ''; S.room.replyDraft = ''; }
      roomSheet();
      UI.toast('已确认收到，反馈已发到老师手机');
    },
    'room:reply': function (d) {
      S.room.replyingTo = d.id;
      const m = (S.room.msgs || []).find(function (x) { return x && x.id === d.id; });
      S.room.replyDraft = '';
      roomSheet();
    },
    'room:replyCancel': function () {
      const t = document.getElementById('roomReplyText');
      if (t) S.room.replyDraft = t.value;
      S.room.replyingTo = '';
      roomSheet();
    },
    'room:replySend': function (d) {
      const t = document.getElementById('roomReplyText');
      const v = ((t && t.value) || '').trim();
      if (!v) { UI.toast('先写点回复内容'); return; }
      roomAdd(roomNew('reply', v, d.id));
      S.room.replyingTo = ''; S.room.replyDraft = '';
      roomSheet();
      UI.toast('回复已发出，老师手机上能看到');
    },
    'room:view': function () {
      S.room.view = (S.room.view === 'records') ? 'main' : 'records';
      S.room.recordLimit = ROOM_RECORD_PAGE;
      roomSheet();
    },
    'room:more': function () { S.room.recordLimit = (S.room.recordLimit || 3) + ROOM_RECORD_PAGE; roomSheet(); },
    'room:del': function (d) { roomDel(d.id, false); },
    'room:delSync': function (d) { roomDel(d.id, true); },
    // 取消定时必须写同步墓碑：否则云端还留着这条，到点又转正发给学生
    'room:schedCancel': function (d) { roomDel(d.id, true); },
    'room:schedOpen': function () {
      const t = Date.now() + 30 * 60 * 1000;
      const d = new Date(t);
      const iso = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') +
        'T' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      UI.sheet({
        title: '定时消息',
        body: '<p class="muted" style="margin-bottom:10px">写好内容和发送时间，到点自动发到教室；未到点学生看不到，也不计未读。</p>' +
          '<div class="field"><label>消息内容</label><textarea class="textarea" id="roomSchedText" rows="3" placeholder="如：2 点整开始讲评"></textarea></div>' +
          '<div class="field mt8"><label>发送时间</label><input class="input" type="datetime-local" id="roomAt" value="' + iso + '"></div>' +
          '<div class="row mt12" style="gap:8px"><button class="btn ghost grow" data-act="room:schedCancelForm">取消</button>' +
          '<button class="btn primary grow" data-act="room:schedSave">⏰ 设定发送</button></div>'
      });
    },
    'room:schedCancelForm': function () { roomSheet(); },
    'room:schedSave': function () {
      const text = ((document.getElementById('roomSchedText') || {}).value || '').trim();
      const at = ((document.getElementById('roomAt') || {}).value || '');
      if (!text) { UI.toast('先写消息内容'); return; }
      const ts = Date.parse(at);
      if (!ts || ts <= Date.now()) { UI.toast('时间要选在现在之后'); return; }
      roomAdd(roomNew('text', text, '', { scheduled: true, sendAt: ts }));
      roomSheet();
      UI.toast('已设定：' + new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' 自动发送');
    },
    'room:autostart': async function () {
      let b;
      try { b = await UI.confirm('希沃一体机免键盘安装：\n\n1) 点「确定」下载启动脚本；\n2) 在下载列表里点两下（双击）这个脚本；\n3) 它会自动把自己放进开机启动，并用 Edge 打开一个桌面球小窗口（可用手指拖到任意位置，平时是小圆点，有消息才放大闪红光）。\n\n不用 Win+R，也不用手动找文件夹，不会再开 Chrome。若 Windows 问「是否运行」，选「仍要运行」。'); } catch (e) { return; }
      if (!b) return;
      const url = location.origin + location.pathname + '?room=1&dock=1';
      const blob = new Blob([roomAutostartVbs(url)], { type: 'text/plain;charset=windows-1252' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = '教室消息球-点两下自动安装.vbs';
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      UI.toast('脚本已下载：在下载列表点两下它，自动装好开机自启', 4500);
    },
    /* 备用：WSH 被学校策略禁用时，至少让用户不用 Win+R 也能找到启动文件夹 */
    'room:copyStartup': async function () {
      const text = 'shell:startup';
      let done = false;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          done = true;
        }
      } catch (e) {}
      if (!done) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { done = document.execCommand('copy'); } catch (e) {}
        ta.remove();
      }
      UI.toast(done
        ? '已复制 shell:startup：打开文件资源管理器，在地址栏粘贴即可，不用 Win+R'
        : '复制失败：记下 shell:startup，在文件资源管理器地址栏输入', 4200);
    },
    'room:refresh': async function () {
      if (!syncReady()) { UI.toast('要用 WorkBuddy 线上链接才能收发云端消息', 3200); return; }
      const n = await roomPull(true);
      roomSheet();
      UI.toast(n > 0 ? '拉到 ' + n + ' 条新消息' : '已是最新消息');
    },
    /* ---- 自动同步（云端文字快照） ---- */
    'sync:now': async function () {
      if (!syncReady()) {
        UI.toast('自动同步要用 WorkBuddy 链接打开题库（见本页提示）', 3200);
        return;
      }
      UI.toast('同步中…');
      const pushed = await syncPushNow();
      const n = await syncPullNow(true);
      await render();
      if (!pushed) UI.toast('上传没成功：' + (S.syncMsg || S.syncErr || '未知原因') + '（到「我的」看通道/上次上传）', 5000);
      else UI.toast(n ? '已上传，并从云端合并 ' + n + ' 处改动' : '已上传，云端没有别的设备的新改动', 3000);
    },
    /* 同步自检：把「卡在哪一步」直接摊开给老师看（手机上传不上去时用） */
    'sync:diag': async function () {
      if (!window.CloudSync || !window.CloudSync.diag) { UI.toast('同步组件没加载'); return; }
      UI.toast('自检中…');
      const r = await window.CloudSync.diag();
      const icon = function (ok) { return ok ? '✓' : '✗'; };
      const text = '【题点题库 · 同步自检】\n' + r.steps.map(function (s) {
        return icon(s.ok) + ' ' + s.name + '：' + s.detail;
      }).join('\n') +
        '\n设备：' + (window.CloudSync.deviceName() || '') + '（' + window.CloudSync.deviceId() + '）' +
        '\n上次上传：' + ((window.CloudSync.status && window.CloudSync.status.lastPush)
          ? new Date(window.CloudSync.status.lastPush).toLocaleString('zh-CN') : '从没成功过') +
        '\nUA：' + r.ua;
      UI.sheet({
        title: r.ok ? '同步自检：通路正常' : '同步自检：卡住了',
        body: '<pre class="small" style="white-space:pre-wrap;word-break:break-all;line-height:1.85;margin:0 0 10px">' + esc(text) + '</pre>' +
          (r.ok ? '' : '<p class="muted small" style="margin-bottom:10px">把上面这段「复制」发给老师/技术，就能定位是哪一步被拦。</p>') +
          '<button class="btn ghost block" data-act="sync:diagCopy">复制这段自检结果</button>'
      });
      S._diagText = text;
    },
    'sync:diagCopy': async function () {
      const ok = await copyText(S._diagText || '');
      UI.toast(ok ? '已复制，可以直接粘贴发送' : '复制失败，请长按选中上面的文字复制');
    },
    /* 云端各设备：一眼看出「手机到底传上来没有」 */
    'sync:devices': async function () {
      if (!syncReady()) { UI.toast('要从线上链接打开才能读云端（见上方说明）', 3600); return; }
      UI.toast('读取云端…');
      let rows;
      try { rows = await window.CloudSync.pull(); }
      catch (e) { UI.toast('读取失败：' + (e.message || e), 4200); return; }
      const me = window.CloudSync.deviceId();
      const list = (rows || []).map(function (r) {
        const p = r.payload || {};
        const qs = p.questions || [];
        return { name: r.device_name || '未命名', id: r.device || '', q: qs.length, img: Number(p.imageCount) || 0,
          at: r.updated_at || 0, mine: r.device === me };
      }).sort(function (a, b) { return b.at - a.at; });
      const body = '<p class="muted" style="margin-bottom:8px">云端每台设备一行（只存文字，配图数由各设备上报）。题数为 0 说明那台没传过题。</p>' +
        (list.length ? list.map(function (r) {
          return '<div class="row between" style="padding:9px 2px;border-bottom:0.5px solid var(--line);align-items:center;gap:8px">' +
            '<span style="font-size:14px;font-weight:600">' + esc(r.name) + (r.mine ? '<span class="muted" style="font-weight:400;font-size:12px">（这台）</span>' : '') + '</span>' +
            '<span class="muted" style="font-size:12.5px">' + r.q + ' 题 · ' + r.img + ' 张图 · ' +
            (r.at ? esc(new Date(r.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })) : '—') + '</span></div>';
        }).join('') : '<div class="empty small" style="padding:14px">云端还没有任何设备记录</div>') +
        '<p class="muted mt12">手机看不到自己/题数是 0：在手机上打开同一个线上链接 → 我的 → 看「上次上传」；传不上去时这里会写原因（多半是被微信内置浏览器拦了，换 Safari / Chrome 打开）。</p>';
      UI.sheet({ title: '云端各设备', body: body });
    },
    'sync:rename': function () {
      const el = document.getElementById('syncDevName');
      if (!el) return;
      if (window.CloudSync) window.CloudSync.setDeviceName(el.value);
      UI.toast('设备名已保存（下次上传生效）');
      render();
    },

    /* ---- 数据码同步 ---- */
    'dcode:gen': function () { dcodeGenSheet(); },
    'dcode:opt': function (d) {
      const st = S._dc;
      if (!st) return;
      if (d.k === 'days') st.days = parseInt(d.v, 10) || 0;
      else st.withImg = d.v === '1';
      st.code = '';
      sheetRedraw(function () { dcodeGenDraw(); });
    },
    'dcode:make': async function () {
      const st = S._dc;
      if (!st) return;
      const all = await DB.all('questions');
      const cut = st.days ? Date.now() - st.days * 86400000 : 0;
      const picked = cut ? all.filter(function (q) { return (q.createdAt || 0) >= cut; }) : all.slice();
      if (!picked.length) { UI.toast('这个范围里没有题目'); return; }
      const need = {};
      picked.forEach(function (q) {
        (q.points || []).forEach(function (p) { if (p && p.id) need[p.id] = 1; });
        if (q.pointId) need[q.pointId] = 1;
      });
      const points = (await DB.all('points')).filter(function (p) { return need[p.id]; });
      let imgs = 0;
      const questions = picked.map(function (q) {
        imgs += (q.images || []).length;
        return st.withImg ? q : Object.assign({}, q, { images: [] });
      });
      const papers = st.days ? [] : (await DB.all('papers'));
      const code = dcodeEncode({ app: '题点', version: 2, exportedAt: new Date().toISOString(), questions: questions, points: points, papers: papers, draft: draftForExport(true) });
      st.code = code;
      st.n = questions.length;
      st.imgs = st.withImg ? imgs : 0;
      dcodeGenDraw();
    },
    'dcode:copy': async function () {
      const el = document.getElementById('dcodeOut');
      if (!el) return;
      await copyText(el.value);
      UI.toast('已复制，去微信发给另一台设备', 3000);
    },
    'dcode:import': function () { dcodeImportSheet(); },
    'dcode:doImport': async function () {
      const ta = document.getElementById('dcodeIn');
      if (!ta) return;
      let data;
      try { data = dcodeDecode(ta.value); }
      catch (e) { UI.toast(e.message, 3200); return; }
      let chk;
      try { chk = await importCheck(data, '数据码'); } catch (e) { UI.toast(e.message || '检查导入包失败', 3000); return; }
      if (!chk) return;
      let res;
      try {
        res = await Store.importAll(data, { force: chk.force });
      } catch (e) { UI.toast('导入失败：' + (e.message || e), 3000); return; }
      const dn = mergeImportedDraft(data.draft);
      UI.close();
      UI.toast('已合并：新增 ' + res.added + ' 题、更新 ' + res.updated + ' 题' +
        (res.skipped ? '，保留本机版本 ' + res.skipped + ' 题' : '') +
        (dn ? '；草稿并入 ' + dn + ' 道（回首页继续编辑）' : ''), 3800);
      await render();
    },

    'data:clear': async function () {
      const ok = await UI.confirm('清空所有题目和考点？此操作不可恢复，建议先导出备份。');
      if (!ok) return;
      await DB.clear('questions');
      await DB.clear('points');
      await DB.clear('assets');
      localStorage.setItem('tiku.cleared', '1');
      UI.toast('已清空');
      await navigate('home');
    }
  };

  /* 复习推进 */
  async function prepareReview(pointId) {
    const cfg = S.reviewCfg;
    const status = cfg.scope === 'all' ? '全部' : 'todo';
    let qs = await Store.Questions.draw({
      subject: cfg.subject, status: status, limit: cfg.limit, pointId: pointId || ''
    });
    if (cfg.scope === 'wrong') qs = qs.filter(q => (q.wrongCount || 0) > 0 || q.status !== 'mastered');
    // 薄弱考点：老师标过「部分掌握 / 未掌握」的考点优先
    if (cfg.scope === 'weak') {
      const weakIds = (await DB.all('points'))
        .filter(p => p.mastery && p.mastery.level && p.mastery.level !== 'good')
        .map(p => p.id);
      qs = qs.filter(q => weakIds.indexOf(q.pointId) >= 0);
    }
    if (!qs.length) { UI.toast('这个范围里还没有题目'); return false; }
    S.review = { queue: qs, idx: 0, revealed: false, ok: 0, again: 0, done: false, started: true };
    return true;
  }

  async function startReview(pointId) {
    const ok = await prepareReview(pointId);
    if (ok) await render();
  }

  function nextReview() {
    const r = S.review;
    r.idx++;
    r.revealed = false;
    if (r.idx >= r.queue.length) r.done = true;
    render();
  }

  /* =========================================================
   * 事件绑定
   * ======================================================= */
  document.addEventListener('click', function (e) {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    const fn = ACTIONS[act];
    if (!fn) return;
    e.preventDefault();
    try {
      const r = fn(el.dataset, el, e);
      if (r && r.catch) r.catch(function (err) { console.error(err); UI.toast(err.message || '操作失败', 2400); });
    } catch (err) {
      console.error(err);
      UI.toast(err.message || '操作失败');
    }
  });

  /* v1.48.0：粘贴撤销 —— 编辑弹窗里往式子/答案框粘贴前，先把粘贴前的内容记进撤销栈 */
  document.addEventListener('paste', function (e) {
    const t = e.target;
    if (t && (t.id === 'dcEq' || t.id === 'dcAnsv')) {
      S._dcPasteUndo = S._dcPasteUndo || [];
      S._dcPasteUndo.push({ id: t.id, v: t.value });
      if (S._dcPasteUndo.length > 20) S._dcPasteUndo.shift();
    }
  });

  /* 数学键盘：记住最后聚焦的输入框（面板开着时切框，符号就打到新框里） */
  document.addEventListener('focusin', function (e) {
    if (kbTargetOk(e.target)) S.kb.target = e.target;
  });

  /* v1.41.0：横向滑动条（章节 chips、扫码列表等）电脑端也能滚 —— 滚轮横滚 + 按住左键拖动。
     手机触摸滑动本来就能用；电脑端之前只能看不能滚，这里全局兜底：
     从点击处往上找「横向放不下且 overflow-x 为 auto/scroll」的容器来处理。 */
  (function () {
    function findHScroll(el) {
      while (el && el !== document.body) {
        if (el.nodeType === 1) {
          const st = getComputedStyle(el);
          if (el.scrollWidth > el.clientWidth + 4 && /(auto|scroll)/.test(st.overflowX)) return el;
        }
        el = el.parentNode;
      }
      return null;
    }
    /* 鼠标滚轮：在横滚容器上把 deltaY 转成横向滚动（到边缘则放行给页面） */
    document.addEventListener('wheel', function (e) {
      const t = findHScroll(e.target);
      if (!t) return;
      const max = t.scrollWidth - t.clientWidth;
      if (max <= 0) return;
      const before = t.scrollLeft;
      t.scrollLeft += (Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX) || 0;
      if (t.scrollLeft !== before) e.preventDefault();
    }, { passive: false });
    /* 按住拖动：只对鼠标生效，松手时若真拖动过则拦掉误触点击 */
    let drag = null;
    document.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      const t = findHScroll(e.target);
      if (!t) return;
      drag = { el: t, x: e.clientX, left: t.scrollLeft, moved: false };
    });
    document.addEventListener('pointermove', function (e) {
      if (!drag) return;
      if (!(e.buttons & 1)) { drag = null; return; }
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 3) drag.moved = true;
      drag.el.scrollLeft = drag.left - dx;
    });
    function endDrag() {
      if (!drag) return;
      if (drag.moved) {
        drag.el.addEventListener('click', function (ev) { ev.stopPropagation(); ev.preventDefault(); },
          { capture: true, once: true });
      }
      drag = null;
    }
    document.addEventListener('pointerup', endDrag, true);
    document.addEventListener('pointercancel', endDrag, true);
  })();

  /* v1.43.0：配图长按拖动排序 —— 作用于所有 .dimg-reord 容器（题库配图、确认页草稿配图）。
     长按 350ms 进入拖动；拖到哪张图上就实时交换位置；松手按 DOM 顺序保存。
     长按前进过的触摸/鼠标拖动不会触发排序（只算普通点击或滚动），拖动结束的那次 click 被拦掉。 */
  (function () {
    let st = null;   // { item, cont, timer, dragging, x0, y0, moved, pointerId, touch }

    function items(cont) { return Array.prototype.slice.call(cont.querySelectorAll('.dimg-item')); }

    function startDrag(e) {
      st.dragging = true;
      st.item.classList.add('dimg-drag');
      document.body.classList.add('dimg-reording');
      st.item.setPointerCapture && (function () { try { st.item.setPointerCapture(st.pointerId); } catch (err) {} })();
      UI.toast('松手保存顺序', 1200);
      moveDrag(e);
    }

    function moveDrag(e) {
      const cont = st.cont;
      const els = items(cont).filter(function (el) { return el !== st.item; });
      let target = null;
      for (let i = 0; i < els.length; i++) {
        const r = els[i].getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) { target = els[i]; break; }
      }
      if (target) {
        const rs = items(cont);
        const ti = rs.indexOf(target), si = rs.indexOf(st.item);
        if (ti < si) cont.insertBefore(st.item, target);
        else if (ti > si) cont.insertBefore(st.item, target.nextSibling);
      }
    }

    function finish(cancel) {
      if (!st) return;
      clearTimeout(st.timer);
      document.removeEventListener('touchmove', stopTouch, true);
      const cont = st.cont, item = st.item, wasDragging = st.dragging;
      item.classList.remove('dimg-drag');
      document.body.classList.remove('dimg-reording');
      st = null;
      if (!wasDragging) return;
      /* 拖动过的松手：拦掉随后那次 click（不放大图片） */
      document.addEventListener('click', function (ev) { ev.stopPropagation(); ev.preventDefault(); },
        { capture: true, once: true });
      if (cancel) return;
      /* 按 DOM 顺序算出新下标，有变化才保存 */
      const order = items(cont).map(function (el) { return +el.dataset.k; });
      const changed = order.some(function (k, idx) { return k !== idx; });
      if (!changed) return;
      const act = cont.dataset.reord;
      const d = { order: order.join(',') };
      if (cont.dataset.id) d.id = cont.dataset.id;
      if (cont.dataset.i !== undefined) d.i = cont.dataset.i;
      const fn = ACTIONS[act];
      if (fn) { try { const r = fn(d); if (r && r.catch) r.catch(function (err) { UI.toast(err.message || '保存失败'); }); } catch (err) { UI.toast(err.message || '保存失败'); } }
    }

    function stopTouch(e) { if (st && st.dragging) e.preventDefault(); }

    document.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const item = e.target.closest('.dimg-reord .dimg-item');
      if (!item) return;
      if (e.target.closest('.dimg-x')) return;          // 删除按钮照常点
      const cont = item.closest('.dimg-reord');
      if (items(cont).length < 2) return;               // 只有一张不用排
      st = { item: item, cont: cont, x0: e.clientX, y0: e.clientY, pointerId: e.pointerId, dragging: false, timer: null };
      st.timer = setTimeout(function () { if (st) startDrag(e); }, 350);
      document.addEventListener('touchmove', stopTouch, { capture: true, passive: false });
    }, { passive: true });

    document.addEventListener('pointermove', function (e) {
      if (!st) return;
      if (!st.dragging) {
        /* 长按前进过 10px 就当普通手势（滚动/点击），取消计时 */
        if (Math.abs(e.clientX - st.x0) > 10 || Math.abs(e.clientY - st.y0) > 10) { clearTimeout(st.timer); document.removeEventListener('touchmove', stopTouch, true); st = null; }
        return;
      }
      e.preventDefault();
      moveDrag(e);
    }, { passive: false });

    document.addEventListener('pointerup', function (e) { finish(false); }, true);
    document.addEventListener('pointercancel', function (e) { finish(true); }, true);
    /* 手机长按图片会弹系统菜单，拦掉，让长按专门用于排序 */
    document.addEventListener('contextmenu', function (e) {
      if (e.target.closest && e.target.closest('.dimg-reord .dimg-item')) e.preventDefault();
    });
  })();

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', kbKeepVisible);
    window.visualViewport.addEventListener('scroll', kbKeepVisible);
  }

  document.addEventListener('change', function (e) {
    const el = e.target.closest('[data-change]');
    if (!el) return;
    const key = el.dataset.change;
    if (key === 'confirm:subject') {
      S.session.subject = el.value;
      S.drafts.forEach(function (d) { d.point = ''; d.pointId = ''; d.needsConfirm = true; d.aiPending = true; });
      render().then(classifyDrafts);
    } else if (key === 'confirm:grade') {
      S.session.grade = el.value;
      S.drafts.forEach(function (d) { d.point = ''; d.pointId = ''; d.needsConfirm = true; d.aiPending = true; });
      render().then(classifyDrafts);
    } else if (key === 'settings:provider') {
      CONFIG.ocr.provider = el.value;
      render();
    } else if (key === 'settings:catVersion') {
      S._catVersion = el.value;
      render();
    } else if (key === 'settings:llm') {
      CONFIG.llm.enabled = el.checked;
    } else if (key === 'sync:toggle') {
      try {
        if (el.checked) localStorage.setItem('tiku.nosync', '1');
        else localStorage.removeItem('tiku.nosync');
      } catch (e) {}
      S.syncMsg = '';
      S.syncErr = '';
      if (!el.checked) scheduleSyncPush(600);
      UI.toast(el.checked ? '已关闭云同步，不再读写云数据库（改用下方手动同步）' : '已开启云同步', 3000);
      render();
    } else if (key === 'room:desktop') {
      S.room.desktop = el.checked;
      try { if (el.checked) localStorage.setItem('tiku.room.desktop', '1'); else localStorage.removeItem('tiku.room.desktop'); } catch (e) {}
      updateRoomFab();
      UI.toast(el.checked ? '已设为教室桌面：任何页面右下角都有 ✉ 球' : '已取消教室桌面：恢复老师手机端 📢 球');
    }
  });

  /* 隐藏文件输入 */
  document.getElementById('fileCamera').addEventListener('change', async function (e) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) await addFiles(files);
  });
  document.getElementById('fileAlbum').addEventListener('change', async function (e) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length) await addFiles(files);
  });
  document.getElementById('fileDoc').addEventListener('change', async function (e) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    const file = files[0];
    UI.toast('正在解析 ' + file.name + ' …', 4000);
    try {
      const res = DocParse.extractDoc
        ? await DocParse.extractDoc(file)
        : { text: await DocParse.extract(file), images: [] };
      const text = OCR.tidy ? OCR.tidy(res.text) : res.text;
      if (!text.trim()) {
        throw new Error('没有解析出文字。扫描版 PDF（图片型）无法提取文字，请回到首页用拍照录入');
      }
      const s = ensureSession();
      beginNewBatch(s);   // v1.45.0：导入新文件＝新一批，旧草稿各自保留原来的练习信息
      s.images.forEach(im => URL.revokeObjectURL(im.url));
      s.images = [{ id: Util.uid('im'), blob: null, url: '', status: 'done', text: text, pct: 1, docImages: res.images || [] }];
      // 文档里的图片也做红笔答案检测（一般红笔标记的是答案）
      if (res.images && res.images.length && (!CONFIG.ocr.provider || CONFIG.ocr.provider === 'tesseract')) {
        const reds = [];
        for (const src of res.images.slice(0, 8)) {
          const r = await OCR.redAnswer(src);
          if (r && r.found && r.text) reds.push(r.text);
        }
        if (reds.length) s.images[0].redAns = { found: true, text: reds.join('\n') };
      }
      // 答案表（v1.25.2）：不转图片、不集中显示，按题号直接填进各题答案框待核对
      s.docAnsBlocks = (res.answerBlocks && res.answerBlocks.length) ? res.answerBlocks : [];
      if (!s.batchName) s.batchName = file.name.replace(/\.[a-z0-9]+$/i, '');
      buildDrafts();
      // v1.25.1：查重只看题目本身（题干完全一样），不看练习名/文件名
      const keep = await gateDuplicates(S._lastFresh);
      if (!keep) {
        UI.toast('已取消，没有导入（题库里已经是这些题）', 2600);
        clearSession();
        await navigate('home');
        return;
      }
      const imgN = (res.images || []).length;
      const draftImgN = S.drafts.reduce(function (n, d) { return n + (d.images || []).length; }, 0);
      if (res.warn) UI.toast(res.warn, 6000);
      else if (imgN) UI.toast('文件里有 ' + imgN + ' 张图，已配到题目上 ' + draftImgN + ' 张', 3200);
      else if (/\.pdf$/i.test(file.name) && /看图|如图|下图|上图|图形|阴影|图意/.test(text.slice(0, 4000))) {
        UI.toast('这份 PDF 没读到图片（可能是用线条画的图形，或整页扫描）。这类题的图请用「拍照」补一张', 5200);
      }
      s.stage = 'confirm';
      await navigate('confirm');
      await classifyDrafts();
    } catch (err) {
      UI.toast(err.message || '解析失败', 3200);
    }
  });

  /* 每日计算 · 导入文件生成计算题库（#dcCalcFile 是动态渲染的，用委托监听） */
  document.addEventListener('change', async function (e) {
    if (!e.target || e.target.id !== 'dcCalcFile') return;
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    UI.toast('正在解析 ' + file.name + ' …', 4000);
    try {
      const res = DocParse.extractDoc
        ? await DocParse.extractDoc(file)
        : { text: await DocParse.extract(file), images: [] };
      const text = OCR.tidy ? OCR.tidy(res.text) : res.text;
      const r = dcParseCalcText(text);
      if (!r.items.length) {
        UI.toast('没有识别到计算式题（找形如 3.6 + 2.7 =、1/2 + 1/4 = 的式题，文字应用题会自动跳过）', 4000);
        return;
      }
      const grade = S.dcalcPick || (readDcalcCfg() || {}).grade || '';
      r.items.forEach(function (it) { if (grade) it.g = grade; });
      const bank = readCalcBank();
      const seen = {};
      bank.forEach(function (it) { seen[it.q] = 1; });
      let add = 0;
      r.items.forEach(function (it) { if (!seen[it.q]) { bank.push(it); add++; } });
      saveCalcBank(bank);
      S.dcalcUseBank = true;
      UI.toast('已提取 ' + add + ' 道计算题补充' + (grade || '本') + '学段练习（题库共 ' + bank.length + ' 道）', 3600);
      navigate('home');
    } catch (err) {
      UI.toast(err && err.message ? err.message : '解析失败', 3200);
    }
  });

  /* 离开页面时尽量不要丢 OCR worker */
  window.addEventListener('beforeunload', function () { OCR.destroy(); });

  /* 调试钩子（控制台可用：__tiku.S、__tiku.navigate(...) 等） */
  window.__tiku = { S: S, navigate: navigate, UI: UI, ACTIONS: ACTIONS, DB: DB,
    dcodeEncode: dcodeEncode, dcodeDecode: dcodeDecode,
    ensureSession: ensureSession, buildDrafts: buildDrafts, classifyDrafts: classifyDrafts,
    readDraftStore: readDraftStore, readDraftBaks: readDraftBaks, draftsFromStoreData: draftsFromStoreData, storeDraft: storeDraft,   // v1.44.0 草稿追加/找回
    draftMetaOf: draftMetaOf, sessionMeta: sessionMeta, stampDraftMeta: stampDraftMeta, syncCurBatchMeta: syncCurBatchMeta, saveDraftOne: saveDraftOne, beginNewBatch: beginNewBatch,   // v1.45.0 分批练习信息
    splitDraftAt: splitDraftAt,   // v1.50.0 拆分保留原题考点
    seedDemo: seedDemo, Store: Store, resolveUnitPoint: resolveUnitPoint, unitSuffixOf: unitSuffixOf,
    Normalize: Normalize,   // v1.63.0 严格模式新建考点测试
    setPointMergeAsk: setPointMergeAsk,   // v1.64.0 相近考点询问钩子（测试注入）
    dcDaySet: dcDaySet, dcWeightedPool: dcWeightedPool, dcNextMonday: dcNextMonday,
    dcalcBuild: dcalcBuild,   // v1.49.0 自动续期/调整开始日期
    saveDcalcPlanDraft: saveDcalcPlanDraft, readDcalcPlanDraft: readDcalcPlanDraft, clearDcalcPlanDraft: clearDcalcPlanDraft,   // v1.54.0 草稿自动生效/云同步
    render: render,
    dcWorkdayIndex: dcWorkdayIndex, dcDateKey: dcDateKey,
    dcCalcAnswer: dcCalcAnswer, dcParseCalcText: dcParseCalcText, calcKindOf: calcKindOf,
    dcOcrSheet: dcOcrSheet, dcalcPlanBody: dcalcPlanBody,
    dcFmtSec: dcFmtSec, dcTimerSecs: dcTimerSecs, dcTimerDesc: dcTimerDesc,   // v1.38.0 倒计时（时/分/秒 + 暂停/重置/超时）
    dcExtractWeak: dcExtractWeak, dcWeakVaried: dcWeakVaried, dcWeakKind: dcWeakKind,
    dcCollectWeak: dcCollectWeak, readCalcBank: readCalcBank, saveCalcBank: saveCalcBank,
    dcNoteGen: dcNoteGen, dcNoteQs: dcNoteQs, dcEditSheet: dcEditSheet, dcEditApply: dcEditApply,
    dcTrapCount: dcTrapCount, dcTrapGen: dcTrapGen, dcFitGrade: dcFitGrade, dcDiffDesc: dcDiffDesc,
    editDraftImage: editDraftImage, dcStudentHtml: dcStudentHtml,
    dcStuZoomGet: dcStuZoomGet,   // v1.42.0 学生页缩放
    imgGridHtml: imgGridHtml, openImgEditor: openImgEditor, ieRotNow: function () { return IE ? IE.rot : null; },   // v1.43.0 配图排序/构图旋转
    sortPointsAlike: sortPointsAlike, junkPointName: junkPointName, pointUnitIdxOf: pointUnitIdxOf,
    unitFromPointName: unitFromPointName, pointUnitOf: pointUnitOf, pointSuffixUnitOf: pointSuffixUnitOf, unitIdxOf: unitIdxOf,
    pointMgrSheet: pointMgrSheet, pointMgrBase: pointMgrBase, pointMgrRows: pointMgrRows, pmPaintSelection: pmPaintSelection,
    pointGroupUnit: pointGroupUnit, stripUnitSuffix: stripUnitSuffix, pointNameWithUnit: pointNameWithUnit,
    syncPointToQuestions: syncPointToQuestions, setPointsUnit: setPointsUnit,
    setLessonArrayForQuestions: setLessonArrayForQuestions, applyLessonList: applyLessonList, lessonSelInfoHtml: lessonSelInfoHtml,
    isPhoneUi: isPhoneUi, pointPickDraw: pointPickDraw,
    DCALC_TRAPS: DCALC_TRAPS, DCALC_GROUP: DCALC_GROUP, dcKindListHtml: dcKindListHtml,
    dcalcSetupBody: dcalcSetupBody, dcScopeOf: dcScopeOf, dcScopeDefaultKinds: dcScopeDefaultKinds,
    dcKindsSummary: dcKindsSummary, dcWeekNoOf: dcWeekNoOf, dcWeekKeyOf: dcWeekKeyOf,
    poolOrderIdx: poolOrderIdx, poolMarkManual: poolMarkManual, editQImage: editQImage,
    isChoiceType: isChoiceType, choiceToggle: choiceToggle, choiceLettersOf: choiceLettersOf,
    isJudgeType: isJudgeType, judgeNorm: judgeNorm, judgePickHtml: judgePickHtml, judgePickRefresh: judgePickRefresh,   // v1.62.0 判断题 √×
    choicePickHtml: choicePickHtml, kbInsert: kbInsert, kbOpen: kbOpen, kbClose: kbClose,
    dcSolveFixes: dcSolveFixes, dcSameNum: dcSameNum, dcCalcFr: dcCalcFr, dcFrVal: dcFrVal, dcFrEq: dcFrEq,   // v1.48.0 精确复核
    autoAssignLessons: autoAssignLessons, syncCatalogLessons: syncCatalogLessons, pointBaseName: pointBaseName,
    lessonAssignSheet: lessonAssignSheet, lessonEditSheet: lessonEditSheet, lessonNamesFromSheet: lessonNamesFromSheet,
    jpLoad: jpLoad, jpSave: jpSave, jpHas: jpHas, jpCmpSheet: jpCmpSheet, jpCmpBox: jpCmpBox,
    dcOpenDays: dcOpenDays, migrateQuestionTypes: migrateQuestionTypes,
    assignRedAnswers: assignRedAnswers, normCmpText: normCmpText, ppmApplyOrder: ppmApplyOrder,
    qUnitsOf: qUnitsOf, qPointsOf: qPointsOf, qLessonOf: qLessonOf, qLessonsOf: qLessonsOf,
    qLessonListOf: qLessonListOf, draftPointUnit: draftPointUnit, autoFillReviewUnits: autoFillReviewUnits,
    draftLessonsOf: draftLessonsOf, draftHasLesson: draftHasLesson, draftLessonUnits: draftLessonUnits,
    applyReviewLessons: applyReviewLessons, reviewLessonSheet: reviewLessonSheet,
    knownLessonsOf: knownLessonsOf, pickPoints: pickPoints,
    pickUnitsForPointMulti: pickUnitsForPointMulti,   // v1.51.0 取消返回上一步
    lessonUnitOf: lessonUnitOf, lessonUnitOfDraft: lessonUnitOfDraft, lessonChoices: lessonChoices,
    isReviewUnit: isReviewUnit, draftReviewUnits: draftReviewUnits, reviewPickSheet: reviewPickSheet, applyReviewUnits: applyReviewUnits, ptypeApplyOrder: ptypeApplyOrder, PracticeTypes: PracticeTypes,
    PracticeTypes: PracticeTypes,
    syncPushNow: syncPushNow, syncPullNow: syncPullNow, syncReady: syncReady, bootSyncBanner: bootSyncBanner, updateUndoSaveBar: updateUndoSaveBar,
    sanitizeOrphanPointRefs: sanitizeOrphanPointRefs, autoAssignUnitsBySuffix: autoAssignUnitsBySuffix,
    syncCatalogLessons: syncCatalogLessons, isPhoneUi: isPhoneUi,
    buildSyncPayload: buildSyncPayload, applySyncDoc: applySyncDoc, openQTextLight: openQTextLight,
    dupKeyOf: dupKeyOf, dupDraftsOf: dupDraftsOf, gateDuplicates: gateDuplicates,
    applyDocAnswers: applyDocAnswers,
    usedLessonsOf: usedLessonsOf, lessonPickSheet: lessonPickSheet, stripImageMarkers: stripImageMarkers,
    lessonChipsHtml: lessonChipsHtml, sweepLostImages: sweepLostImages,
    Undo: Undo, cnNum: cnNum, unitLabelOf: unitLabelOf, practiceNameOf: practiceNameOf,
    practiceTypeOf: practiceTypeOf, pageNoOf: pageNoOf, matchFilter: matchFilter,
    filterQuestions: filterQuestions, hasFilter: hasFilter, bankFilterSheet: bankFilterSheet,
    qImgsSheet: qImgsSheet, openImgEditor: openImgEditor, closeImgEditor: closeImgEditor,
    imgEditState: function () { return IE ? { rot: IE.rot, flipH: IE.flipH, flipV: IE.flipV, src: IE.src } : null; },
    imgGridHtml: imgGridHtml, openImgLight: openImgLight,
    fileFingerprint: fileFingerprint, textFingerprint: textFingerprint,
    findImport: findImport, noteImport: noteImport, saveQSolution: saveQSolution,
    /* v1.56.0 教室消息 */
    ROOM_CLOUD_KEY: ROOM_CLOUD_KEY, ROOM_LDEL_KEY: ROOM_LDEL_KEY, ROOM_GDEL_KEY: ROOM_GDEL_KEY, ROOM_POLL_MS: ROOM_POLL_MS,
    roomLoad: roomLoad, roomSave: roomSave, roomMerge: roomMerge, roomMergeDels: roomMergeDels,
    roomVisible: roomVisible, roomPrune: roomPrune, roomDue: roomDue, roomDel: roomDel,
    roomPending: roomPending, roomFeedbackNew: roomFeedbackNew, roomNew: roomNew, roomIsStudent: roomIsStudent,
    roomPull: roomPull, roomPush: roomPush, roomAdd: roomAdd, roomSheet: roomSheet,
    updateRoomFab: updateRoomFab, roomStart: roomStart, roomAutostartVbs: roomAutostartVbs };

  /* =========================================================
   * 启动
   * ======================================================= */
  /** v1.9.0：把存量「解答题」统一改名「应用题」（幂等，改完即无） */
  async function migrateQuestionTypes() {
    const all = await DB.all('questions');
    const changed = all.filter(function (q) { return q.type === '解答题'; })
      .map(function (q) { q.type = '应用题'; return q; });
    if (changed.length) await DB.bulkPut('questions', changed);
    return changed.length;
  }

  (async function boot() {
    try {
      await DB.open();
      await Store.Points.recount();
      await migrateQuestionTypes();
      await sanitizeOrphanPointRefs();      // v1.35.0：清掉删掉的考点在题上留的孤儿引用 + 老测试垃圾题
      await autoAssignUnitsBySuffix();      // v1.37.0：没归单元的考点按名字后缀自动归位（可再手动改）
      // v1.31.0 一次性校正：v1.25–v1.30 打开题库就自动配对课时、把 lessons 时间戳顶成 now，
      // 存量的时间戳不可信（会导致另一台设备的真实编辑被当成旧数据忽略）。内容不动，只把时间戳清零重排。
      if (!localStorage.getItem('tiku.stamps.fix31')) {
        try {
          const sk = 'tiku.settings.stamps';
          const s0 = JSON.parse(localStorage.getItem(sk) || '{}');
          s0.lessons = 0;
          localStorage.setItem(sk, JSON.stringify(s0));
          localStorage.setItem('tiku.stamps.fix31', '1');
        } catch (e) {}
      }
      // 不再自动生成示例题；需要例子时在首页点「载入示例（苏教版五上新教材练习）」
    } catch (e) {
      console.error(e);
    }
    // 支持 #bank / #review 等 hash 直达；?dcalc=1 = 学生投屏页（只显示当日题目 + 倒计时）
    try { S.studentMode = new URLSearchParams(location.search).get('dcalc') === '1'; } catch (e) {}
    const initial = (location.hash || '').replace(/^#\/?/, '');
    await navigate(PAGES[initial] ? initial : 'home', {}, true);
    /* v1.56.0：教室消息球（手机 ⇄ 教室桌面），独立于题库同步 */
    try { roomStart(); } catch (e) { console.error('roomStart', e); }

    // 任何写库动作（入库/编辑/删除/导入）都在 2.5 秒后自动上传文字快照
    try { Store.onChange(function () { scheduleSyncPush(); }); } catch (e) {}
    try { Catalog.onChange(function () { scheduleSyncPush(); }); } catch (e) {}
    /* v1.52.0：云端文字同步改为「一打开就拉 + 首屏状态条」，不再干等 2.5 秒。
       云桥现加载要 4~7 秒，以前这段时间页面是空的、又没提示，新教室老师以为没同步上。
       拉取成功后才补传本机数据；拉取失败 4 秒自动重试一次，仍失败留错误条给老师点重试/自检。
       学生投屏页只读不传，绝不把教室浏览器的空本机数据推上云端。 */
    if (syncReady()) {
      bootSyncBanner('loading');
      const finishBootSync = async function (n) {
        if (n) bootSyncBanner('ok');   // v1.52.0：不显示「888 处改动」这种技术数字（首次合并会把每张快照都算上）
        else bootSyncBanner('clear');
        if (!S.studentMode) {
          try { await syncPushNow(true); } catch (e) {}   // 本机有题但云端还没有 → 补传
        }
      };
      (async function () {
        let n = 0, ok = false;
        try {
          n = await syncPullNow(true);
          ok = !!(window.CloudSync.status && window.CloudSync.status.lastPull);
        } catch (e) {}
        if (!ok) {
          setTimeout(async function () {
            try { n = await syncPullNow(true); } catch (e) {}
            if (window.CloudSync.status && window.CloudSync.status.lastPull) finishBootSync(n);
            else bootSyncBanner('err', S.syncErr || '网络连不上云端，请点「立即重试」');
          }, 4000);
          return;
        }
        finishBootSync(n);
      })();
      setInterval(function () { if (!document.hidden) syncPullNow(true); }, 60000);
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden && syncReady()) { syncPullNow(true); syncPushNow(true); }
      });
      window.addEventListener('online', function () { if (syncReady()) syncPushNow(true); });
    }

    /* ---- 长按考点 → 批量操作（合并 / 删除） ----
       单元卡里的考点行按住 550ms 打开「考点管理」（v1.30.0：只列这个单元的考点）并预选该考点；随后的 click 被吞掉不进考点详情 */
    let lpTimer = null;
    document.addEventListener('pointerdown', function (e) {
      const el = e.target && e.target.closest ? e.target.closest('[data-lp="point"]') : null;
      if (!el) return;
      const id = el.dataset.id, name = el.dataset.name, unit = el.dataset.unit || '';
      lpTimer = setTimeout(function () {
        lpTimer = null;
        S._lpFired = true;
        if (navigator.vibrate) try { navigator.vibrate(30); } catch (err) {}
        pointMgrSheet(id, unit);
        UI.toast('「' + (name || '') + '」已选中' + (unit ? ' · 只列本单元考点' : ''), 2400);
      }, 550);
    });
    ['pointerup', 'pointercancel', 'pointermove'].forEach(function (ev) {
      document.addEventListener(ev, function () { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } });
    });
    document.addEventListener('click', function (e) {
      if (S._lpFired) { e.stopPropagation(); e.preventDefault(); S._lpFired = null; }
    }, true);
  })();
})();
