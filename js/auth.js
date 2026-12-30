/* ==========================================================================
   羅氏用芝 web · GitHub Token 授权校验与私有数据仓库读写模块（auth.js）
   双仓分离架构：
   - 前端仓库（web/）：仅存放公开静态壳，不含任何家族数据
   - 私有主仓库：存放 data/data.js；网页启动时读取 localStorage 中的 GitHub Token，
     直连 GitHub 官方 API 校验权限并拉取数据；无权限则立即清空本地授权并提示重新登录。
   ========================================================================== */
(() => {
  'use strict';

  const App = window.BookApp;
  const Engine = window.BookEngine;
  if (!App || !Engine) return;

  const AUTH_KEY = 'luoshi-yongzhi:gh-auth';
  const DRAFT_KEY = 'luoshi-yongzhi-v2:draft';

  const DEFAULT_CONFIG = {
    repo: 'luo-shi-yong-zhi/luo-shi-yong-zhi',
    branch: 'master',
    path: 'data/data.js'
  };

  const $ = (s, r = document) => r.querySelector(s);

  const authGate = $('#authGate');
  const authForm = $('#authForm');
  const authTokenInput = $('#authTokenInput');
  const authEyeBtn = $('#authEyeBtn');
  const authRepoInput = $('#authRepoInput');
  const authBranchInput = $('#authBranchInput');
  const authPathInput = $('#authPathInput');
  const authSubmitBtn = $('#authSubmitBtn');
  const authBanner = $('#authBanner');
  const authRetryRow = $('#authRetryRow');
  const authRetryBtn = $('#authRetryBtn');
  const authForgetBtn = $('#authForgetBtn');
  const shareAuthBtn = $('#shareAuthBtn');
  const clearAuthBtn = $('#clearAuthBtn');

  /* 当前已通过校验的会话状态（仅驻留内存 + localStorage） */
  const session = {
    authorized: false,
    token: '',
    repo: DEFAULT_CONFIG.repo,
    branch: DEFAULT_CONFIG.branch,
    path: DEFAULT_CONFIG.path,
    sha: ''
  };

  /* ---------- UTF-8 Base64 编解码 & 纯 JSON 解析（严禁 eval） ---------- */
  function decodeBase64Utf8(b64) {
    const bin = atob(String(b64 || '').replace(/\s+/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }

  function encodeBase64Utf8(str) {
    const bytes = new TextEncoder().encode(String(str || ''));
    let bin = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return btoa(bin);
  }

  function parseDataJsText(rawText) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) throw new Error('远端数据文件为空');
    if (trimmed.startsWith('{')) return JSON.parse(trimmed);
    const m = trimmed.match(/const\s+data\s*=\s*(\{[\s\S]*\})\s*;\s*if\s*\(\s*typeof\s+window/);
    if (!m) throw new Error('无法识别远端 data.js 结构，请确认指向正确的 data/data.js');
    return JSON.parse(m[1]);
  }

  function normalizeRepo(raw) {
    const s = String(raw || '').trim()
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, '');
    const parts = s.split('/').filter(Boolean);
    if (parts.length !== 2) throw new Error('仓库格式应为 用户名/仓库名（如 luo-shi-yong-zhi/luo-shi-yong-zhi）');
    return `${parts[0]}/${parts[1]}`;
  }

  function normalizePath(raw) {
    return String(raw || '').trim().replace(/^\/+/, '') || DEFAULT_CONFIG.path;
  }

  /* ---------- localStorage 读写 ---------- */
  function readStoredAuth() {
    try {
      const raw = localStorage.getItem(AUTH_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.token !== 'string' || !parsed.token.trim()) return null;
      return {
        token: parsed.token.trim(),
        repo: parsed.repo || DEFAULT_CONFIG.repo,
        branch: parsed.branch || DEFAULT_CONFIG.branch,
        path: parsed.path || DEFAULT_CONFIG.path
      };
    } catch (_) {
      return null;
    }
  }

  function writeStoredAuth(cfg) {
    try {
      localStorage.setItem(AUTH_KEY, JSON.stringify({
        token: cfg.token,
        repo: cfg.repo,
        branch: cfg.branch,
        path: cfg.path,
        savedAt: Date.now()
      }));
    } catch (_) { /* ignore */ }
  }

  function clearStoredAuth(alsoClearDraft = true) {
    try {
      localStorage.removeItem(AUTH_KEY);
      if (alsoClearDraft) localStorage.removeItem(DRAFT_KEY);
    } catch (_) { /* ignore */ }
  }

  /* ---------- URL Token 读取 / 写入 / 清理 ---------- */
  function readUrlAuth(fallbackCfg) {
    try {
      const params = new URLSearchParams(window.location.search);
      const token = (params.get('token') || '').trim();
      if (!token) return null;
      const base = fallbackCfg || DEFAULT_CONFIG;
      return {
        token,
        repo: (params.get('repo') || '').trim() || base.repo || DEFAULT_CONFIG.repo,
        branch: (params.get('branch') || '').trim() || base.branch || DEFAULT_CONFIG.branch,
        path: (params.get('path') || '').trim() || base.path || DEFAULT_CONFIG.path
      };
    } catch (_) {
      return null;
    }
  }

  function buildShareUrl() {
    const url = new URL(window.location.href);
    url.searchParams.set('token', session.token);
    if (session.repo && session.repo !== DEFAULT_CONFIG.repo) {
      url.searchParams.set('repo', session.repo);
    } else {
      url.searchParams.delete('repo');
    }
    if (session.branch && session.branch !== DEFAULT_CONFIG.branch) {
      url.searchParams.set('branch', session.branch);
    } else {
      url.searchParams.delete('branch');
    }
    if (session.path && session.path !== DEFAULT_CONFIG.path) {
      url.searchParams.set('path', session.path);
    } else {
      url.searchParams.delete('path');
    }
    return url.toString();
  }

  function clearUrlToken() {
    try {
      const url = new URL(window.location.href);
      if (!url.searchParams.has('token')) return;
      url.searchParams.delete('token');
      url.searchParams.delete('repo');
      url.searchParams.delete('branch');
      url.searchParams.delete('path');
      window.history.replaceState(null, '', url.toString());
    } catch (_) { /* ignore */ }
  }

  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) { /* fallback below */ }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (_) {
      return false;
    }
  }

  /* ---------- UI 提示与锁定状态 ---------- */
  function setBanner(type, text, loading = false) {
    if (!authBanner) return;
    if (!text) {
      authBanner.hidden = true;
      authBanner.innerHTML = '';
      authBanner.className = 'auth-banner';
      return;
    }
    authBanner.hidden = false;
    authBanner.className = `auth-banner ${type === 'error' ? 'is-error' : 'is-info'}`;
    authBanner.innerHTML = `${loading ? '<span class="auth-spinner" aria-hidden="true"></span>' : ''}<span>${App.esc(text)}</span>`;
  }

  function setBusy(busy, label = '进入') {
    if (!authSubmitBtn) return;
    authSubmitBtn.disabled = busy;
    authSubmitBtn.textContent = label;
    if (authTokenInput) authTokenInput.disabled = busy;
  }

  function fillFormDefaults(cfg) {
    if (authRepoInput) authRepoInput.value = (cfg && cfg.repo) || DEFAULT_CONFIG.repo;
    if (authBranchInput) authBranchInput.value = (cfg && cfg.branch) || DEFAULT_CONFIG.branch;
    if (authPathInput) authPathInput.value = (cfg && cfg.path) || DEFAULT_CONFIG.path;
  }

  function enterLockedView(message = '', type = 'info', showRetry = false) {
    session.authorized = false;
    session.sha = '';
    if (shareAuthBtn) shareAuthBtn.hidden = true;
    if (clearAuthBtn) clearAuthBtn.hidden = true;
    App.lock();
    document.body.classList.add('auth-locked');
    if (authGate) authGate.setAttribute('aria-hidden', 'false');
    if (authRetryRow) authRetryRow.hidden = !showRetry;
    setBanner(type, message, false);
    setBusy(false);
    if (!showRetry && authTokenInput) {
      authTokenInput.value = '';
      setTimeout(() => authTokenInput.focus(), 50);
    }
  }

  function enterAuthorizedView(bookData, cfg, sha) {
    session.authorized = true;
    session.token = cfg.token;
    session.repo = cfg.repo;
    session.branch = cfg.branch;
    session.path = cfg.path;
    session.sha = sha || '';

    writeStoredAuth(cfg);
    document.body.classList.remove('auth-locked');
    if (authGate) authGate.setAttribute('aria-hidden', 'true');
    if (shareAuthBtn) shareAuthBtn.hidden = false;
    if (clearAuthBtn) clearAuthBtn.hidden = false;
    if (authRetryRow) authRetryRow.hidden = true;
    setBanner('', '');
    setBusy(false);
    App.boot(bookData);
  }

  /* ---------- GitHub Contents API：鉴权并拉取私有仓库数据 ---------- */
  async function fetchRemoteBook(cfg) {
    const repo = normalizeRepo(cfg.repo);
    const branch = String(cfg.branch || DEFAULT_CONFIG.branch).trim() || DEFAULT_CONFIG.branch;
    const filePath = normalizePath(cfg.path);
    const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
    const url = `https://api.github.com/repos/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`;

    const headers = {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${cfg.token}`,
      'X-GitHub-Api-Version': '2022-11-28'
    };

    let res;
    try {
      res = await fetch(url, { method: 'GET', headers, cache: 'no-store' });
    } catch (netErr) {
      const err = new Error('网络异常，请检查网络连接后重试。');
      err.kind = 'network';
      throw err;
    }

    if (res.status === 401 || res.status === 403 || res.status === 404) {
      const err = new Error('凭证无效或无访问权限，请重新输入。');
      err.kind = 'auth';
      throw err;
    }
    if (!res.ok) {
      const err = new Error(`服务响应异常（${res.status}），请稍后重试。`);
      err.kind = 'http';
      throw err;
    }

    const payload = await res.json();
    let rawText = '';
    if (payload && payload.content && payload.encoding === 'base64') {
      rawText = decodeBase64Utf8(payload.content);
    } else if (payload && payload.git_url) {
      // 超大文件（>1MB）兜底：通过 Git Blob API 拉取完整内容
      const blobRes = await fetch(payload.git_url, { method: 'GET', headers, cache: 'no-store' });
      if (!blobRes.ok) throw new Error(`拉取数据文件内容失败（HTTP ${blobRes.status}）`);
      const blobData = await blobRes.json();
      rawText = decodeBase64Utf8(blobData.content || '');
    } else {
      throw new Error('GitHub 返回中未包含有效的数据内容');
    }

    const bookData = parseDataJsText(rawText);
    if (!bookData || !Array.isArray(bookData.chapters)) {
      throw new Error('数据文件缺少有效的 chapters 内容');
    }

    return {
      bookData,
      sha: payload.sha || '',
      normalized: { token: cfg.token, repo, branch, path: filePath }
    };
  }

  const CONVENTIONAL_COMMIT_RE = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^)]+\))?!?:\s+/i;

  function formatCommitMessage(raw) {
    const text = String(raw || '').trim();
    if (!text) return 'docs(data): 在线修谱更新家谱数据';
    if (CONVENTIONAL_COMMIT_RE.test(text)) return text;
    return `docs(data): ${text}`;
  }

  /* ---------- GitHub Contents API：将在线编辑结果直接提交回私有主仓库 ---------- */
  async function saveToGitHub(bookData, commitMessage) {
    if (!session.authorized || !session.token) {
      throw new Error('尚未通过 GitHub 授权，请重新登录');
    }
    const encodedPath = session.path.split('/').map(encodeURIComponent).join('/');
    const url = `https://api.github.com/repos/${session.repo}/contents/${encodedPath}`;
    const jsContent = Engine.serializeBookToDataJs(bookData);

    const body = {
      message: formatCommitMessage(commitMessage),
      content: encodeBase64Utf8(jsContent),
      branch: session.branch
    };
    if (session.sha) body.sha = session.sha;

    let res;
    try {
      res = await fetch(url, {
        method: 'PUT',
        headers: {
          'Accept': 'application/vnd.github+json',
          'Authorization': `Bearer ${session.token}`,
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28'
        },
        body: JSON.stringify(body)
      });
    } catch (_) {
      throw new Error('网络异常，未能提交到 GitHub，你的修改仍安全暂存在本地浏览器中');
    }

    if (res.status === 401) {
      clearStoredAuth(false);
      enterLockedView('访问凭证已失效，你的草稿仍在本地暂存中，请重新输入凭证后再保存。', 'error', false);
      throw new Error('凭证已失效，请重新登录');
    }
    if (res.status === 403) {
      throw new Error('当前凭证仅有只读权限，无法在线保存；请更换可写凭证，或点击「下载 data.js」手动保存');
    }
    if (res.status === 409 || res.status === 422) {
      throw new Error('远端数据已被更新（版本冲突），请先刷新页面拉取最新版或下载 data.js 手动合并');
    }
    if (!res.ok) {
      let detail = '';
      try { const j = await res.json(); detail = j.message ? `：${j.message}` : ''; } catch (_) {}
      throw new Error(`提交失败（HTTP ${res.status}${detail}）`);
    }

    const saved = await res.json();
    if (saved && saved.content && saved.content.sha) {
      session.sha = saved.content.sha;
    }
    return saved;
  }

  /* ---------- 启动自动校验流程（优先检查 URL token，其次 localStorage） ---------- */
  async function verifyStoredSession() {
    const stored = readStoredAuth();
    const fromUrl = readUrlAuth(stored);
    const active = fromUrl || stored;
    fillFormDefaults(active || DEFAULT_CONFIG);
    if (!active) {
      enterLockedView('', 'info', false);
      return;
    }

    if (authRetryRow) authRetryRow.hidden = true;
    setBanner('info', '正在载入…', true);
    setBusy(true, '载入中…');

    try {
      const { bookData, sha, normalized } = await fetchRemoteBook(active);
      enterAuthorizedView(bookData, normalized, sha);
    } catch (err) {
      if (err.kind === 'auth') {
        // 无权限或 Token 失效 -> 立即清空本地授权与无效 URL token 并提示重新授权
        clearUrlToken();
        clearStoredAuth(true);
        enterLockedView(err.message, 'error', false);
      } else {
        // 网络不可达 -> 保持锁屏不泄露数据，提供重试或清空本地按钮
        enterLockedView(err.message || '校验失败，请检查网络或重新授权。', 'error', true);
      }
    }
  }

  /* ---------- 手动登录提交 ---------- */
  authForm?.addEventListener('submit', async e => {
    e.preventDefault();
    const token = (authTokenInput?.value || '').trim();
    if (!token) {
      setBanner('error', '请输入访问凭证。');
      authTokenInput?.focus();
      return;
    }

    let cfg;
    try {
      cfg = {
        token,
        repo: normalizeRepo(authRepoInput?.value || DEFAULT_CONFIG.repo),
        branch: (authBranchInput?.value || DEFAULT_CONFIG.branch).trim() || DEFAULT_CONFIG.branch,
        path: normalizePath(authPathInput?.value || DEFAULT_CONFIG.path)
      };
    } catch (err) {
      setBanner('error', err.message);
      return;
    }

    if (authRetryRow) authRetryRow.hidden = true;
    setBanner('info', '正在验证…', true);
    setBusy(true, '验证中…');

    try {
      const { bookData, sha, normalized } = await fetchRemoteBook(cfg);
      enterAuthorizedView(bookData, normalized, sha);
    } catch (err) {
      clearStoredAuth(false);
      setBusy(false);
      setBanner('error', err.message || '验证失败，请检查凭证。');
      authTokenInput?.focus();
    }
  });

  /* ---------- 密码可见切换 / 重试 / 忘记本地令牌 ---------- */
  authEyeBtn?.addEventListener('click', () => {
    if (!authTokenInput) return;
    const nextType = authTokenInput.type === 'password' ? 'text' : 'password';
    authTokenInput.type = nextType;
    authEyeBtn.setAttribute('aria-label', nextType === 'text' ? '隐藏凭证' : '显示凭证');
  });

  authRetryBtn?.addEventListener('click', () => verifyStoredSession());
  authForgetBtn?.addEventListener('click', () => {
    clearUrlToken();
    clearStoredAuth(true);
    enterLockedView('', 'info', false);
  });

  /* ---------- 右上角「分享」按钮：把 token 写入 URL 并复制分享链接 ---------- */
  async function handleShare() {
    if (!session.authorized || !session.token) {
      App.toast('请先登录后再分享');
      return;
    }
    const shareUrl = buildShareUrl();
    try {
      window.history.replaceState(null, '', shareUrl);
    } catch (_) { /* ignore */ }
    const copied = await copyText(shareUrl);
    App.toast(
      copied ? '已复制分享链接，可直接发给亲友打开' : '已生成分享网址，可直接复制地址栏分享',
      3600
    );
  }

  shareAuthBtn?.addEventListener('click', handleShare);

  /* ---------- 右上角「清空授权」按钮 ---------- */
  async function handleClearAuth() {
    const hasDirty = !!(App.store && App.store.dirty);
    const msg = hasDirty
      ? '当前存在尚未保存的本地编辑草稿。退出将同时清除本机保存的访问凭证与暂存草稿，确认继续吗？'
      : '确认清除本机保存的访问凭证并退出阅览吗？下次打开需重新输入凭证。';

    let ok = true;
    if (typeof App.askConfirm === 'function') {
      ok = await App.askConfirm({
        title: '清空本地授权',
        message: msg,
        confirmText: '确认清空并退出',
        danger: true
      });
    }
    if (!ok) return;

    clearUrlToken();
    clearStoredAuth(true);
    enterLockedView('', 'info', false);
  }

  clearAuthBtn?.addEventListener('click', handleClearAuth);

  /* ---------- 暴露公共 API 给 editor.js ---------- */
  window.BookAuth = {
    session,
    saveToGitHub,
    share: handleShare,
    clearAuth: handleClearAuth,
    verifyStoredSession
  };

  /* ---------- 启动校验 ---------- */
  verifyStoredSession();
})();
