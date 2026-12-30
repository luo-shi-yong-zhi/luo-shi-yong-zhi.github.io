/* ==========================================================================
   羅氏用芝 web · 无后端在线编辑与下载保存模块（editor.js）
   流程：
   1. 开启「编辑」模式 -> 点击页面任意段落、章标题、封面或九代袱子即可就地修改；
   2. 所有修改即时生效并自动写入 localStorage（刷新不丢），支持多步撤销；
   3. 点击「下载 data.js」，用下载的文件替换本地 web/data/data.js 即永久保存；
   4. 亦支持「下载 .txt」反向同步回整理版文本，以及「导入」本地 data.js / .txt。
   ========================================================================== */
(() => {
  'use strict';

  const App = window.BookApp;
  const Engine = window.BookEngine;
  if (!App || !Engine) return;

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = App.esc;

  const editModeBtn = $('#editModeBtn');
  const editModeLabel = $('#editModeLabel');
  const dirtyDot = $('#dirtyDot');
  const editBar = $('#editBar');
  const editStateBadge = $('#editStateBadge');
  const editStateHint = $('#editStateHint');
  const ebUndoBtn = $('#ebUndoBtn');
  const ebResetBtn = $('#ebResetBtn');
  const ebNotesBtn = $('#ebNotesBtn');
  const ebBookMetaBtn = $('#ebBookMetaBtn');
  const ebImportBtn = $('#ebImportBtn');
  const ebImportFile = $('#ebImportFile');
  const ebDownloadTxtBtn = $('#ebDownloadTxtBtn');
  const ebDownloadDataBtn = $('#ebDownloadDataBtn');
  const ebSaveGithubBtn = $('#ebSaveGithubBtn');

  const drawer = $('#editDrawer');
  const backdrop = $('#edBackdrop');
  const edTitle = $('#edTitle');
  const edSub = $('#edSub');
  const edBody = $('#edBody');
  const edFoot = $('#edFoot');
  const edCloseBtn = $('#edCloseBtn');

  let activeHighlight = null;
  let activeModalClose = null;

  /* ---------- 自定义宣纸风弹窗（替代全部原生 prompt / confirm） ---------- */
  function showCustomDialog(opts) {
    if (activeModalClose) activeModalClose(opts.mode === 'prompt' ? null : false);
    return new Promise(resolve => {
      const wrap = document.createElement('div');
      wrap.className = 'ed-modal-backdrop';
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-modal', 'true');

      const badgeHTML = opts.badge ? `<span class="ed-modal-badge">${esc(opts.badge)}</span>` : '';
      const msgHTML = opts.message ? `<p class="ed-modal-msg">${esc(opts.message)}</p>` : '';
      const fieldHTML = opts.mode === 'prompt'
        ? (opts.multiline
          ? `<textarea class="ed-modal-textarea" id="edModalField" placeholder="${esc(opts.placeholder || '')}">${esc(opts.defaultValue || '')}</textarea>
             <p class="ed-modal-tip">支持换行；按 Ctrl/⌘ + Enter 快速确定，Esc 取消</p>`
          : `<input class="ed-modal-input" id="edModalField" type="text" value="${esc(opts.defaultValue || '')}" placeholder="${esc(opts.placeholder || '')}">`)
        : '';

      const okCls = opts.danger ? 'eb-btn eb-danger-solid' : 'eb-btn eb-primary';
      wrap.innerHTML = `
        <div class="ed-modal">
          <div class="ed-modal-head">
            <div class="ed-modal-title-wrap">
              ${badgeHTML}
              <h4 class="ed-modal-title">${esc(opts.title || '提示')}</h4>
            </div>
            <button type="button" class="ed-close" data-modal-cancel aria-label="关闭弹窗">✕</button>
          </div>
          <div class="ed-modal-body">
            ${msgHTML}
            ${fieldHTML}
          </div>
          <div class="ed-modal-foot">
            <button type="button" class="eb-btn" data-modal-cancel>${esc(opts.cancelText || '取消')}</button>
            <button type="button" class="${okCls}" data-modal-ok>${esc(opts.confirmText || '确定')}</button>
          </div>
        </div>`;

      document.body.appendChild(wrap);
      requestAnimationFrame(() => wrap.classList.add('open'));

      const field = wrap.querySelector('#edModalField');
      const okBtn = wrap.querySelector('[data-modal-ok]');
      const cancelBtns = wrap.querySelectorAll('[data-modal-cancel]');

      let settled = false;
      const finish = val => {
        if (settled) return;
        settled = true;
        activeModalClose = null;
        document.removeEventListener('keydown', onKey, true);
        wrap.classList.remove('open');
        setTimeout(() => wrap.remove(), 180);
        resolve(val);
      };
      activeModalClose = finish;

      const submit = () => {
        if (opts.mode === 'prompt') {
          finish(field ? field.value : '');
        } else {
          finish(true);
        }
      };

      const onKey = e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          finish(opts.mode === 'prompt' ? null : false);
        } else if (e.key === 'Enter') {
          if (opts.mode === 'prompt' && opts.multiline) {
            if (e.metaKey || e.ctrlKey) { e.preventDefault(); submit(); }
          } else {
            e.preventDefault();
            submit();
          }
        }
      };
      document.addEventListener('keydown', onKey, true);

      okBtn?.addEventListener('click', submit);
      cancelBtns.forEach(b => b.addEventListener('click', () => finish(opts.mode === 'prompt' ? null : false)));
      wrap.addEventListener('click', e => {
        if (e.target === wrap) finish(opts.mode === 'prompt' ? null : false);
      });

      if (field) {
        field.focus();
        field.select();
      } else {
        okBtn?.focus();
      }
    });
  }

  const askPrompt = opts => showCustomDialog({ ...opts, mode: 'prompt' });
  const askConfirm = opts => showCustomDialog({ ...opts, mode: 'confirm' });
  App.askPrompt = askPrompt;
  App.askConfirm = askConfirm;

  /* ---------- 编辑条状态同步 ---------- */
  function syncBar() {
    const { ready, editMode, dirty, undoStack, externalDiskUpdated } = App.store;
    if (!ready) {
      editBar.hidden = true;
      dirtyDot.hidden = true;
      closeDrawer();
      return;
    }
    editModeLabel.textContent = editMode ? '退出编辑' : '编辑';
    dirtyDot.hidden = !dirty;
    editBar.hidden = !editMode && !dirty;

    if (dirty) {
      editStateBadge.textContent = '有未保存修改';
      editStateBadge.classList.add('is-dirty');
      editStateHint.textContent = externalDiskUpdated
        ? '提示：远端 data/data.js 已有新版本，当前显示本地暂存草稿；可点「保存到 GitHub」覆盖或「恢复原版」载入最新版'
        : '改动已暂存浏览器本地；完成后点击「保存到 GitHub」直存主仓库，或「下载 data.js」本地备份';
    } else {
      editStateBadge.textContent = '编辑模式';
      editStateBadge.classList.remove('is-dirty');
      editStateHint.textContent = '点击任意段落、章节标题、封面或九代袱子即可修改；自动暂存本地';
    }

    ebUndoBtn.disabled = undoStack.length === 0;
    ebResetBtn.disabled = !dirty;
    if (ebSaveGithubBtn) ebSaveGithubBtn.disabled = !dirty;
  }

  App.onUpdate(syncBar);
  syncBar();

  /* ---------- 抽屉开关 ---------- */
  function openDrawer(title, sub, bodyHTML, footHTML, onMount) {
    edTitle.textContent = title;
    edSub.textContent = sub || '';
    edBody.innerHTML = bodyHTML;
    edFoot.innerHTML = footHTML || '';
    backdrop.hidden = false;
    drawer.setAttribute('aria-hidden', 'false');
    drawer.classList.add('open');
    if (onMount) onMount();
  }

  function closeDrawer() {
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
    backdrop.hidden = true;
    if (activeHighlight) {
      activeHighlight.classList.remove('is-editing-target');
      activeHighlight = null;
    }
  }

  edCloseBtn?.addEventListener('click', closeDrawer);
  backdrop?.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !activeModalClose && drawer.classList.contains('open')) closeDrawer();
  });

  function highlightEl(el) {
    if (activeHighlight) activeHighlight.classList.remove('is-editing-target');
    activeHighlight = el;
    if (el) el.classList.add('is-editing-target');
  }

  /* ---------- 1. 段落就地编辑面板 ---------- */
  function openItemEditor(chIdx, itemIdx, triggerEl) {
    const ch = App.store.data.chapters[chIdx];
    if (!ch || !ch.items || !ch.items[itemIdx]) return;
    const item = ch.items[itemIdx];
    highlightEl(triggerEl);

    const noteKeys = Object.keys(App.store.data.notes || {});
    const notePills = noteKeys.slice(0, 25).map(k =>
      `<button type="button" class="ed-pill" data-insert-mark="${k}" title="${esc(App.store.data.notes[k] || '')}">${k}</button>`
    ).join('');

    openDrawer(
      `编辑段落（${ch.name}）`,
      `第 ${itemIdx + 1} / ${ch.items.length} 段`,
      `
        <div class="ed-field">
          <label for="edItemType">段落样式</label>
          <select id="edItemType" class="ed-select">
            <option value="para" ${item.type === 'para' ? 'selected' : ''}>普通正文（首行缩进两字）</option>
            <option value="verse" ${item.type === 'verse' ? 'selected' : ''}>诗句 / 字派 / 对联（居中楷体）</option>
            <option value="label" ${item.type === 'label' ? 'selected' : ''}>小标题 / 房支标头（以 ◆ 开头自动起新页）</option>
            <option value="note" ${item.type === 'note' ? 'selected' : ''}>引言 / 备考说明（小号辅助字）</option>
          </select>
        </div>

        <div class="ed-field">
          <label for="edItemText">正文内容</label>
          <textarea id="edItemText" class="ed-textarea">${esc(item.text)}</textarea>
          <p class="ed-help">小技巧：想给某字加校勘角标，先点下方已有角标插入光标处，或点「新建下一号角标」直接新增注释。</p>
        </div>

        <div class="ed-field">
          <label>快捷插入校勘角标</label>
          <div class="ed-pill-row">
            ${notePills}
            <button type="button" class="ed-pill" id="edQuickNewNote">＋ 新建下一号角标</button>
          </div>
        </div>

        <div class="ed-field">
          <label>段落顺序与增删</label>
          <div class="ed-btn-group">
            <button type="button" class="eb-btn" id="edMoveUp" ${itemIdx === 0 ? 'disabled' : ''}>↑ 上移</button>
            <button type="button" class="eb-btn" id="edMoveDown" ${itemIdx === ch.items.length - 1 ? 'disabled' : ''}>↓ 下移</button>
            <button type="button" class="eb-btn" id="edInsertBelow">＋ 下方插新段</button>
            <button type="button" class="eb-btn eb-danger" id="edDeleteItem">删除此段</button>
          </div>
        </div>
      `,
      `
        <button type="button" class="eb-btn" id="edCancel">取消</button>
        <button type="button" class="eb-btn eb-primary" id="edSave">保存改动</button>
      `,
      () => {
        const ta = $('#edItemText');
        const sel = $('#edItemType');
        ta.focus();

        function insertAtCursor(str) {
          const start = ta.selectionStart ?? ta.value.length;
          const end = ta.selectionEnd ?? ta.value.length;
          ta.value = ta.value.slice(0, start) + str + ta.value.slice(end);
          ta.selectionStart = ta.selectionEnd = start + str.length;
          ta.focus();
        }

        $$('[data-insert-mark]', edBody).forEach(btn => {
          btn.addEventListener('click', () => insertAtCursor(btn.dataset.insertMark));
        });

        $('#edQuickNewNote')?.addEventListener('click', async () => {
          const next = Engine.nextAvailableMark(App.store.data.notes);
          if (!next) { App.toast('已达 50 条角标上限'); return; }
          const noteText = await askPrompt({
            badge: next,
            title: `新建校勘注释`,
            message: `请输入角标 ${next} 的校勘说明，确定后将自动创建并插入正文光标处：`,
            defaultValue: '这里原件作……',
            placeholder: '例如：这里原件作“某某”，今校作“某某”。',
            multiline: true,
            confirmText: '创建并插入'
          });
          if (noteText === null) return;
          const cleanNote = noteText.trim() || '待补充说明。';
          App.mutate(d => { d.notes[next] = cleanNote; });
          const newBtn = document.createElement('button');
          newBtn.type = 'button';
          newBtn.className = 'ed-pill';
          newBtn.dataset.insertMark = next;
          newBtn.title = cleanNote;
          newBtn.textContent = next;
          newBtn.addEventListener('click', () => insertAtCursor(next));
          $('#edQuickNewNote')?.before(newBtn);
          insertAtCursor(next);
          App.toast(`已创建注释 ${next} 并插入正文`);
        });

        $('#edMoveUp')?.addEventListener('click', () => {
          if (itemIdx <= 0) return;
          App.mutate(d => {
            const arr = d.chapters[chIdx].items;
            [arr[itemIdx - 1], arr[itemIdx]] = [arr[itemIdx], arr[itemIdx - 1]];
          });
          openItemEditor(chIdx, itemIdx - 1, null);
        });

        $('#edMoveDown')?.addEventListener('click', () => {
          if (itemIdx >= ch.items.length - 1) return;
          App.mutate(d => {
            const arr = d.chapters[chIdx].items;
            [arr[itemIdx + 1], arr[itemIdx]] = [arr[itemIdx], arr[itemIdx + 1]];
          });
          openItemEditor(chIdx, itemIdx + 1, null);
        });

        $('#edInsertBelow')?.addEventListener('click', () => {
          App.mutate(d => {
            d.chapters[chIdx].items.splice(itemIdx + 1, 0, { type: 'para', text: '（在此输入新段落内容）' });
          });
          openItemEditor(chIdx, itemIdx + 1, null);
          App.toast('已在下方插入新段');
        });

        $('#edDeleteItem')?.addEventListener('click', async () => {
          const ok = await askConfirm({
            title: '删除此段',
            message: '确认删除这一段内容吗？删除后仍可点击顶部「撤销」找回。',
            confirmText: '确认删除',
            danger: true
          });
          if (!ok) return;
          App.mutate(d => { d.chapters[chIdx].items.splice(itemIdx, 1); });
          closeDrawer();
          App.toast('已删除段落');
        });

        $('#edCancel')?.addEventListener('click', closeDrawer);
        $('#edSave')?.addEventListener('click', () => {
          const newText = ta.value.trim();
          const newType = sel.value;
          if (!newText) { App.toast('段落内容不能为空'); return; }
          App.mutate(d => {
            d.chapters[chIdx].items[itemIdx] = { type: newType, text: newText };
          });
          closeDrawer();
          App.toast('段落已更新并暂存本地');
        });
      }
    );
  }

  /* ---------- 2. 九代袱子封签编辑面板 ---------- */
  function openFuziEditor(chIdx, pktIdx, triggerEl) {
    const ch = App.store.data.chapters[chIdx];
    if (!ch || !ch.packets || !ch.packets[pktIdx]) return;
    const pkt = ch.packets[pktIdx];
    highlightEl(triggerEl);

    const signFull = [
      pkt.signPrefix || '',
      (pkt.signSplit && pkt.signSplit.length === 2) ? `${pkt.signSplit[0]}、${pkt.signSplit[1]}` : '',
      pkt.signSuffix || ''
    ].join('');

    openDrawer(
      `编辑袱子封签 #${pktIdx + 1}`,
      `${pkt.title || ''} · 第十章九代袱子本`,
      `
        <div class="ed-row-2">
          <div class="ed-field">
            <label for="fzType">封签形制</label>
            <select id="fzType" class="ed-select">
              <option value="couple" ${pkt.type === 'couple' ? 'selected' : ''}>考妣双亲（双魂）</option>
              <option value="three_spouse" ${pkt.type === 'three_spouse' ? 'selected' : ''}>一考二妣（品魂）</option>
              <option value="single" ${pkt.type === 'single' ? 'selected' : ''}>单先人（正魂）</option>
            </select>
          </div>
          <div class="ed-field">
            <label for="fzTag">尊称（上 / 椿）</label>
            <input id="fzTag" class="ed-input" value="${esc(pkt.tag || '上')}">
          </div>
        </div>

        <div class="ed-field">
          <label for="fzCause">最右列 · 事由（如：上中下元会，寄钱具偹冥财共几封奉。）</label>
          <input id="fzCause" class="ed-input" value="${esc(pkt.cause || '')}">
        </div>

        <div class="ed-row-2">
          <div class="ed-field">
            <label for="fzTitle">主尊称谓（如：故太祖）</label>
            <input id="fzTitle" class="ed-input" value="${esc(pkt.title || '')}">
          </div>
          <div class="ed-field" id="fzSurnameWrap">
            <label for="fzSurname">合姓（如：羅 / 陳）</label>
            <input id="fzSurname" class="ed-input" value="${esc(pkt.surname || '羅')}">
          </div>
        </div>

        <div class="ed-row-2" id="fzCoupleWrap">
          <div class="ed-field">
            <label for="fzKao">考名（如：某甲）</label>
            <input id="fzKao" class="ed-input" value="${esc(pkt.kaoName || '')}">
          </div>
          <div class="ed-field">
            <label for="fzBi">妣氏（双妣用顿号分隔，如：某、某氏）</label>
            <input id="fzBi" class="ed-input" value="${esc(pkt.biName || '')}">
          </div>
        </div>

        <div class="ed-row-2" id="fzSingleWrap">
          <div class="ed-field">
            <label for="fzPerson">单先人姓名（如：某氏 / 某公）</label>
            <input id="fzPerson" class="ed-input" value="${esc(pkt.person || '')}">
          </div>
          <div class="ed-field">
            <label for="fzElderSuffix">老后称谓（安人 / 大人）</label>
            <input id="fzElderSuffix" class="ed-input" value="${esc(pkt.elderSuffix || '安人')}">
          </div>
        </div>

        <div class="ed-field">
          <label for="fzReceiver">收用语（如：双魂名下收用。）</label>
          <input id="fzReceiver" class="ed-input" value="${esc(pkt.receiver || '')}">
        </div>

        <div class="ed-field">
          <label for="fzSign">落款（含单字顿号并列如“甲、乙”将自动双列排布；其余单列直书；若已在事由列署名可留空）</label>
          <input id="fzSign" class="ed-input" value="${esc(signFull)}">
        </div>

        <div class="ed-row-2">
          <div class="ed-field">
            <label for="fzDiao">最左列 · 吊年号</label>
            <input id="fzDiao" class="ed-input" value="${esc(pkt.diao || '吊年号。')}">
          </div>
          <div class="ed-field">
            <label for="fzExtra">附语（可选，如：须至封者。）</label>
            <input id="fzExtra" class="ed-input" value="${esc(pkt.extra || '')}">
          </div>
        </div>

        <div class="ed-btn-group">
          <button type="button" class="eb-btn" id="fzUp" ${pktIdx === 0 ? 'disabled' : ''}>↑ 前移</button>
          <button type="button" class="eb-btn" id="fzDown" ${pktIdx === ch.packets.length - 1 ? 'disabled' : ''}>↓ 后移</button>
          <button type="button" class="eb-btn eb-danger" id="fzDel">删除此封签</button>
        </div>
      `,
      `
        <button type="button" class="eb-btn" id="edCancel">取消</button>
        <button type="button" class="eb-btn eb-primary" id="edSave">保存封签</button>
      `,
      () => {
        const typeSel = $('#fzType');
        const syncTypeFields = () => {
          const isSingle = typeSel.value === 'single';
          $('#fzCoupleWrap').style.display = isSingle ? 'none' : '';
          $('#fzSurnameWrap').style.display = isSingle ? 'none' : '';
          $('#fzSingleWrap').style.display = isSingle ? '' : 'none';
        };
        typeSel.addEventListener('change', syncTypeFields);
        syncTypeFields();

        $('#fzUp')?.addEventListener('click', () => {
          if (pktIdx <= 0) return;
          App.mutate(d => {
            const arr = d.chapters[chIdx].packets;
            [arr[pktIdx - 1], arr[pktIdx]] = [arr[pktIdx], arr[pktIdx - 1]];
            arr.forEach((p, idx) => { p.index = idx + 1; });
          });
          openFuziEditor(chIdx, pktIdx - 1, null);
        });

        $('#fzDown')?.addEventListener('click', () => {
          if (pktIdx >= ch.packets.length - 1) return;
          App.mutate(d => {
            const arr = d.chapters[chIdx].packets;
            [arr[pktIdx + 1], arr[pktIdx]] = [arr[pktIdx], arr[pktIdx + 1]];
            arr.forEach((p, idx) => { p.index = idx + 1; });
          });
          openFuziEditor(chIdx, pktIdx + 1, null);
        });

        $('#fzDel')?.addEventListener('click', async () => {
          const ok = await askConfirm({
            title: '删除此封签',
            message: `确认删除「第 ${pktIdx + 1} 具 · ${pkt.title || '袱子封签'}」吗？删除后可点顶部「撤销」找回。`,
            confirmText: '确认删除',
            danger: true
          });
          if (!ok) return;
          App.mutate(d => {
            d.chapters[chIdx].packets.splice(pktIdx, 1);
            d.chapters[chIdx].packets.forEach((p, idx) => { p.index = idx + 1; });
          });
          closeDrawer();
          App.toast('已删除封签');
        });

        $('#edCancel')?.addEventListener('click', closeDrawer);
        $('#edSave')?.addEventListener('click', () => {
          const t = typeSel.value;
          const signInput = $('#fzSign').value.trim();
          let signPrefix = '', signSplit = [], signSuffix = '';
          const sm = signInput.match(/^(.*?)([^\s，,。、])、([^\s，,。、])(.*)$/);
          if (sm) {
            signPrefix = sm[1]; signSplit = [sm[2], sm[3]]; signSuffix = sm[4];
          } else if (signInput) {
            signPrefix = signInput;
          }

          const biRaw = $('#fzBi').value.trim();
          const biParts = biRaw.replace(/氏$/, '').split('、').filter(Boolean);

          App.mutate(d => {
            const target = d.chapters[chIdx].packets[pktIdx];
            target.type = t;
            target.tag = $('#fzTag').value.trim() || '上';
            target.cause = $('#fzCause').value.trim();
            target.title = $('#fzTitle').value.trim();
            target.surname = $('#fzSurname').value.trim() || '羅';
            target.kaoName = $('#fzKao').value.trim();
            target.biName = biRaw;
            target.biNames = t === 'three_spouse' ? biParts.slice(0, 2) : [];
            target.person = $('#fzPerson').value.trim();
            target.elder = '老';
            target.elderSplit = t === 'single' ? [] : ['安', '大'];
            target.elderSuffix = t === 'single' ? ($('#fzElderSuffix').value.trim() || '安人') : '人';
            target.receiver = $('#fzReceiver').value.trim();
            target.signPrefix = signPrefix;
            target.signSplit = signSplit;
            target.signSuffix = signSuffix;
            target.diao = $('#fzDiao').value.trim();
            target.extra = $('#fzExtra').value.trim();
          });
          closeDrawer();
          App.toast('袱子封签已更新并暂存本地');
        });
      }
    );
  }

  /* ---------- 3. 校勘注释管理面板 ---------- */
  function openNotesManager() {
    const notes = App.store.data.notes || {};
    const keys = [
      ...Engine.CIRCLED_NUMS.filter(k => Object.prototype.hasOwnProperty.call(notes, k)),
      ...Object.keys(notes).filter(k => !Engine.CIRCLED_NUMS.includes(k))
    ];

    const listHTML = keys.map(k => `
      <div class="ed-card" data-note-card="${k}">
        <div class="ed-card-head">
          <span class="ed-note-mark">${k}</span>
          <button type="button" class="eb-btn eb-danger" data-del-note="${k}">删除</button>
        </div>
        <textarea class="ed-textarea" style="min-height:66px" data-note-input="${k}">${esc(notes[k])}</textarea>
      </div>`).join('');

    openDrawer(
      `校勘注释管理（共 ${keys.length} 条）`,
      '支持 ①—㊿ 共 50 条带圈角标；修改后点击底部保存',
      `
        <div class="ed-btn-group">
          <button type="button" class="eb-btn eb-primary" id="edAddNoteBtn">＋ 新增下一号注释</button>
        </div>
        <div id="edNotesList" style="display:flex;flex-direction:column;gap:10px">${listHTML}</div>
      `,
      `
        <button type="button" class="eb-btn" id="edCancel">关闭</button>
        <button type="button" class="eb-btn eb-primary" id="edSaveNotes">保存全部注释</button>
      `,
      () => {
        $('#edAddNoteBtn')?.addEventListener('click', () => {
          const next = Engine.nextAvailableMark(App.store.data.notes);
          if (!next) { App.toast('已达 50 条角标上限'); return; }
          App.mutate(d => { d.notes[next] = '这里原件作……'; });
          openNotesManager();
          App.toast(`已新增注释 ${next}，请在正文中插入该角标`);
        });

        $$('[data-del-note]', edBody).forEach(btn => {
          btn.addEventListener('click', async () => {
            const k = btn.dataset.delNote;
            const ok = await askConfirm({
              badge: k,
              title: '删除校勘注释',
              message: `确认删除注释 ${k} 吗？删除后请同步检查并清理正文中的 ${k} 角标。`,
              confirmText: '确认删除',
              danger: true
            });
            if (!ok) return;
            App.mutate(d => { delete d.notes[k]; });
            openNotesManager();
          });
        });

        $('#edCancel')?.addEventListener('click', closeDrawer);
        $('#edSaveNotes')?.addEventListener('click', () => {
          const nextNotes = {};
          $$('[data-note-input]', edBody).forEach(ta => {
            nextNotes[ta.dataset.noteInput] = ta.value.trim();
          });
          App.mutate(d => { d.notes = nextNotes; });
          closeDrawer();
          App.toast('全部校勘注释已保存并暂存本地');
        });
      }
    );
  }

  /* ---------- 4. 封面与章节标题管理面板 ---------- */
  function openBookMetaEditor(focusChIdx = null) {
    const c = App.store.data.cover || {};
    const m = App.store.data.meta || {};
    const chs = App.store.data.chapters || [];

    const chCards = chs.map((ch, idx) => `
      <div class="ed-card" ${focusChIdx === idx ? 'style="border-color:var(--red)"' : ''}>
        <div class="ed-row-2">
          <div class="ed-field">
            <label>目次序号（如 一 / 附一）</label>
            <input class="ed-input" data-ch-no="${idx}" value="${esc(ch.no)}">
          </div>
          <div class="ed-field">
            <label>侧栏简称</label>
            <input class="ed-input" data-ch-name="${idx}" value="${esc(ch.name)}">
          </div>
        </div>
        <div class="ed-field">
          <label>完整章标题（如 第一章：豫章起籍序）</label>
          <input class="ed-input" data-ch-raw="${idx}" value="${esc(ch.rawTitle || ch.name)}">
        </div>
      </div>`).join('');

    openDrawer(
      '封面书衣与章节管理',
      '修改章节名不会破坏目录跳转；目录与页码均自动动态生成',
      `
        <div class="ed-card">
          <div class="ed-row-2">
            <div class="ed-field"><label>封面主书名</label><input id="cmMainTitle" class="ed-input" value="${esc(c.mainTitle || '')}"></div>
            <div class="ed-field"><label>整理者</label><input id="cmEditor" class="ed-input" value="${esc(m.editor || '')}"></div>
          </div>
          <div class="ed-row-2">
            <div class="ed-field"><label>封面右二（如 豫章啟籍）</label><input id="cmOrigin" class="ed-input" value="${esc(c.origin || '')}"></div>
            <div class="ed-field"><label>封面装订年月</label><input id="cmFinish" class="ed-input" value="${esc(c.finishDate || '')}"></div>
          </div>
          <div class="ed-row-2">
            <div class="ed-field"><label>封面题记一（居家必用）</label><input id="cmJujia" class="ed-input" value="${esc(c.jujia || '')}"></div>
            <div class="ed-field"><label>封面题记二（袱子本①）</label><input id="cmFuzi" class="ed-input" value="${esc(c.fuzi || '')}"></div>
          </div>
        </div>

        <div class="ed-btn-group">
          <button type="button" class="eb-btn" id="edAddChapterBtn">＋ 新增正文一章</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:10px">${chCards}</div>
      `,
      `
        <button type="button" class="eb-btn" id="edCancel">取消</button>
        <button type="button" class="eb-btn eb-primary" id="edSaveMeta">保存设置</button>
      `,
      () => {
        $('#edAddChapterBtn')?.addEventListener('click', async () => {
          const title = await askPrompt({
            title: '新增正文一章',
            message: '请输入新章节标题，目录与页码将自动重新编排：',
            defaultValue: '续修记事',
            placeholder: '例如：第十一章：续修记事',
            multiline: false,
            confirmText: '新增章节'
          });
          if (!title || !title.trim()) return;
          App.mutate(d => {
            const id = `ch-${Date.now().toString(36)}`;
            const insertAt = d.chapters.findIndex(x => x.kind === 'appendix1' || x.kind === 'appendix2');
            const newCh = {
              id,
              no: '续',
              rawTitle: title.trim(),
              name: title.trim().replace(/^第[^章]+章[：:\s]*/, ''),
              kind: 'chapter',
              allowMidParaFlow: false,
              items: [{ type: 'para', text: '（在此点击编辑新章节内容）' }]
            };
            if (insertAt >= 0) d.chapters.splice(insertAt, 0, newCh);
            else d.chapters.push(newCh);
          });
          openBookMetaEditor();
          App.toast('已新增章节');
        });

        $('#edCancel')?.addEventListener('click', closeDrawer);
        $('#edSaveMeta')?.addEventListener('click', () => {
          App.mutate(d => {
            d.cover.mainTitle = $('#cmMainTitle').value.trim() || '羅氏用芝';
            d.meta.title = d.cover.mainTitle;
            d.meta.editor = $('#cmEditor').value.trim();
            d.cover.origin = $('#cmOrigin').value.trim();
            d.cover.finishDate = $('#cmFinish').value.trim();
            d.cover.jujia = $('#cmJujia').value.trim();
            d.cover.fuzi = $('#cmFuzi').value.trim();

            $$('[data-ch-raw]', edBody).forEach(inp => {
              const i = Number(inp.dataset.chRaw);
              const ch = d.chapters[i];
              if (!ch) return;
              ch.rawTitle = inp.value.trim();
              const noInp = $(`[data-ch-no="${i}"]`, edBody);
              const nameInp = $(`[data-ch-name="${i}"]`, edBody);
              if (noInp) ch.no = noInp.value.trim();
              if (nameInp) ch.name = nameInp.value.trim();
            });
          });
          closeDrawer();
          App.toast('封面与章节设置已保存');
        });
      }
    );
  }

  /* ---------- 5. 页面点击事件代理（仅编辑模式下生效） ---------- */
  $('#book')?.addEventListener('click', e => {
    if (!App.store.editMode) return;

    const addItemBtn = e.target.closest('[data-add-item-ch]');
    if (addItemBtn) {
      e.preventDefault();
      const chIdx = Number(addItemBtn.dataset.addItemCh);
      let newIdx = 0;
      App.mutate(d => {
        const arr = d.chapters[chIdx].items;
        arr.push({ type: 'para', text: '（在此输入新增段落内容）' });
        newIdx = arr.length - 1;
      });
      openItemEditor(chIdx, newIdx, null);
      return;
    }

    const addFuziBtn = e.target.closest('[data-add-fuzi-ch]');
    if (addFuziBtn) {
      e.preventDefault();
      const chIdx = Number(addFuziBtn.dataset.addFuziCh);
      let newIdx = 0;
      App.mutate(d => {
        const arr = d.chapters[chIdx].packets;
        newIdx = arr.length;
        arr.push({
          index: newIdx + 1,
          tag: '上',
          cause: '上中下元会，寄钱具偹冥财共几封奉。',
          type: 'couple',
          title: '故先祖',
          surname: '羅',
          kaoName: '某某',
          biName: '某氏',
          biNames: [],
          person: '',
          elder: '老',
          elderSplit: ['安', '大'],
          elderSuffix: '人',
          receiver: '双魂名下收用。',
          signPrefix: '祀孙',
          signSplit: [],
          signSuffix: '叩。',
          diao: '吊年号。',
          extra: ''
        });
      });
      openFuziEditor(chIdx, newIdx, null);
      return;
    }

    const fuziEl = e.target.closest('[data-edit-fuzi]');
    if (fuziEl) {
      e.preventDefault();
      openFuziEditor(Number(fuziEl.dataset.editCh), Number(fuziEl.dataset.editFuzi), fuziEl);
      return;
    }

    const itemEl = e.target.closest('[data-edit-item]');
    if (itemEl) {
      e.preventDefault();
      openItemEditor(Number(itemEl.dataset.editCh), Number(itemEl.dataset.editItem), itemEl);
      return;
    }

    const headEl = e.target.closest('[data-edit-ch-head]');
    if (headEl) {
      e.preventDefault();
      openBookMetaEditor(Number(headEl.dataset.editChHead));
      return;
    }

    const coverEl = e.target.closest('[data-edit-cover]');
    if (coverEl) {
      e.preventDefault();
      openBookMetaEditor(null);
    }
  });

  /* ---------- 6. 下载 data.js / 下载 .txt / 导入文件 ---------- */
  function triggerDownload(filename, content, mime = 'text/plain;charset=utf-8') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  editModeBtn?.addEventListener('click', () => {
    const next = !App.store.editMode;
    App.setEditMode(next);
    if (!next) closeDrawer();
    App.toast(next ? '已进入编辑模式：点击页面任意文字或袱子即可修改' : '已退出编辑模式');
  });

  ebNotesBtn?.addEventListener('click', openNotesManager);
  ebBookMetaBtn?.addEventListener('click', () => openBookMetaEditor(null));

  ebUndoBtn?.addEventListener('click', () => {
    if (App.undo()) {
      closeDrawer();
      App.toast('已撤销上一步修改');
    }
  });

  ebResetBtn?.addEventListener('click', async () => {
    const ok = await askConfirm({
      title: '恢复为远端原版',
      message: '确认清除浏览器中的暂存草稿，恢复为当前从主仓库载入的 data/data.js 原版吗？（此操作也可通过「撤销」找回）',
      confirmText: '确认恢复',
      danger: true
    });
    if (!ok) return;
    App.resetToBase();
    closeDrawer();
    App.toast('已恢复为远端原版数据');
  });

  ebSaveGithubBtn?.addEventListener('click', async () => {
    if (!window.BookAuth || !window.BookAuth.session.authorized) {
      App.toast('尚未通过 GitHub 授权，请先授权登录');
      return;
    }
    const msg = await askPrompt({
      title: '保存到 GitHub 主仓库',
      message: `将直接提交更新至 ${window.BookAuth.session.repo}（${window.BookAuth.session.branch} 分支）的 ${window.BookAuth.session.path}，请输入符合 Git 提交规范的说明（未填前缀将自动补全 docs(data):）：`,
      defaultValue: 'docs(data): 在线修谱更新家谱数据',
      placeholder: '例如：docs(data): 校订第七章生卒年庚',
      multiline: false,
      confirmText: '确认提交'
    });
    if (msg === null) return;
    const prevText = ebSaveGithubBtn.textContent;
    ebSaveGithubBtn.disabled = true;
    ebSaveGithubBtn.textContent = '提交中…';
    try {
      await window.BookAuth.saveToGitHub(App.store.data, msg.trim());
      App.markSavedAsBase();
      closeDrawer();
      App.toast('已成功提交保存到 GitHub 主仓库！', 4000);
    } catch (err) {
      App.toast(err.message || '提交失败', 4800);
    } finally {
      ebSaveGithubBtn.textContent = prevText;
      syncBar();
    }
  });

  ebDownloadDataBtn?.addEventListener('click', () => {
    const js = Engine.serializeBookToDataJs(App.store.data);
    triggerDownload('data.js', js, 'application/javascript;charset=utf-8');
    App.toast('已下载新版 data.js！可覆盖主仓库 data/data.js 作备份保存', 4500);
  });

  ebDownloadTxtBtn?.addEventListener('click', () => {
    const txt = Engine.serializeBookToTxt(App.store.data);
    triggerDownload('罗氏用芝-整理版本.txt', txt, 'text/plain;charset=utf-8');
    App.toast('已同步导出整理版本 .txt，可直接覆盖仓库根目录同名文本', 4000);
  });

  ebImportBtn?.addEventListener('click', () => ebImportFile?.click());
  ebImportFile?.addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      let imported = null;
      if (file.name.endsWith('.txt')) {
        imported = Engine.parseTxtToBook(text, { source: file.name });
      } else if (file.name.endsWith('.json')) {
        imported = JSON.parse(text);
      } else {
        // 解析 data.js（提取 JSON 主体）
        const m = text.match(/const\s+data\s*=\s*(\{[\s\S]*\})\s*;\s*if\s*\(\s*typeof\s+window/);
        if (!m) throw new Error('无法识别该 data.js 的结构，请确认是 web 生成的 data.js');
        imported = JSON.parse(m[1]);
      }
      if (!imported || !Array.isArray(imported.chapters)) {
        throw new Error('文件缺少有效的 chapters 数据');
      }
      App.replaceBook(imported);
      closeDrawer();
      App.toast(`已成功导入《${file.name}》并暂存本地`);
    } catch (err) {
      App.toast(`导入失败：${err.message || err}`, 4000);
    }
  });
})();
