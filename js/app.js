/* ==========================================================================
   羅氏用芝 web · 典藏阅读引擎与数据状态层
   特点：
   - 消费单一真源 BOOK_DATA（纯语义内容），通过 engine.js 浏览器内实时动态分页
   - 零硬编码章数、零硬编码袱子文字、零重复正则
   - 暴露 window.BookApp 供 editor.js 挂接在线编辑与下载保存
   ========================================================================== */
(() => {
  'use strict';

  const Engine = window.BookEngine;

  if (!Engine) {
    document.body.insertAdjacentHTML(
      'afterbegin',
      '<p style="padding:2rem">未找到 js/engine.js，请检查前端部署文件完整性。</p>'
    );
    return;
  }

  /* ---------- 轻量哈希与深拷贝 ---------- */
  const clone = obj => JSON.parse(JSON.stringify(obj));
  function contentSig(book) {
    const c = clone(book);
    if (c.meta) delete c.meta.updatedAt;
    return JSON.stringify(c);
  }

  /* ---------- 本地草稿与状态仓库（BookStore，支持授权后再 boot 载入远端数据） ---------- */
  const VIEW_KEY = 'luoshi-yongzhi-v2:view';
  const DRAFT_KEY = 'luoshi-yongzhi-v2:draft';

  let BASE_DATA = null;
  let BASE_SIG = '';

  const store = {
    ready: false,
    data: null,
    undoStack: [],
    dirty: false,
    editMode: false,
    externalDiskUpdated: false
  };

  function boot(remoteBook) {
    BASE_DATA = clone(remoteBook);
    BASE_SIG = contentSig(BASE_DATA);
    window.BOOK_DATA = BASE_DATA;

    store.ready = true;
    store.data = clone(BASE_DATA);
    store.undoStack = [];
    store.dirty = false;
    store.editMode = false;
    store.externalDiskUpdated = false;
    document.body.classList.remove('edit-mode');

    // 启动时尝试恢复浏览器暂存草稿
    try {
      const rawDraft = localStorage.getItem(DRAFT_KEY);
      if (rawDraft) {
        const parsed = JSON.parse(rawDraft);
        if (parsed && parsed.data && parsed.data.version === 2) {
          const draftSig = contentSig(parsed.data);
          if (draftSig === BASE_SIG) {
            localStorage.removeItem(DRAFT_KEY);
          } else {
            store.data = parsed.data;
            store.dirty = true;
            if (parsed.baseSig && parsed.baseSig !== BASE_SIG) {
              store.externalDiskUpdated = true;
            }
          }
        }
      }
    } catch (_) { /* ignore storage errors */ }

    applyView();
    refreshAll();
    onScroll();

    // 若用户上次保存了「手写」偏好，待登录后先带动画加载完字体再渲染切换
    if (st.font === 'hand' && !handFontLoaded) {
      ensureHandFont().then(ok => {
        if (ok) {
          applyView();
        } else {
          st.font = 'simple';
          saveView();
          applyView();
        }
      });
    }
  }

  function lock() {
    BASE_DATA = null;
    BASE_SIG = '';
    try { delete window.BOOK_DATA; } catch (_) { window.BOOK_DATA = null; }
    store.ready = false;
    store.data = null;
    store.undoStack = [];
    store.dirty = false;
    store.editMode = false;
    store.externalDiskUpdated = false;
    compiled = { pages: [], navChapters: [] };
    document.body.classList.remove('edit-mode', 'nav-open');
    io && io.disconnect();
    if ($('#book')) $('#book').innerHTML = '';
    if ($('#toc')) $('#toc').innerHTML = '';
    if ($('#heroCover')) $('#heroCover').innerHTML = '';
    if ($('#stats')) $('#stats').innerHTML = '';
    listeners.forEach(fn => fn());
  }

  function markSavedAsBase() {
    if (!store.data) return;
    BASE_DATA = clone(store.data);
    BASE_SIG = contentSig(BASE_DATA);
    window.BOOK_DATA = BASE_DATA;
    store.dirty = false;
    store.externalDiskUpdated = false;
    try { localStorage.removeItem(DRAFT_KEY); } catch (_) { /* ignore */ }
    refreshAll();
  }

  function saveDraft() {
    if (!store.data) return;
    store.dirty = contentSig(store.data) !== BASE_SIG;
    try {
      if (store.dirty) {
        localStorage.setItem(DRAFT_KEY, JSON.stringify({
          baseSig: BASE_SIG,
          savedAt: Date.now(),
          data: store.data
        }));
      } else {
        localStorage.removeItem(DRAFT_KEY);
      }
    } catch (_) { /* ignore */ }
  }

  function mutate(fn, skipHistory = false) {
    if (!store.data) return;
    if (!skipHistory) {
      store.undoStack.push(clone(store.data));
      if (store.undoStack.length > 40) store.undoStack.shift();
    }
    fn(store.data);
    saveDraft();
    refreshAll();
  }

  function undo() {
    if (!store.data || !store.undoStack.length) return false;
    store.data = store.undoStack.pop();
    saveDraft();
    refreshAll();
    return true;
  }

  function resetToBase() {
    if (!BASE_DATA) return;
    if (store.data) store.undoStack.push(clone(store.data));
    store.data = clone(BASE_DATA);
    store.externalDiskUpdated = false;
    saveDraft();
    refreshAll();
  }

  function replaceBook(newBook) {
    if (store.data) store.undoStack.push(clone(store.data));
    store.data = clone(newBook);
    store.externalDiskUpdated = false;
    saveDraft();
    refreshAll();
  }

  /* ---------- 视图状态 ---------- */
  const DEFAULT_FS = 20;
  const st = { vertical: false, fs: DEFAULT_FS, theme: 'paper', font: 'simple', q: '' };
  try {
    const saved = JSON.parse(localStorage.getItem(VIEW_KEY) || '{}');
    if (typeof saved.vertical === 'boolean') st.vertical = saved.vertical;
    if (saved.theme === 'paper' || saved.theme === 'night') st.theme = saved.theme;
    if (saved.font === 'simple' || saved.font === 'hand') st.font = saved.font;
  } catch (_) { /* ignore */ }

  const saveView = () => {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify({ vertical: st.vertical, theme: st.theme, font: st.font }));
    } catch (_) { /* ignore */ }
  };

  let cur = { sec: 'cover' };
  let hits = [], hitIdx = -1;
  let compiled = { pages: [], navChapters: [] };
  const listeners = new Set();

  /* ---------- 工具 ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ESC[c]);
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const MARK_RE = Engine.MARK_RE;

  const GAP = '\u3000';
  const PU_RE = /[（）…]/g;

  function convPunct(t, vertical, isFuzi = false) {
    if (!vertical) return t;
    if (isFuzi) {
      return t.replace(/[“”‘’「」]/g, '').replace(/[。，、；：？！]+/g, '');
    }
    return t
      .replace(/[“”‘’「」]/g, '')
      .replace(/[。，、；：？！]+(?=\s*$)/, '')
      .replace(/[。，、；：？！]+/g, GAP);
  }
  const puWrap = h => h.replace(PU_RE, c => `<span class="pu">${c}</span>`);

  /** 纯文字 -> 富文本 HTML（检索高亮 / 角标锚定 / 竖排数字并排） */
  function dec(text, q = st.q, vertical = st.vertical, keepPunct = false, isFuzi = false, pure = false) {
    let s = String(text == null ? '' : text);
    if (pure) s = Engine.stripMarks(s);
    if (!keepPunct) s = convPunct(s, vertical, isFuzi);
    const qr = q ? escRe(q) : null;
    const re = new RegExp((qr ? `(${qr})|` : '') + `(${Engine.MARK_PATTERN})|(\\d+)`, 'gi');
    let out = '', last = 0, m;
    while ((m = re.exec(s))) {
      const pre = s.slice(last, m.index);
      last = re.lastIndex;
      let i = 1;
      if (qr) {
        if (m[1] !== undefined) {
          out += puWrap(esc(pre));
          out += `<mark class="hit">${esc(m[1])}</mark>`;
          continue;
        }
        i = 2;
      }
      if (m[i] !== undefined) {
        const k = m[i];
        const matchAnchor = pre.match(/(〇+|[^\s\u3000。，、；：？！“”‘’（）《》〈〉])$/);
        if (matchAnchor && matchAnchor[0]) {
          const anchorText = matchAnchor[0];
          const leading = pre.slice(0, pre.length - anchorText.length);
          out += puWrap(esc(leading));
          out += `<span class="fn-anchor">${puWrap(esc(anchorText))}<sup class="fn" tabindex="0" data-fn="${k}">${k}</sup></span>`;
        } else {
          out += puWrap(esc(pre));
          out += `<sup class="fn" tabindex="0" data-fn="${k}">${k}</sup>`;
        }
      } else {
        out += puWrap(esc(pre));
        const d = m[i + 1];
        out += (vertical && d.length <= 4) ? `<span class="tcy">${d}</span>` : esc(d);
      }
    }
    return out + puWrap(esc(s.slice(last)));
  }

  function formatItem(item, chIdx, q = st.q, v = st.vertical) {
    const type = item.type || 'para';
    let cleanText = item.text || '';
    if (type === 'label') cleanText = cleanText.replace(/^◆\s*/, '');
    const html = dec(cleanText, q, v);
    const editAttrs = (typeof chIdx === 'number' && typeof item.itemIdx === 'number')
      ? ` data-edit-ch="${chIdx}" data-edit-item="${item.itemIdx}"`
      : '';

    if (type === 'verse') return `<p class="verse"${editAttrs}>${html}</p>`;
    if (type === 'label') return `<p class="label"${editAttrs}>${html}</p>`;
    if (type === 'note') return `<p class="note-line"${editAttrs}>${html}</p>`;
    return `<p class="para"${editAttrs}>${html}</p>`;
  }

  function sheetNotesHTML(contentHTML) {
    const marks = Engine.extractMarks(contentHTML);
    if (!marks.length) return '';
    const notes = store.data.notes || {};
    return `
      <footer class="chapter-notes" aria-label="本页校勘注释">
        <ul class="page-notes">
          ${marks.map(m => `<li><span class="m">${m}</span><span>${esc(notes[m] || '（未填写注释内容）')}</span></li>`).join('')}
        </ul>
      </footer>`;
  }

  /* ---------- 九代袱子封签（完全数据驱动，支持上中下/中上下、单尊/考妣/品魂、并列/单列落款） ---------- */
  function fuziPacketHTML(pkt, chIdx, q, isPure = false) {
    const D_ = t => dec(isPure ? Engine.stripMarks(t) : t, q, true, false, true, isPure);

    // 1. 事由列：兼容“上中下元会”与“中上下元会”
    const causeClean = (pkt.cause || '').replace(/[，,。、；：]/g, '');
    const hasTopThree = /^(?:上[，,]?\s*)?(?:上中下|中上下)/.test(causeClean);
    const causeBodyRaw = causeClean.replace(/^(?:上[，,]?\s*)?(?:上中下|中上下)\s*/, '');

    let causeBodyHTML = '';
    const matchSplitInCause = causeBodyRaw.match(/^(.*?)([^\s，,。、])、([^\s，,。、])(.*)$/);
    if (matchSplitInCause) {
      const preRows = Array.from(matchSplitInCause[1]).map(ch => `<div class="fz-joint-char">${D_(ch)}</div>`).join('');
      const postRows = Array.from(matchSplitInCause[4]).map(ch => `<div class="fz-joint-char">${D_(ch)}</div>`).join('');
      causeBodyHTML = `
        <div class="fz-cause-flow-wrap">
          ${preRows}
          <div class="fz-split-row fz-sign-row-split">
            <span class="fz-cell-l">${esc(matchSplitInCause[2])}</span>
            <span class="fz-cell-r">${esc(matchSplitInCause[3])}</span>
          </div>
          ${postRows}
        </div>`;
    } else {
      causeBodyHTML = `<div class="fz-cause-body">${D_(causeBodyRaw)}</div>`;
    }

    const causeHeadHTML = hasTopThree
      ? `<div class="fz-cause-zhongshang"><span class="fz-zh-zhong">中</span><span class="fz-zh-shang">上</span></div><div class="fz-cause-xia">下</div>`
      : '';

    // 2. 主尊列
    let mainHTML = '';
    if (pkt.type === 'single') {
      const fullClean = `${pkt.title || ''}${pkt.person || ''}${pkt.elder || ''}${pkt.elderSuffix || ''}${pkt.receiver || ''}`.replace(/[，,。]/g, '');
      const singleRows = Array.from(fullClean).map(ch => `<div class="fz-joint-char">${D_(ch)}</div>`).join('');
      mainHTML = `<div class="fz-single-rows">${singleRows}</div>`;
    } else if (pkt.type === 'three_spouse') {
      const titleRows = Array.from(pkt.title || '').map(ch => `<div class="fz-joint-char">${D_(ch)}</div>`).join('');
      const b0 = (pkt.biNames && pkt.biNames[0]) || '';
      const b1 = (pkt.biNames && pkt.biNames[1]) || '';
      const kaoChars = Array.from((pkt.kaoName || '').replace(/[，,。]/g, ''));
      const recvClean = (pkt.receiver || '品魂名下收用。').replace(/[，,。]/g, '');
      const recvRows = Array.from(recvClean).map(ch => `<div class="fz-joint-char">${D_(ch)}</div>`).join('');
      mainHTML = `
        <div class="fz-three-spouses-wrap">
          ${titleRows}
          <div class="fz-three-grid">
            <span class="fz-tg-b2">${esc(b1)}</span>
            <span class="fz-tg-b1">${esc(b0)}</span>
            <span class="fz-tg-k1">${esc(kaoChars[0] || '')}</span>
            <span class="fz-tg-bs">氏</span>
            <span class="fz-tg-k2">${esc(kaoChars[1] || '')}</span>
          </div>
          <div class="fz-joint-char">${D_(pkt.elder || '老')}</div>
          <div class="fz-split-row fz-an-da-row">
            <span class="fz-left-col">${esc((pkt.elderSplit && pkt.elderSplit[0]) || '安')}</span>
            <span class="fz-right-col">${esc((pkt.elderSplit && pkt.elderSplit[1]) || '大')}</span>
          </div>
          <div class="fz-joint-char">${D_(pkt.elderSuffix || '人')}</div>
          ${recvRows}
        </div>`;
    } else {
      const titleRows = Array.from(pkt.title || '').map(ch => `<div class="fz-joint-char">${D_(ch)}</div>`).join('');
      const biChars = Array.from((pkt.biName || '').replace(/[，,。]/g, ''));
      const kaoChars = Array.from((pkt.kaoName || '').replace(/[，,。]/g, ''));
      const rowCount = Math.max(biChars.length, kaoChars.length, 2);
      let nameSplitRows = '';
      for (let r = 0; r < rowCount; r++) {
        nameSplitRows += `
          <div class="fz-split-row">
            <span class="fz-left-col">${esc(biChars[r] || '')}</span>
            <span class="fz-right-col">${esc(kaoChars[r] || '')}</span>
          </div>`;
      }
      const recvClean = (pkt.receiver || '双魂名下收用。').replace(/[，,。]/g, '');
      const recvRows = Array.from(recvClean).map(ch => `<div class="fz-joint-char">${D_(ch)}</div>`).join('');

      mainHTML = `
        <div class="fz-couple-ancestor">
          ${titleRows}
          <div class="fz-split-row fz-bi-kao-row">
            <span class="fz-left-col">妣</span>
            <span class="fz-right-col">考</span>
          </div>
          <div class="fz-joint-char fz-joint-surname">${D_(pkt.surname || '羅')}</div>
          ${nameSplitRows}
          <div class="fz-joint-char">${D_(pkt.elder || '老')}</div>
          <div class="fz-split-row fz-an-da-row">
            <span class="fz-left-col">${esc((pkt.elderSplit && pkt.elderSplit[0]) || '安')}</span>
            <span class="fz-right-col">${esc((pkt.elderSplit && pkt.elderSplit[1]) || '大')}</span>
          </div>
          <div class="fz-joint-char">${D_(pkt.elderSuffix || '人')}</div>
          ${recvRows}
        </div>`;
    }

    // 3. 落款列（自动区分“双人分列”与“单人直书”）
    let signHTML = '';
    if (pkt.signPrefix || (pkt.signSplit && pkt.signSplit.length)) {
      const prefixClean = (pkt.signPrefix || '').replace(/[，,。]/g, '');
      const prefixRows = Array.from(prefixClean).map(ch => `<div class="fz-sign-row">${D_(ch)}</div>`).join('');
      const hasSplit = pkt.signSplit && pkt.signSplit.length === 2 && (pkt.signSplit[0] || pkt.signSplit[1]);
      const splitRow = hasSplit
        ? `<div class="fz-sign-row fz-sign-row-split"><span class="fz-cell-l">${esc(pkt.signSplit[0])}</span><span class="fz-cell-r">${esc(pkt.signSplit[1])}</span></div>`
        : '';
      const suffixClean = (pkt.signSuffix || '').replace(/[，,。]/g, '');
      const suffixRows = Array.from(suffixClean).map(ch => `<div class="fz-sign-row">${D_(ch)}</div>`).join('');

      signHTML = `
        <div class="fz-col fz-col-sign">
          <div class="fz-sign-content">
            ${prefixRows}
            ${splitRow}
            ${suffixRows}
          </div>
        </div>`;
    }

    const editAttr = (!isPure && typeof chIdx === 'number' && typeof pkt.pktIdx === 'number')
      ? ` data-edit-ch="${chIdx}" data-edit-fuzi="${pkt.pktIdx}"`
      : '';

    return `
      <div class="fuzi-unit" data-pkt-idx="${pkt.index}"${editAttr}>
        <div class="fz-col fz-col-cause">
          ${causeHeadHTML}
          ${causeBodyHTML}
        </div>
        <div class="fz-col fz-col-tag">
          <span class="fz-tag-char">${esc(pkt.tag || '上')}</span>
        </div>
        <div class="fz-main-group">
          <div class="fz-col fz-col-main">
            ${mainHTML}
          </div>
          ${signHTML}
        </div>
        <div class="fz-col fz-col-diao">
          <div class="fz-diao-text">${D_(pkt.diao || '吊年号')}</div>
          ${pkt.extra ? `<div class="fz-diao-extra">${D_(pkt.extra)}</div>` : ''}
        </div>
      </div>`;
  }

  /* ---------- 各类型页面渲染 ---------- */
  function spacedChars(str) {
    return Array.from(Engine.stripMarks(str || '')).join('　');
  }

  function renderCoverSection() {
    const c = store.data.cover || {};
    return `
      <section class="book-sheet sheet-cover sheet-front-cover" id="sec-cover" data-sec="cover" aria-label="封面书衣">
        <div class="cover-stitch-line cover-stitch-right"></div>
        <div class="cover-eyelet cover-eyelet-right cover-eyelet-1"></div>
        <div class="cover-eyelet cover-eyelet-right cover-eyelet-2"></div>
        <div class="cover-eyelet cover-eyelet-right cover-eyelet-3"></div>
        <div class="cover-eyelet cover-eyelet-right cover-eyelet-4"></div>
        <div class="book-corner corner-tl"></div>
        <div class="book-corner corner-bl"></div>
        <div class="front-cover-inner" data-edit-cover="1">
          <div class="cover-col cover-finish-date">${esc(c.finishDate || '')}</div>
          <div class="cover-col cover-origin-text">${esc(spacedChars(c.origin || '豫章啟籍'))}</div>
          <div class="cover-col cover-fuzi-text">${esc(spacedChars(c.fuzi || '袱子本'))}</div>
          <div class="cover-col cover-jujia-text">${esc(spacedChars(c.jujia || '居家必用'))}</div>
          <div class="cover-title-slip">
            <h1 class="cover-main-title">${esc(c.mainTitle || '羅氏用芝')}</h1>
          </div>
        </div>
      </section>`;
  }

  function resolveTocTargets() {
    const chs = store.data.chapters || [];
    const findId = pred => {
      const hit = chs.find(pred);
      return hit ? `sec-${hit.id}` : (chs[0] ? `sec-${chs[0].id}` : 'sec-cover');
    };
    const entries = (store.data.toc && store.data.toc.entries) || [
      '江西啓籍', '年庚生月', '死亡山向', '内外的袱子', '九族称呼'
    ];
    const cnNums = ['其一', '其二', '其三', '其四', '其五', '其六', '其七', '其八'];
    return entries.map((name, idx) => {
      let target = chs[0] ? `sec-${chs[0].id}` : 'sec-cover';
      let scope = '正文';
      if (name.includes('啓籍') || name.includes('启籍')) {
        target = chs[0] ? `sec-${chs[0].id}` : target;
        scope = '卷一至卷六';
      } else if (name.includes('年庚')) {
        target = findId(c => (c.rawTitle || '').includes('年庚'));
        scope = '卷七';
      } else if (name.includes('山向')) {
        target = findId(c => c.kind === 'appendix1');
        scope = '附录一';
      } else if (name.includes('袱子')) {
        target = findId(c => c.kind === 'fuzi');
        scope = '卷十';
      } else if (name.includes('称呼') || name.includes('九族')) {
        target = findId(c => (c.rawTitle || '').includes('字派') || c.kind === 'appendix2');
        scope = '字派 · 附录二';
      }
      return { no: cnNums[idx] || `其${idx + 1}`, name, target, scope };
    });
  }

  function renderTocSection() {
    const tocTitle = (store.data.toc && store.data.toc.title) || '課　目';
    const tocItems = resolveTocTargets();
    const listHtml = tocItems.map(item => `
      <a class="toc-card-link" href="#${item.target}" data-jump="${item.target}">
        <div class="tcl-left">
          <span class="tcl-stamp">${item.no}</span>
          <span class="tcl-name">${esc(item.name)}</span>
        </div>
        <div class="tcl-mid">
          <span class="tcl-dots"></span>
          <span class="tcl-scope">${esc(item.scope)}</span>
        </div>
        <div class="tcl-right">
          <span class="tcl-go">展卷 ➔</span>
        </div>
      </a>`).join('');

    return `
      <section class="book-sheet sheet-paper sheet-toc" id="sec-toc" data-sec="toc" aria-label="${esc(tocTitle)}">
        <div class="paper-inner toc-paper-inner">
          <div class="toc-head-wrap">
            <h2 class="toc-main-title">${esc(tocTitle)}</h2>
          </div>
          <div class="toc-ancient-list">${listHtml}</div>
          <div class="banxin-footer"><span class="bh-page-num">· 目次 ·</span></div>
        </div>
      </section>`;
  }

  function renderChapterSheet(page, q, v) {
    const itemsHtml = (page.items || []).map(it => formatItem(it, page.chIdx, q, v)).join('');
    const notesHTML = sheetNotesHTML(itemsHtml);
    const isFirstSub = !page.subIndex || page.subIndex === 1;
    const isLastSub = !page.totalSubPages || page.subIndex === page.totalSubPages;

    const headHTML = isFirstSub
      ? `<header class="chapter-head"><h2 class="ch-title" data-edit-ch-head="${page.chIdx}">${esc(page.chapterTitle || page.title)}</h2></header>`
      : '';
    const addBtnHTML = isLastSub
      ? `<div class="edit-add-row"><button type="button" class="edit-add-inline-btn" data-add-item-ch="${page.chIdx}">＋ 在本章末尾新增一段</button></div>`
      : '';

    return `
      <section class="book-sheet sheet-paper sheet-chapter chapter-flow" id="sec-${page.secId}" data-sec="${page.baseSecId || page.secId}" aria-label="${esc(page.title)}">
        <div class="paper-inner">
          ${headHTML}
          <div class="chapter-body">${itemsHtml}${addBtnHTML}</div>
          ${notesHTML}
          <div class="banxin-footer"><span class="bh-page-num">· ${page.pageNum} ·</span></div>
        </div>
      </section>`;
  }

  function renderFuziCoverPage(page, q) {
    const D_ = t => dec(t, q, true);
    const subText = (page.subtitle || '年头岁尽自己九代称呼袱子本①。').replace(/。$/, '');
    return `
      <section class="book-sheet sheet-paper sheet-fuzi sheet-fuzi-cover" id="sec-${page.secId}" data-sec="${page.baseSecId}" aria-label="${esc(page.title)}">
        <div class="paper-inner">
          <div class="fuzi-cover-body">
            <div class="fuzi-cover-frame">
              <div class="fuzi-cover-chapter" data-edit-ch-head="${page.chIdx}">${D_(page.title || '第十章 · 九代袱子本')}</div>
              <div class="fuzi-cover-slip">
                <h2 class="fuzi-cover-title">${D_(subText)}</h2>
              </div>
            </div>
          </div>
          <div class="banxin-footer"><span class="bh-page-num">· ${page.pageNum} ·</span></div>
        </div>
      </section>`;
  }

  function renderFuziPage(page, q) {
    const pkts = page.pkts || [];
    const unitsHTML = pkts.map(pkt => fuziPacketHTML(pkt, page.chIdx, q)).join('');
    const notesHTML = sheetNotesHTML(unitsHTML);
    const isLastSub = !page.totalSubPages || page.subIndex === page.totalSubPages;
    const addBtnHTML = isLastSub
      ? `<div class="edit-add-row"><button type="button" class="edit-add-inline-btn" data-add-fuzi-ch="${page.chIdx}">＋ 新增一具袱子封签</button></div>`
      : '';

    return `
      <section class="book-sheet sheet-paper sheet-fuzi" id="sec-${page.secId}" data-sec="${page.baseSecId}" aria-label="${esc(page.title)}">
        <div class="paper-inner">
          <div class="fuzi-sheet-body">
            <div class="fuzi-dual-card">${unitsHTML}</div>
            ${addBtnHTML}
          </div>
          ${notesHTML}
          <div class="banxin-footer"><span class="bh-page-num">· ${page.pageNum} ·</span></div>
        </div>
      </section>`;
  }

  function renderCoverInsideSection() {
    return `
      <section class="book-sheet sheet-cover sheet-back-cover" id="sec-cover-inside" data-sec="cover" aria-label="封二书衣衬页">
        <div class="cover-stitch-line cover-stitch-left"></div>
        <div class="cover-eyelet cover-eyelet-left cover-eyelet-1"></div>
        <div class="cover-eyelet cover-eyelet-left cover-eyelet-2"></div>
        <div class="cover-eyelet cover-eyelet-left cover-eyelet-3"></div>
        <div class="cover-eyelet cover-eyelet-left cover-eyelet-4"></div>
        <div class="book-corner corner-tr"></div>
        <div class="book-corner corner-br"></div>
      </section>`;
  }

  function renderBackInsideSection() {
    return `
      <section class="book-sheet sheet-cover sheet-front-cover" id="sec-back-inside" data-sec="back-cover" aria-label="封三书衣衬页">
        <div class="cover-stitch-line cover-stitch-right"></div>
        <div class="cover-eyelet cover-eyelet-right cover-eyelet-1"></div>
        <div class="cover-eyelet cover-eyelet-right cover-eyelet-2"></div>
        <div class="cover-eyelet cover-eyelet-right cover-eyelet-3"></div>
        <div class="cover-eyelet cover-eyelet-right cover-eyelet-4"></div>
        <div class="book-corner corner-tl"></div>
        <div class="book-corner corner-bl"></div>
      </section>`;
  }

  function renderBackCoverSection() {
    return `
      <section class="book-sheet sheet-cover sheet-back-cover" id="sec-back-cover" data-sec="back-cover" aria-label="封底书衣">
        <div class="cover-stitch-line cover-stitch-left"></div>
        <div class="cover-eyelet cover-eyelet-left cover-eyelet-1"></div>
        <div class="cover-eyelet cover-eyelet-left cover-eyelet-2"></div>
        <div class="cover-eyelet cover-eyelet-left cover-eyelet-3"></div>
        <div class="cover-eyelet cover-eyelet-left cover-eyelet-4"></div>
        <div class="book-corner corner-tr"></div>
        <div class="book-corner corner-br"></div>
      </section>`;
  }

  function renderPageSheet(page, q, v) {
    if (page.type === 'cover') return renderCoverSection();
    if (page.type === 'cover-inside') return renderCoverInsideSection();
    if (page.type === 'toc') return renderTocSection();
    if (page.type === 'fuzi-cover') return renderFuziCoverPage(page, q);
    if (page.type === 'fuzi') return renderFuziPage(page, q);
    if (page.type === 'back-inside') return renderBackInsideSection();
    if (page.type === 'back-cover') return renderBackCoverSection();
    return renderChapterSheet(page, q, v);
  }

  /* ---------- 竖排纯白文长卷（动态遍历 store.data.chapters） ---------- */
  function formatScrollItem(item, q = st.q) {
    const type = item.type || 'para';
    let cleanText = Engine.stripMarks(item.text || '');
    if (type === 'label') cleanText = cleanText.replace(/^◆\s*/, '');
    const html = dec(cleanText, q, true, false, false, true);
    if (type === 'verse') return `<p class="scroll-verse">${html}</p>`;
    if (type === 'label') return `<p class="scroll-label">${html}</p>`;
    if (type === 'note') return `<p class="scroll-note">${html}</p>`;
    return `<p class="scroll-para">${html}</p>`;
  }

  function renderScrollSection(q) {
    const tocTitle = (store.data.toc && store.data.toc.title) || '課　目';
    const tocItems = resolveTocTargets();
    let contentHtml = `
      <section class="scroll-chapter scroll-toc-chap" id="sec-toc" data-sec="toc">
        <h2 class="scroll-ch-title">${esc(tocTitle)}</h2>
        <div class="scroll-toc-list">
          ${tocItems.map(it => `
            <div class="scroll-toc-item" data-jump="${it.target}">
              <span class="st-num">${it.no}</span>
              <span class="st-name">${esc(it.name)}</span>
              <span class="st-scope">${esc(it.scope)}</span>
            </div>`).join('')}
        </div>
      </section>`;

    (store.data.chapters || []).forEach((ch, chIdx) => {
      const displayTitle = ch.kind === 'appendix1'
        ? `附录一 · ${ch.name}`
        : ch.kind === 'appendix2'
          ? `附录二 · ${ch.name}`
          : (ch.rawTitle || ch.name).replace(/[:：]/, ' · ');

      if (ch.kind === 'fuzi') {
        const subText = (ch.subtitle || '年头岁尽自己九代称呼袱子本①。').replace(/。$/, '');
        const pktsHtml = (ch.packets || []).map(p => fuziPacketHTML(p, chIdx, q, true)).join('');
        contentHtml += `
          <section class="scroll-chapter scroll-fuzi-chap" id="sec-${ch.id}" data-sec="${ch.id}" aria-label="${esc(displayTitle)}">
            <h2 class="scroll-ch-title">${esc(displayTitle)}</h2>
            <p class="scroll-para scroll-fuzi-sub">${dec(subText, q, true, true, true, true)}</p>
            <div class="scroll-fuzi-list">${pktsHtml}</div>
          </section>`;
      } else {
        const linesHtml = (ch.items || []).map(it => formatScrollItem(it, q)).join('');
        contentHtml += `
          <section class="scroll-chapter" id="sec-${ch.id}" data-sec="${ch.id}" aria-label="${esc(displayTitle)}">
            <h2 class="scroll-ch-title">${esc(displayTitle)}</h2>
            <div class="scroll-ch-body">${linesHtml}</div>
          </section>`;
      }
    });

    return `
      <section class="book-sheet scroll-sheet" id="sec-scroll" data-sec="toc" aria-label="纯白文古籍长卷">
        <div class="scroll-paper-inner">
          <div class="scroll-flow">${contentHtml}</div>
        </div>
      </section>`;
  }

  /* ---------- 主渲染与元数据同步 ---------- */
  const bookEl = $('#book');

  function renderMeta() {
    const m = store.data.meta || {};
    const c = store.data.cover || {};
    if ($('#brandTitle')) $('#brandTitle').textContent = c.mainTitle || m.title || '羅氏用芝';
    if ($('#brandSub')) $('#brandSub').textContent = m.subtitle || '豫章啟籍 · 袱子本';
    if ($('#heroTitle')) $('#heroTitle').textContent = c.mainTitle || m.title || '羅氏用芝';
    if ($('#footLine')) $('#footLine').textContent = `${c.mainTitle || '羅氏用芝'} · ${m.subtitle || '豫章啟籍 · 袱子本'}${m.editor ? ` · ${m.editor} 整理` : ''}`;
  }

  function renderToc() {
    const navs = compiled.navChapters || [];
    const secs = navs.map(c => `
      <div class="t-sec ${c.special ? 't-special' : ''}" data-sec="${c.id}">
        <button class="t-head" type="button" data-jump="sec-${c.id}">
          <span class="t-no">${esc(c.no)}</span>
          <span class="t-name">${esc(c.name)}</span>
        </button>
      </div>`).join('');

    $('#toc').innerHTML = `
      <div class="side-title">
        <span>全书目次</span>
        <span>共 ${navs.length} 篇</span>
      </div>
      <div class="toc-list-wrap">${secs}</div>`;
  }

  function renderStats() {
    const chs = store.data.chapters || [];
    const bodyChs = chs.filter(c => c.kind === 'chapter' || c.kind === 'fuzi').length;
    const fuziCount = chs.filter(c => c.kind === 'fuzi').reduce((sum, c) => sum + (c.packets ? c.packets.length : 0), 0);
    const appCount = chs.filter(c => c.kind === 'appendix1' || c.kind === 'appendix2').length;
    const noteCount = Object.keys(store.data.notes || {}).length;

    const statsEl = $('#stats');
    if (statsEl) {
      statsEl.innerHTML = [
        [bodyChs, '章正文'],
        [fuziCount, '具封签'],
        [appCount, '篇附录'],
        [noteCount, '条校勘']
      ].map(([v, k]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    }
    const builtEl = $('#builtAt');
    if (builtEl) {
      const m = store.data.meta || {};
      const srcName = (m.source || '罗氏用芝-整理版本.txt').replace(/\.txt$/, '');
      builtEl.textContent = `据《${srcName}》排印${m.editor ? ` · ${m.editor}整理` : ''}${store.dirty ? '（当前含本地未导出修改）' : ''}`;
    }
  }

  function renderBook() {
    compiled = Engine.paginateBook(store.data, { editMode: store.editMode });
    let html = '<div class="book-flow" id="bookFlow">';
    if (st.vertical) {
      html += renderCoverSection();
      html += renderCoverInsideSection();
      html += renderScrollSection(st.q);
      html += renderBackInsideSection();
      html += renderBackCoverSection();
    } else {
      compiled.pages.forEach(page => {
        html += renderPageSheet(page, st.q, false);
      });
    }
    html += '</div>';
    bookEl.innerHTML = html;
    bindFlowEvents();
    collectHits();
    observe();
  }

  function refreshAll() {
    if (!store.data) return;
    renderMeta();
    renderBook();
    renderToc();
    renderStats();
    updatePrintLabels();
    listeners.forEach(fn => fn());
  }

  /* ---------- 滚轮 / 视口定位 / 跳转 ---------- */
  function bindFlowEvents() {
    if (!bookEl || bookEl._bound) return;
    bookEl._bound = true;
    bookEl.addEventListener('wheel', e => {
      if (!st.vertical) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        bookEl.scrollLeft -= e.deltaY * 1.2;
      }
    }, { passive: false });
  }

  let io = null;
  function observe() {
    io && io.disconnect();
    const isV = st.vertical;
    const root = isV ? $('#book') : null;
    const rootMargin = isV ? '0px -25% 0px -25%' : '-15% 0px -70% 0px';
    io = new IntersectionObserver(entries => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        if (e.target.dataset.sec) setActive(e.target.dataset.sec);
      }
    }, { root, rootMargin });
    const selector = isV ? '.book-sheet[data-sec], .scroll-chapter[data-sec]' : '.book-sheet[data-sec]';
    $$(selector).forEach(el => io.observe(el));
  }

  function setActive(secId) {
    if (cur.sec === secId && $('.t-sec.on')) return;
    cur.sec = secId;
    $$('.t-sec.on').forEach(c => c.classList.remove('on'));
    const ts = $(`.t-sec[data-sec="${secId}"]`);
    ts && ts.classList.add('on');
    const sb = $('#sidebar');
    if (ts && sb) {
      const r = ts.getBoundingClientRect(), sr = sb.getBoundingClientRect();
      if (r.top < sr.top + 40 || r.bottom > sr.bottom - 40) {
        sb.scrollTo({ top: sb.scrollTop + r.top - sr.top - sr.height / 3, behavior: 'smooth' });
      }
    }
    updatePrintLabels();
  }

  function updatePrintLabels() {
    const navs = compiled.navChapters || [];
    const sec = navs.find(s => s.id === cur.sec) || navs[0];
    const lbl = $('#scopeSecLabel');
    if (lbl && sec) lbl.textContent = `${sec.no}、${sec.name}`;
  }

  function scrollToTarget(el, smooth = true, preferAlign = 'start') {
    if (!el) return;
    try {
      el.scrollIntoView({
        behavior: smooth ? 'smooth' : 'auto',
        inline: 'start',
        block: preferAlign === 'center' ? 'center' : 'start'
      });
    } catch (_) {
      el.scrollIntoView(true);
    }
  }

  function goto(id, smooth = true) {
    if (id === 'top' || id === 'sec-cover') {
      const s1 = document.getElementById('sec-cover');
      if (s1) scrollToTarget(s1, smooth, 'start');
      if (!st.vertical) window.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
    } else {
      const el = document.getElementById(id);
      if (el) scrollToTarget(el, smooth, 'start');
    }
    document.body.classList.remove('nav-open');
  }

  /* ---------- 检索 ---------- */
  function collectHits() {
    hits = $$('mark.hit');
    hitIdx = -1;
    const search = $('.search');
    if (search) search.classList.toggle('has-q', !!st.q);
    const cnt = $('#searchCount');
    if (!cnt) return;
    if (!st.q) { cnt.textContent = ''; return; }
    cnt.textContent = hits.length ? `${hits.length} 处` : '无结果';
  }

  function stepHit(dir) {
    if (!hits.length) return;
    hits[hitIdx]?.classList.remove('cur');
    hitIdx = (hitIdx + dir + hits.length) % hits.length;
    const m = hits[hitIdx];
    m.classList.add('cur');
    scrollToTarget(m, true, 'center');
    const cnt = $('#searchCount');
    if (cnt) cnt.textContent = `${hitIdx + 1} / ${hits.length}`;
  }

  let qTimer = 0;
  const searchInput = $('#searchInput');
  if (searchInput) {
    searchInput.addEventListener('input', e => {
      clearTimeout(qTimer);
      qTimer = setTimeout(() => {
        st.q = e.target.value.trim();
        const y = window.scrollY;
        renderBook();
        window.scrollTo(0, y);
        if (st.q && hits.length) stepHit(1);
      }, 200);
    });
    searchInput.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); stepHit(e.shiftKey ? -1 : 1); }
      if (e.key === 'Escape') { e.target.value = ''; e.target.dispatchEvent(new Event('input')); e.target.blur(); }
    });
  }
  $('#nextHit')?.addEventListener('click', () => stepHit(1));
  $('#prevHit')?.addEventListener('click', () => stepHit(-1));
  document.addEventListener('keydown', e => {
    if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
      e.preventDefault();
      searchInput?.focus();
    }
  });

  /* ---------- 排版 / 字号 / 主题 / 字体 ---------- */
  const HAND_FONT_FAMILY = 'Aa青柠薄荷冰酿酒';
  const HAND_FONT_CSS_URL = 'fonts/AaQingNingBaoHeBingNiangJiu/result.css';
  let handFontLoaded = false;
  let handFontLoading = false;
  let handFontCancelled = false;

  const fontLoader = $('#fontLoader');
  const fontLoaderDesc = $('#fontLoaderDesc');
  const fontLoaderBar = $('#fontLoaderBar');
  const fontLoaderFill = $('#fontLoaderFill');
  const fontLoaderCancel = $('#fontLoaderCancel');

  function showFontLoader(desc, pct = null) {
    if (!fontLoader) return;
    fontLoader.hidden = false;
    if (fontLoaderDesc && desc) fontLoaderDesc.textContent = desc;
    if (fontLoaderBar && fontLoaderFill) {
      if (pct === null) {
        fontLoaderBar.classList.add('is-indeterminate');
        fontLoaderFill.style.width = '40%';
      } else {
        fontLoaderBar.classList.remove('is-indeterminate');
        fontLoaderFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
      }
    }
  }

  function hideFontLoader() {
    if (fontLoader) fontLoader.hidden = true;
  }

  function loadHandFontStylesheet() {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector('link[data-hand-font="1"]');
      if (existing) {
        if (existing.dataset.loaded === '1') {
          resolve();
          return;
        }
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener('error', () => reject(new Error('字体样式加载失败')), { once: true });
        return;
      }
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = HAND_FONT_CSS_URL;
      link.dataset.handFont = '1';
      link.addEventListener('load', () => {
        link.dataset.loaded = '1';
        resolve();
      }, { once: true });
      link.addEventListener('error', () => {
        link.remove();
        reject(new Error('字体样式加载失败'));
      }, { once: true });
      document.head.appendChild(link);
    });
  }

  function collectPageCodePoints() {
    const raw = [
      $('#content')?.textContent || '',
      $('#toc')?.textContent || '',
      $('#topbar')?.textContent || ''
    ].join('');
    const cps = new Set();
    for (const ch of raw) {
      if (!/\s/.test(ch)) cps.add(ch.codePointAt(0));
    }
    if (!cps.size) {
      for (const ch of '羅氏用芝豫章啟籍') cps.add(ch.codePointAt(0));
    }
    return Array.from(cps).sort((a, b) => a - b);
  }

  function hasCodePointInRange(sortedCPs, start, end) {
    let lo = 0;
    let hi = sortedCPs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const cp = sortedCPs[mid];
      if (cp < start) lo = mid + 1;
      else if (cp > end) hi = mid - 1;
      else return true;
    }
    return false;
  }

  function faceMatchesCodePoints(face, sortedCPs) {
    const rangeStr = String(face.unicodeRange || '').trim();
    if (!rangeStr) return true;
    const parts = rangeStr.split(',');
    for (let i = 0; i < parts.length; i++) {
      const token = parts[i].trim().replace(/^U\+/i, '');
      if (!token) continue;
      let start, end;
      if (token.includes('-')) {
        const [a, b] = token.split('-');
        start = parseInt(a, 16);
        end = parseInt(b, 16);
      } else if (token.includes('?')) {
        start = parseInt(token.replace(/\?/g, '0'), 16);
        end = parseInt(token.replace(/\?/g, 'F'), 16);
      } else {
        start = end = parseInt(token, 16);
      }
      if (!Number.isNaN(start) && !Number.isNaN(end) && hasCodePointInRange(sortedCPs, start, end)) {
        return true;
      }
    }
    return false;
  }

  function matchHandFontFaces() {
    if (!document.fonts) return [];
    const target = HAND_FONT_FAMILY.replace(/^["']|["']$/g, '');
    const list = [];
    document.fonts.forEach(face => {
      const fam = String(face.family || '').replace(/^["']|["']$/g, '');
      if (fam === target) list.push(face);
    });
    return list;
  }

  function loadSingleFace(face, timeoutMs = 12000) {
    if (face.status === 'loaded') return Promise.resolve(true);
    return new Promise(resolve => {
      let settled = false;
      const done = ok => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      Promise.resolve(face.load()).then(() => done(true), () => done(false));
    });
  }

  async function ensureHandFont() {
    if (handFontLoaded) return true;
    if (handFontLoading) return false;

    handFontLoading = true;
    handFontCancelled = false;
    showFontLoader('正在载入手写字体索引…', null);

    try {
      await loadHandFontStylesheet();
      // 等待一帧确保 iOS Safari 将新插入样式表中的 @font-face 注册进 document.fonts
      await new Promise(r => requestAnimationFrame(r));
      if (handFontCancelled) {
        hideFontLoader();
        return false;
      }

      const sortedCPs = collectPageCodePoints();
      const allFaces = matchHandFontFaces();
      const neededFaces = allFaces.filter(face => faceMatchesCodePoints(face, sortedCPs));

      if (neededFaces.length) {
        const total = neededFaces.length;
        let finished = 0;
        let loadedOk = 0;
        let cursor = 0;

        const updateUI = () => {
          if (handFontCancelled) return;
          const pct = Math.round((finished / total) * 100);
          showFontLoader(`正在加载全书手写字形… ${pct}%（${finished} / ${total}）`, pct);
        };
        updateUI();

        const concurrency = Math.min(12, total);
        const workers = Array.from({ length: concurrency }, async () => {
          while (!handFontCancelled) {
            const idx = cursor++;
            if (idx >= total) break;
            const ok = await loadSingleFace(neededFaces[idx]);
            if (ok) loadedOk++;
            finished++;
            updateUI();
          }
        });
        await Promise.all(workers);

        if (handFontCancelled) {
          hideFontLoader();
          return false;
        }
        if (!loadedOk) throw new Error('手写字体分片加载失败');
      } else if (document.fonts && typeof document.fonts.load === 'function') {
        // 兜底：若浏览器未暴露 unicodeRange 分片，回退原生加载
        await document.fonts.load(`400 1em "${HAND_FONT_FAMILY}"`, '羅氏用芝豫章啟籍');
      }

      if (handFontCancelled) {
        hideFontLoader();
        return false;
      }

      showFontLoader('全部字形已就绪，正在渲染…', 100);
      handFontLoaded = true;
      await new Promise(r => requestAnimationFrame(r));
      hideFontLoader();
      return true;
    } catch (_) {
      hideFontLoader();
      toast('手写字体加载失败，已保持简体楷体');
      return false;
    } finally {
      handFontLoading = false;
    }
  }

  fontLoaderCancel?.addEventListener('click', () => {
    handFontCancelled = true;
    hideFontLoader();
    if (!handFontLoaded && st.font === 'hand') {
      st.font = 'simple';
      saveView();
      applyView();
    }
    toast('已取消加载手写字体');
  });

  function applyView() {
    const activeFont = (st.font === 'hand' && handFontLoaded) ? 'hand' : 'simple';
    document.body.classList.toggle('vertical', st.vertical);
    document.body.dataset.theme = st.theme;
    document.body.dataset.font = activeFont;
    document.documentElement.style.setProperty('--fs', st.fs + 'px');
    $('#modeH')?.classList.toggle('on', !st.vertical);
    $('#modeV')?.classList.toggle('on', st.vertical);
    $('#fontSimple')?.classList.toggle('on', activeFont === 'simple');
    $('#fontHand')?.classList.toggle('on', activeFont === 'hand');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', st.theme === 'night' ? '#1c1814' : '#a1262b');
  }

  async function setFont(mode) {
    if (mode === 'simple') {
      handFontCancelled = true;
      hideFontLoader();
      if (st.font === 'simple') {
        applyView();
        return;
      }
      st.font = 'simple';
      saveView();
      applyView();
      return;
    }

    if (mode === 'hand') {
      if (st.font === 'hand' && handFontLoaded) return;
      if (!handFontLoaded) {
        const ok = await ensureHandFont();
        if (!ok) return;
      }
      st.font = 'hand';
      saveView();
      applyView();
      toast('已切换为手写字体');
    }
  }

  function setVertical(v) {
    if (st.vertical === v) return;
    if (v && store.editMode) {
      setEditMode(false);
      toast('已退出编辑模式并切换为竖排长卷');
    }
    st.vertical = v;
    saveView();
    applyView();
    const keepSec = cur.sec;
    renderBook();
    setTimeout(() => {
      if (keepSec && keepSec !== 'cover') goto('sec-' + keepSec, false);
      else if (v) goto('sec-cover', false);
    }, 50);
  }

  function setEditMode(on) {
    const next = !!on;
    if (next && st.vertical) {
      st.vertical = false;
      saveView();
      applyView();
    }
    store.editMode = next;
    document.body.classList.toggle('edit-mode', next);
    renderBook();
    listeners.forEach(fn => fn());
  }

  $('#fontSimple')?.addEventListener('click', () => setFont('simple'));
  $('#fontHand')?.addEventListener('click', () => setFont('hand'));
  $('#modeH')?.addEventListener('click', () => setVertical(false));
  $('#modeV')?.addEventListener('click', () => setVertical(true));
  $('#verticalBtn')?.addEventListener('click', () => {
    setVertical(true);
    const firstCh = store.data.chapters && store.data.chapters[0];
    if (firstCh) goto('sec-' + firstCh.id);
  });
  $('#startBtn')?.addEventListener('click', () => goto('sec-toc'));
  $('#fsDown')?.addEventListener('click', () => { st.fs = Math.max(14, st.fs - 1); applyView(); });
  $('#fsUp')?.addEventListener('click', () => { st.fs = Math.min(30, st.fs + 1); applyView(); });
  $('#themeBtn')?.addEventListener('click', () => { st.theme = st.theme === 'night' ? 'paper' : 'night'; saveView(); applyView(); });

  $('#toc')?.addEventListener('click', e => {
    const head = e.target.closest('[data-jump]');
    if (head) goto(head.dataset.jump);
  });
  document.addEventListener('click', e => {
    const jumpEl = e.target.closest('[data-jump]');
    if (jumpEl && !e.target.closest('#toc')) {
      e.preventDefault();
      goto(jumpEl.dataset.jump);
    }
  });

  $('#menuBtn')?.addEventListener('click', () => document.body.classList.toggle('nav-open'));
  $('#scrim')?.addEventListener('click', () => document.body.classList.remove('nav-open'));
  $('#brand')?.addEventListener('click', e => { e.preventDefault(); goto('top'); });

  /* ---------- 校勘角标提示 ---------- */
  const tip = $('#tip');
  function showTip(el) {
    if (!tip) return;
    const k = el.dataset.fn;
    tip.innerHTML = `<b>${k}</b>${esc((store.data.notes && store.data.notes[k]) || '（未填写注释）')}`;
    tip.classList.add('on');
    const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    let x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8);
    let y = r.top - h - 10;
    if (y < 8) y = r.bottom + 10;
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }
  const hideTip = () => tip?.classList.remove('on');
  document.addEventListener('mouseover', e => { const s = e.target.closest('sup.fn'); if (s) showTip(s); });
  document.addEventListener('mouseout', e => { if (e.target.closest('sup.fn')) hideTip(); });
  document.addEventListener('focusin', e => { const s = e.target.closest && e.target.closest('sup.fn'); if (s) showTip(s); });
  document.addEventListener('focusout', hideTip);
  document.addEventListener('click', e => {
    if (store.editMode) return;
    const s = e.target.closest('sup.fn');
    s ? showTip(s) : hideTip();
  });
  window.addEventListener('scroll', hideTip, { passive: true });

  /* ---------- Toast ---------- */
  function toast(msg, ms = 2800) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('on');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('on'), ms);
  }

  /* ---------- 打印 / 导出 PDF ---------- */
  const printBtn = $('#printBtn'), printMenu = $('#printMenu');
  const toggleMenu = open => {
    if (printMenu) printMenu.classList.toggle('open', open);
    if (printBtn) printBtn.setAttribute('aria-expanded', String(open));
  };
  printBtn?.addEventListener('click', e => { e.stopPropagation(); toggleMenu(!printMenu.classList.contains('open')); });
  document.addEventListener('click', e => { if (!e.target.closest('.print-wrap')) toggleMenu(false); });

  let printRestoreState = null;
  const PDF_TITLE = '罗氏用芝-家谱数字典藏';
  let printTitlePrev = null;

  function applyPdfTitle() {
    if (printTitlePrev === null) printTitlePrev = document.title;
    document.title = PDF_TITLE;
  }
  function restorePageTitle() {
    if (printTitlePrev === null) return;
    document.title = printTitlePrev;
    printTitlePrev = null;
  }

  function preparePrintDOM() {
    if (st.vertical || store.editMode) {
      printRestoreState = { vertical: st.vertical, editMode: store.editMode };
      document.body.classList.remove('vertical', 'edit-mode');
      const printCompiled = Engine.paginateBook(store.data, { editMode: false });
      let html = '<div class="book-flow" id="bookFlow">';
      printCompiled.pages.forEach(page => { html += renderPageSheet(page, st.q, false); });
      html += '</div>';
      bookEl.innerHTML = html;
    }
  }

  function restoreAfterPrint() {
    restorePageTitle();
    document.body.dataset.printScope = 'all';
    $$('.print-target').forEach(el => el.classList.remove('print-target'));
    if (printRestoreState) {
      document.body.classList.toggle('vertical', printRestoreState.vertical);
      document.body.classList.toggle('edit-mode', printRestoreState.editMode);
      printRestoreState = null;
      renderBook();
    }
  }

  function doPrint(scope) {
    toggleMenu(false);
    $$('.print-target').forEach(el => el.classList.remove('print-target'));
    preparePrintDOM();

    if (scope === 'page-with-cover' || scope === 'page-only') {
      const sheets = $$('.book-sheet');
      let targetSheet = cur.sec
        ? sheets.find(sh => sh.dataset.sec === cur.sec || sh.id === 'sec-' + cur.sec)
        : null;
      if (!targetSheet) {
        const viewMid = window.innerHeight / 2;
        let minDiff = Infinity;
        sheets.forEach(sh => {
          const r = sh.getBoundingClientRect();
          const diff = Math.abs(r.top + r.height / 2 - viewMid);
          if (diff < minDiff) { minDiff = diff; targetSheet = sh; }
        });
      }
      if (targetSheet) targetSheet.classList.add('print-target');
    }

    document.body.dataset.printScope = scope;
    applyPdfTitle();
    toast('已启动横排打印，可选择“另存为 PDF”输出');
    setTimeout(() => window.print(), 250);
  }

  printMenu?.addEventListener('click', e => { const b = e.target.closest('[data-scope]'); if (b) doPrint(b.dataset.scope); });
  window.addEventListener('beforeprint', () => { applyPdfTitle(); preparePrintDOM(); });
  window.addEventListener('afterprint', restoreAfterPrint);

  /* ---------- 进度条 / 回顶 ---------- */
  let ticking = false;
  const onScroll = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      if (st.vertical) {
        if (bookEl) {
          const max = Math.max(1, bookEl.scrollWidth - bookEl.clientWidth);
          const p = Math.min(1, Math.abs(bookEl.scrollLeft) / max);
          const pr = $('#progress');
          if (pr) pr.style.width = (p * 100).toFixed(2) + '%';
        }
      } else {
        const h = document.documentElement;
        const p = h.scrollTop / Math.max(1, h.scrollHeight - h.clientHeight);
        const pr = $('#progress');
        if (pr) pr.style.width = (p * 100).toFixed(2) + '%';
        const tt = $('#toTop');
        if (tt) tt.classList.toggle('show', h.scrollTop > 900);
      }
      ticking = false;
    });
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  bookEl?.addEventListener('scroll', onScroll, { passive: true });
  $('#toTop')?.addEventListener('click', () => goto('top'));

  /* ---------- 暴露公共 API 给 editor.js / auth.js ---------- */
  window.BookApp = {
    store,
    boot,
    lock,
    markSavedAsBase,
    mutate,
    undo,
    resetToBase,
    replaceBook,
    setEditMode,
    refreshAll,
    toast,
    esc,
    onUpdate(fn) { listeners.add(fn); }
  };

  /* ---------- 先应用主题与字体偏好，待 auth.js 验权成功后再调用 boot(bookData) ---------- */
  applyView();
})();
