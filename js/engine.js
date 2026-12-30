/* ==========================================================================
   羅氏用芝 web · 共享核心引擎（浏览器与 Node.js 共用）
   职责：
   1. 统一校勘角标集合（①—㊿，共 50 个，彻底告别散落多处的硬编码正则）
   2. 整理版 .txt <-> 结构化 BOOK_DATA 双向转换（含第十章九代袱子自动解析）
   3. 实时语义流式分页 paginateBook(book)，供阅读、编辑实时预览、打印导出共用
   4. 导出标准 data.js 与整理版 .txt 字符串（用于浏览器无后端“下载替换保存”）
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BookEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const CIRCLED_NUMS = Array.from(
    '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳㉑㉒㉓㉔㉕㉖㉗㉘㉙㉚㉛㉜㉝㉞㉟㊱㊲㊳㊴㊵㊶㊷㊸㊹㊺㊻㊼㊽㊾㊿'
  );
  const MARK_PATTERN = '[①-⑳㉑-㉟㊱-㊿]';
  const MARK_RE = /[①-⑳㉑-㉟㊱-㊿]/g;
  const NOTE_LINE_RE = /^([①-⑳㉑-㉟㊱-㊿])：(.*)$/;
  const CHAPTER_RE = /^【([^】]+)】$/;

  function nextAvailableMark(notes) {
    const used = new Set(Object.keys(notes || {}));
    for (const m of CIRCLED_NUMS) {
      if (!used.has(m)) return m;
    }
    return null;
  }

  function stripMarks(str) {
    return String(str || '').replace(MARK_RE, '');
  }

  function extractMarks(str) {
    return [...new Set(String(str || '').match(MARK_RE) || [])];
  }

  function nowCN() {
    try {
      return new Date().toLocaleString('zh-CN', { hour12: false });
    } catch (_) {
      return new Date().toISOString();
    }
  }

  /* ---------- 1. 第十章九代袱子：从整理版文本自动解析 / 反向序列化 ---------- */

  function toTradSurname(ch) {
    if (ch === '罗') return '羅';
    if (ch === '陈') return '陳';
    return ch || '羅';
  }

  function toSimpSurname(ch) {
    if (ch === '羅') return '罗';
    if (ch === '陳') return '陈';
    return ch || '罗';
  }

  function parseSignLine(line) {
    const clean = line.trim();
    if (!clean) return { signPrefix: '', signSplit: [], signSuffix: '' };
    const m = clean.match(/^(.*?)([^\s，,。、])、([^\s，,。、])(.*)$/);
    if (m) {
      return {
        signPrefix: m[1],
        signSplit: [m[2], m[3]],
        signSuffix: m[4]
      };
    }
    return { signPrefix: clean, signSplit: [], signSuffix: '' };
  }

  function parseFuziBlock(blockLines, idx) {
    const pkt = {
      index: idx,
      tag: '上',
      cause: '',
      type: 'couple',
      title: '',
      surname: '羅',
      kaoName: '',
      biName: '',
      biNames: [],
      person: '',
      elder: '老',
      elderSplit: ['安', '大'],
      elderSuffix: '人',
      receiver: '',
      signPrefix: '',
      signSplit: [],
      signSuffix: '',
      diao: '吊年号。',
      extra: ''
    };

    for (const raw of blockLines) {
      const line = raw.trim();
      if (!line) continue;

      if (/元会/.test(line)) {
        pkt.cause = line;
        continue;
      }

      if (/^故/.test(line)) {
        const tagM = line.match(/（([^）]+)）/);
        if (tagM) pkt.tag = tagM[1].trim();
        const titleM = line.match(/^(故[^（，,\s]+)/);
        if (titleM) pkt.title = titleM[1];

        // 情况 A：一考二妣（品魂，如“考某某，妣某、某氏，老大安人品魂名下收用。”）
        const threeM = line.match(
          /考([^\s，,、])([^\s，,]+)[，,]\s*妣([^\s，,、]+)、([^\s，,]+)氏[，,]\s*老([^\s，,]+?)人(.+)$/
        );
        if (threeM) {
          pkt.type = 'three_spouse';
          pkt.surname = toTradSurname(threeM[1]);
          pkt.kaoName = threeM[2];
          pkt.biNames = [threeM[3], threeM[4]];
          pkt.biName = `${threeM[3]}、${threeM[4]}氏`;
          pkt.elder = '老';
          pkt.elderSplit = ['安', '大'];
          pkt.elderSuffix = '人';
          pkt.receiver = threeM[6].trim();
          continue;
        }

        // 情况 B：考妣双亲（如“故太祖（上），考某某，妣某氏，老大安人名下收用。”）
        const coupleM = line.match(
          /考([^\s，,])([^\s，,]+)[，,]\s*[妣婆]([^\s，,]+)[，,]\s*老([^\s，,]+?)人(.+)$/
        );
        if (coupleM) {
          pkt.type = 'couple';
          pkt.surname = toTradSurname(coupleM[1]);
          pkt.kaoName = coupleM[2];
          pkt.biName = coupleM[3];
          pkt.elder = '老';
          pkt.elderSplit = ['安', '大'];
          pkt.elderSuffix = '人';
          pkt.receiver = coupleM[5].trim();
          continue;
        }

        // 情况 C：单先人（如“故某（上），某氏老安人名下收用。” / “故某（上）某某老大人正魂收用。”）
        const singleM = line.match(/^(?:故[^（]+（[^）]+）[，,]?\s*)(.+?)老(安人|大人)(.+)$/);
        if (singleM) {
          pkt.type = 'single';
          pkt.person = singleM[1].trim();
          pkt.elder = '老';
          pkt.elderSplit = [];
          pkt.elderSuffix = singleM[2];
          pkt.receiver = singleM[3].trim();
          continue;
        }

        // 兜底：保留原行作单尊
        pkt.type = 'single';
        pkt.person = line.replace(/^故[^（]+（[^）]+）[，,]?\s*/, '');
        pkt.elder = '';
        pkt.elderSplit = [];
        pkt.elderSuffix = '';
        pkt.receiver = '';
        continue;
      }

      if (/^祀/.test(line)) {
        const s = parseSignLine(line);
        pkt.signPrefix = s.signPrefix;
        pkt.signSplit = s.signSplit;
        pkt.signSuffix = s.signSuffix;
        continue;
      }

      if (/^(吊年号|天运)/.test(line)) {
        pkt.diao = line;
        continue;
      }

      pkt.extra = pkt.extra ? `${pkt.extra} ${line}` : line;
    }

    return pkt;
  }

  function serializeFuziPacketToLines(pkt) {
    const out = [];
    if (pkt.cause) out.push(pkt.cause.trim());

    const tagStr = pkt.tag ? `（${pkt.tag}）` : '';
    if (pkt.type === 'three_spouse') {
      const bi = pkt.biNames && pkt.biNames.length === 2
        ? `${pkt.biNames[0]}、${pkt.biNames[1]}氏`
        : (pkt.biName || '');
      const sur = toSimpSurname(pkt.surname);
      out.push(`${pkt.title}${tagStr}，考${sur}${pkt.kaoName}，妣${bi}，老大安人${pkt.receiver}`);
    } else if (pkt.type === 'couple') {
      const sur = toSimpSurname(pkt.surname);
      out.push(`${pkt.title}${tagStr}，考${sur}${pkt.kaoName}，妣${pkt.biName}，老大安人${pkt.receiver}`);
    } else {
      const sep = (pkt.title && pkt.title.endsWith('考')) ? '' : '，';
      out.push(`${pkt.title}${tagStr}${sep}${pkt.person}${pkt.elder || ''}${pkt.elderSuffix || ''}${pkt.receiver}`);
    }

    if (pkt.signPrefix || (pkt.signSplit && pkt.signSplit.length)) {
      const splitStr = (pkt.signSplit && pkt.signSplit.length === 2)
        ? `${pkt.signSplit[0]}、${pkt.signSplit[1]}`
        : '';
      out.push(`${pkt.signPrefix || ''}${splitStr}${pkt.signSuffix || ''}`);
    }

    if (pkt.extra) out.push(pkt.extra.trim());
    if (pkt.diao) out.push(pkt.diao.trim());
    return out;
  }

  function parseFuziChapter(rawLines) {
    // rawLines 保留空行以便精准按段分组
    const blocks = [];
    let cur = [];
    for (const l of rawLines) {
      const s = l.trim();
      if (!s) {
        if (cur.length) { blocks.push(cur); cur = []; }
      } else {
        cur.push(s);
      }
    }
    if (cur.length) blocks.push(cur);

    let subtitle = '年头岁尽自己九代称呼袱子本①。';
    const pktBlocks = [];
    blocks.forEach((b, i) => {
      if (i === 0 && b.length === 1 && !/元会/.test(b[0]) && !/^故/.test(b[0])) {
        subtitle = b[0];
      } else {
        pktBlocks.push(b);
      }
    });

    const packets = pktBlocks.map((b, i) => parseFuziBlock(b, i + 1));
    return { subtitle, packets };
  }

  /* ---------- 2. 文本解析为结构化 BOOK_DATA ---------- */

  function isVerseLabel(labelText) {
    return /(对联|诗|字派|十字|分散于|古诗)/.test(labelText || '');
  }

  function classifyImportedLine(text, chapterTitle, prevLabelText, prevType) {
    const t = text.trim();
    if (
      t.includes('作为丧葬山向备考补充') ||
      t.startsWith('后之子孙宜三训') ||
      t.startsWith('燕饮三训') ||
      (t.startsWith('（') && t.endsWith('）') && t.length > 15)
    ) {
      return 'note';
    }
    if (
      t.startsWith('◆') ||
      t.endsWith('：') ||
      t.endsWith(':') ||
      t.includes('对联三副') ||
      t.includes('所居处所') ||
      t.includes('有诗为证') ||
      t.includes('字派：') ||
      t.includes('诸女')
    ) {
      return 'label';
    }
    // 语义上下文识别诗句与字派（彻底摆脱硬编码首字白名单）
    const cleanLen = stripMarks(t).length;
    if (cleanLen <= 26) {
      if (chapterTitle && chapterTitle.includes('各支字派')) return 'verse';
      if (isVerseLabel(prevLabelText) && (prevType === 'label' || prevType === 'verse')) {
        return 'verse';
      }
    }
    return 'para';
  }

  function extractChapterMeta(rawTitle, index) {
    if (rawTitle.includes('附录一')) {
      return {
        id: 'app-1',
        no: '附一',
        name: rawTitle.replace(/^附录一[：:\s]*/, '').replace(/（[^）]*）$/, '').trim() || '死亡山向',
        kind: 'appendix1',
        allowMidParaFlow: false
      };
    }
    if (rawTitle.includes('附录二')) {
      return {
        id: 'app-2',
        no: '附二',
        name: rawTitle.replace(/^附录二[：:\s]*/, '').trim() || '写伏子字辈',
        kind: 'appendix2',
        allowMidParaFlow: false
      };
    }
    const m = rawTitle.match(/^第([一二三四五六七八九十\d]+)章[：:\s]*(.*)$/);
    const no = m ? m[1] : String(index + 1);
    const name = m ? m[2].trim() : rawTitle.trim();
    const isFuzi = rawTitle.includes('九代称呼') || rawTitle.includes('袱子本');
    const allowMidParaFlow = !isFuzi && (
      /第[一四五九]章/.test(rawTitle) ||
      /(起籍序|叙谱|迁涪|后记)/.test(rawTitle)
    );
    return {
      id: `ch-${index + 1}`,
      no,
      name: isFuzi ? '九代袱子' : name,
      kind: isFuzi ? 'fuzi' : 'chapter',
      allowMidParaFlow
    };
  }

  function parseTxtToBook(rawText, options) {
    const opts = options || {};
    const lines = String(rawText || '').split(/\r?\n/);

    let fullTitle = '罗氏用芝 · 豫章启籍袱子本（整理版本）';
    let editor = '';
    const rawSections = [];
    const notes = {};

    let currentSec = null;
    let inNotes = false;

    for (const raw of lines) {
      const strip = raw.trim();
      if (strip.startsWith('====')) continue;
      if (strip === '正文篇目' || strip === '附录' || strip.includes('全书完帙')) continue;

      if (!currentSec && !inNotes) {
        if (strip.startsWith('罗氏用芝')) { fullTitle = strip; continue; }
        if (strip.startsWith('整理者：')) { editor = strip.replace(/^整理者：/, '').trim(); continue; }
      }

      const cm = strip.match(CHAPTER_RE);
      if (cm) {
        const title = cm[1].trim();
        if (title.includes('校勘注释') || title.includes('通假字')) {
          inNotes = true;
          currentSec = null;
        } else {
          inNotes = false;
          currentSec = { title, rawLines: [] };
          rawSections.push(currentSec);
        }
        continue;
      }

      if (inNotes) {
        if (!strip) continue;
        const nm = strip.match(NOTE_LINE_RE);
        if (nm) notes[nm[1]] = nm[2].trim();
        continue;
      }

      if (currentSec) {
        currentSec.rawLines.push(raw);
      }
    }

    const cover = {
      mainTitle: '羅氏用芝',
      jujia: '居家必用',
      fuzi: '袱子本①',
      origin: '豫章啟籍',
      finishDate: ''
    };

    const toc = {
      title: '課　目',
      entries: []
    };

    const chapters = [];
    let chapterOrdinal = 0;

    for (const sec of rawSections) {
      const nonEmpty = sec.rawLines.map(l => l.trim()).filter(Boolean);

      if (sec.title === '封面书衣') {
        if (nonEmpty[0]) cover.mainTitle = nonEmpty[0];
        if (nonEmpty[1]) {
          const parts = nonEmpty[1].split(/[\s\u3000]+/).filter(Boolean);
          if (parts[0]) cover.jujia = parts[0];
          if (parts[1]) cover.fuzi = parts[1];
        }
        if (nonEmpty[2]) cover.origin = nonEmpty[2];
        if (nonEmpty[3]) cover.finishDate = nonEmpty[3];
        continue;
      }

      if (sec.title.replace(/[\s\u3000]/g, '') === '課目') {
        toc.title = sec.title;
        toc.entries = nonEmpty.filter(l => l.replace(/[\s\u3000]/g, '') !== '課目');
        continue;
      }

      const meta = extractChapterMeta(sec.title, chapterOrdinal);
      if (meta.kind === 'chapter' || meta.kind === 'fuzi') chapterOrdinal++;

      if (meta.kind === 'fuzi') {
        const parsed = parseFuziChapter(sec.rawLines);
        chapters.push({
          id: meta.id,
          no: meta.no,
          rawTitle: sec.title,
          name: meta.name,
          kind: 'fuzi',
          subtitle: parsed.subtitle,
          packets: parsed.packets
        });
      } else {
        const items = [];
        let lastLabel = '';
        let prevType = '';
        for (const line of nonEmpty) {
          const type = classifyImportedLine(line, sec.title, lastLabel, prevType);
          if (type === 'label') lastLabel = line;
          else if (type === 'para' || type === 'note') lastLabel = '';
          prevType = type;
          items.push({ type, text: line });
        }
        chapters.push({
          id: meta.id,
          no: meta.no,
          rawTitle: sec.title,
          name: meta.name,
          kind: meta.kind,
          allowMidParaFlow: meta.allowMidParaFlow,
          items
        });
      }
    }

    return {
      version: 2,
      meta: {
        title: cover.mainTitle || '羅氏用芝',
        subtitle: '豫章啟籍 · 袱子本',
        fullTitle,
        source: opts.source || '罗氏用芝-整理版本.txt',
        editor,
        updatedAt: nowCN()
      },
      cover,
      toc,
      chapters,
      notes
    };
  }

  /* ---------- 3. 反向序列化为整理版 .txt 与标准 data.js ---------- */

  function serializeBookToTxt(book) {
    const out = [];
    const sep = '='.repeat(80);
    out.push(sep);
    out.push((book.meta && book.meta.fullTitle) || '罗氏用芝 · 豫章启籍袱子本（整理版本）');
    if (book.meta && book.meta.editor) out.push(`整理者：${book.meta.editor}`);
    out.push(sep, '', sep, '正文篇目', sep, '');

    // 封面书衣
    out.push('【封面书衣】', '');
    out.push(book.cover.mainTitle || '羅氏用芝', '');
    out.push(`${book.cover.jujia || '居家必用'}　${book.cover.fuzi || '袱子本①'}`, '');
    out.push(book.cover.origin || '豫章啟籍', '');
    if (book.cover.finishDate) out.push(book.cover.finishDate, '', '');
    else out.push('');

    // 课目
    const tocTitle = (book.toc && book.toc.title) || '課　目';
    out.push(`【${tocTitle}】`, '', tocTitle, '');
    ((book.toc && book.toc.entries) || []).forEach(e => out.push(e));
    out.push('', '');

    let appendixHeaderEmitted = false;
    for (const ch of book.chapters || []) {
      const isApp = ch.kind === 'appendix1' || ch.kind === 'appendix2';
      if (isApp && !appendixHeaderEmitted) {
        appendixHeaderEmitted = true;
        out.push(sep, '附录', sep, '');
      }
      out.push(`【${ch.rawTitle || ch.name}】`, '');

      if (ch.kind === 'fuzi') {
        if (ch.subtitle) out.push(ch.subtitle, '');
        for (const pkt of ch.packets || []) {
          serializeFuziPacketToLines(pkt).forEach(l => out.push(l));
          out.push('');
        }
        out.push('');
      } else {
        const items = ch.items || [];
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          const prev = i > 0 ? items[i - 1] : null;
          // 保持与原 txt 一致的段落空行观感：
          // label 后紧跟 verse/para 不空行；verse 连续不空行；房支内条目不空行；其余段间空一行
          if (prev) {
            const tight =
              (prev.type === 'label') ||
              (prev.type === 'verse' && item.type === 'verse') ||
              (ch.rawTitle && ch.rawTitle.includes('年庚生月') && prev.type === 'para' && item.type === 'para' && item.text.startsWith('罗')) ||
              (ch.kind === 'appendix1' && prev.type === 'para' && item.type === 'para' && !item.text.startsWith('辛卯') && !item.text.startsWith('庚寅')) ||
              (ch.rawTitle && ch.rawTitle.includes('九房') && prev.type === 'para' && item.type === 'para' && /^[长二三四五六七八九]房/.test(item.text));
            if (!tight) out.push('');
          }
          out.push(item.text);
        }
        out.push('', '');
      }
    }

    // 校勘注释
    out.push('【校勘注释（通假字与笔误考证汇编）】', '');
    const notes = book.notes || {};
    const orderedKeys = [
      ...CIRCLED_NUMS.filter(k => Object.prototype.hasOwnProperty.call(notes, k)),
      ...Object.keys(notes).filter(k => !CIRCLED_NUMS.includes(k))
    ];
    for (const k of orderedKeys) {
      out.push(`${k}：${notes[k]}`);
    }
    out.push('', sep);
    out.push(book.meta && book.meta.editor ? `全书完帙 · ${book.meta.editor} 整理考订` : '全书完帙');
    out.push(sep);

    return out.join('\n') + '\n';
  }

  function serializeBookToDataJs(book) {
    const clean = JSON.parse(JSON.stringify(book));
    clean.version = 2;
    clean.meta = clean.meta || {};
    clean.meta.updatedAt = nowCN();
    return `/* 羅氏用芝 内容数据真源（data/data.js）\n` +
      ` * 可通过以下任一方式维护：\n` +
      ` * 1. 在浏览器打开前端页面授权登录 -> 开启「编辑」修改 -> 点击「保存到 GitHub」或「下载 data.js」覆盖主仓库 data/data.js；\n` +
      ` * 2. 修改主仓库根目录《罗氏用芝-整理版本.txt》后运行：node scripts/build.js\n` +
      ` */\n` +
      `(function() {\n` +
      `  const data = ${JSON.stringify(clean, null, 2)};\n` +
      `  if (typeof window !== 'undefined') window.BOOK_DATA = data;\n` +
      `  if (typeof module !== 'undefined') module.exports = data;\n` +
      `})();\n`;
  }

  /* ---------- 4. 实时语义流式分页引擎（浏览器内动态运行） ---------- */

  function calcEffectiveLen(text) {
    const marks = (text.match(MARK_RE) || []).length;
    const clean = stripMarks(text);
    const asciiCount = (clean.match(/[0-9a-zA-Z:.-]/g) || []).length;
    return clean.length - asciiCount * 0.45 + marks * 0.8;
  }

  function measureItemPx(item, isFirstInBody) {
    const effLen = calcEffectiveLen(item.text);
    if (item.type === 'label') {
      const rows = Math.max(1, Math.ceil(effLen / 21.5));
      return rows * 35 + (isFirstInBody ? 4 : 14);
    }
    if (item.type === 'verse') {
      const rows = Math.max(1, Math.ceil(effLen / 18.5));
      return rows * 37 + 4;
    }
    if (item.type === 'note') {
      const rows = Math.max(1, Math.ceil(effLen / 26.5));
      return rows * 29 + 12;
    }
    const rows = effLen <= 22 ? 1 : 1 + Math.ceil((effLen - 22) / 23.8);
    return rows * 35 + 8;
  }

  function measurePagePx(pageItems, isFirstSub, notesDict) {
    const headPx = isFirstSub ? 45 : 0;
    let bodyPx = 0;
    pageItems.forEach((it, idx) => {
      bodyPx += measureItemPx(it, idx === 0);
    });
    if (pageItems.length > 0) bodyPx -= 8;

    const allText = pageItems.map(it => it.text).join('\n');
    const marks = extractMarks(allText);
    let notesPx = 0;
    if (marks.length > 0) {
      notesPx += 22;
      for (const m of marks) {
        const nt = (notesDict && notesDict[m]) || '';
        const rows = Math.max(1, Math.ceil(nt.length / 36));
        notesPx += rows * 22;
      }
    }
    return { headPx, bodyPx, notesPx, totalPx: headPx + bodyPx + notesPx, marks };
  }

  function buildBlocks(items) {
    // 给每个原始 item 带上原始索引 itemIdx，方便编辑模式精准定位修改原数据！
    const indexed = items.map((it, idx) => ({
      type: it.type || 'para',
      text: it.text || '',
      itemIdx: idx,
      isSplitPart: false
    }));

    const blocks = [];
    let i = 0;
    while (i < indexed.length) {
      const cur = indexed[i];
      const forceNewPage = cur.text.startsWith('◆');

      if (cur.type === 'label') {
        const group = [cur];
        i++;
        if (i < indexed.length && indexed[i].type === 'verse') {
          while (i < indexed.length && indexed[i].type === 'verse') {
            group.push(indexed[i]);
            i++;
          }
          blocks.push({ type: 'verse-group', items: group, forceNewPage });
        } else if (i < indexed.length) {
          group.push(indexed[i]);
          i++;
          blocks.push({ type: 'labeled-para', items: group, forceNewPage });
        } else {
          blocks.push({ type: 'single', items: group, forceNewPage });
        }
      } else {
        const group = [cur];
        i++;
        if (/生(长子|长女|一女一子)[：:]*[^。]+。$/.test(cur.text)) {
          while (
            i < indexed.length &&
            indexed[i].type === 'para' &&
            indexed[i].text.length < 55 &&
            !/生(长子|长女|一女一子|二子)/.test(indexed[i].text)
          ) {
            group.push(indexed[i]);
            i++;
          }
        }
        blocks.push({
          type: group.length > 1 ? 'family-group' : 'single',
          items: group,
          forceNewPage
        });
      }
    }
    return blocks;
  }

  function trySplitLongPara(pageItems, longItem, isFirstSub, notesDict, maxPx) {
    const sentences = longItem.text.match(/[^。；！？]+[。；！？]*/g) || [longItem.text];
    if (sentences.length < 2) return null;
    let bestIdx = -1;
    for (let k = 1; k < sentences.length; k++) {
      const partA = sentences.slice(0, k).join('');
      const partB = sentences.slice(k).join('');
      if (stripMarks(partA).length < 38 || stripMarks(partB).length < 38) continue;
      const testItems = [...pageItems, { ...longItem, text: partA }];
      const { totalPx } = measurePagePx(testItems, isFirstSub, notesDict);
      if (totalPx <= maxPx) {
        bestIdx = k;
      } else {
        break;
      }
    }
    if (bestIdx === -1) return null;
    return [
      { ...longItem, text: sentences.slice(0, bestIdx).join(''), isSplitPart: true },
      { ...longItem, text: sentences.slice(bestIdx).join(''), isSplitPart: true }
    ];
  }

  function paginateSegment(segBlocks, startsAtHead, allowMidParaFlow, notesDict, maxPx) {
    const blocks = [...segBlocks];
    const initialCount = blocks.length;
    const pageBlocks = [];
    let curBlocks = [];
    const flatten = blks => blks.flatMap(b => b.items);

    for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
      const blk = blocks[bIdx];
      const isFirstSub = startsAtHead && pageBlocks.length === 0;
      const curItems = flatten(curBlocks);
      const candItems = [...curItems, ...blk.items];
      const { totalPx } = measurePagePx(candItems, isFirstSub, notesDict);

      if (totalPx <= maxPx) {
        curBlocks.push(blk);
        continue;
      }

      const curMeasure = measurePagePx(curItems, isFirstSub, notesDict);
      const remainingPx = maxPx - curMeasure.totalPx;
      const blkOwnPx = measurePagePx(blk.items, false, notesDict).totalPx;

      if (
        blk.type === 'single' &&
        blk.items.length === 1 &&
        blk.items[0].type === 'para' &&
        remainingPx >= 110 &&
        (blkOwnPx > maxPx || (allowMidParaFlow && (initialCount <= 2 || curMeasure.totalPx < 500)))
      ) {
        const split = trySplitLongPara(curItems, blk.items[0], isFirstSub, notesDict, maxPx);
        if (split) {
          curBlocks.push({ type: 'single', items: [split[0]] });
          pageBlocks.push(curBlocks);
          curBlocks = [];
          blocks.splice(bIdx + 1, 0, { type: 'single', items: [split[1]] });
          continue;
        }
      }

      if (
        allowMidParaFlow &&
        blk.type === 'labeled-para' &&
        blk.items.length === 2 &&
        blk.items[1].type === 'para' &&
        curMeasure.totalPx < 500 &&
        remainingPx >= 150
      ) {
        const withLabel = [...curItems, blk.items[0]];
        const split = trySplitLongPara(withLabel, blk.items[1], isFirstSub, notesDict, maxPx);
        if (split) {
          curBlocks.push({ type: 'labeled-para', items: [blk.items[0], split[0]] });
          pageBlocks.push(curBlocks);
          curBlocks = [];
          blocks.splice(bIdx + 1, 0, { type: 'single', items: [split[1]] });
          continue;
        }
      }

      if (curBlocks.length > 0) {
        pageBlocks.push(curBlocks);
        curBlocks = [];
        bIdx--;
        continue;
      }

      if (blk.items.length === 1 && blk.items[0].type === 'para') {
        const split = trySplitLongPara([], blk.items[0], isFirstSub, notesDict, maxPx);
        if (split) {
          pageBlocks.push([{ type: 'single', items: [split[0]] }]);
          blocks.splice(bIdx + 1, 0, { type: 'single', items: [split[1]] });
          continue;
        }
      }
      curBlocks.push(blk);
      pageBlocks.push(curBlocks);
      curBlocks = [];
    }

    if (curBlocks.length > 0) pageBlocks.push(curBlocks);
    return pageBlocks.map(flatten);
  }

  function splitChapterItems(ch, notesDict, disableSplit) {
    const allBlocks = buildBlocks(ch.items || []);
    if (!allBlocks.length) return [[]];

    const segments = [];
    let curSeg = [];
    for (const blk of allBlocks) {
      if (blk.forceNewPage && curSeg.length > 0) {
        segments.push(curSeg);
        curSeg = [blk];
      } else {
        curSeg.push(blk);
      }
    }
    if (curSeg.length > 0) segments.push(curSeg);

    const allowMid = disableSplit ? false : !!ch.allowMidParaFlow;
    const result = [];
    segments.forEach((seg, idx) => {
      result.push(...paginateSegment(seg, idx === 0, allowMid, notesDict, 642));
    });
    return result;
  }

  /** 将结构化 book 动态编译为渲染页面列表与动态目录 */
  function paginateBook(book, opts) {
    const disableSplit = !!(opts && opts.editMode);
    const pages = [];
    const navChapters = [];
    let pageNum = 1;

    // 封面与封二
    navChapters.push({ id: 'cover', no: '首', name: '封面书衣', special: true });
    pages.push({ type: 'cover', secId: 'cover', baseSecId: 'cover', title: '封面书衣', pageNum: null });
    pages.push({ type: 'cover-inside', secId: 'cover-inside', baseSecId: 'cover', title: '封二书衣衬页', pageNum: null });

    // 课目
    navChapters.push({ id: 'toc', no: '目', name: (book.toc && book.toc.title) || '課　目', special: true });
    pages.push({ type: 'toc', secId: 'toc', baseSecId: 'toc', title: (book.toc && book.toc.title) || '課　目', pageNum: null });

    // 正文章节、袱子、附录（全部动态派生，告别硬编码 s3-s14）
    const chapters = book.chapters || [];
    chapters.forEach((ch, chIdx) => {
      navChapters.push({ id: ch.id, no: ch.no, name: ch.name, kind: ch.kind, chIdx });

      if (ch.kind === 'fuzi') {
        const displayTitle = (ch.rawTitle || ch.name).replace(/[:：]/, ' · ');
        pages.push({
          type: 'fuzi-cover',
          secId: ch.id,
          baseSecId: ch.id,
          chIdx,
          title: displayTitle,
          chapterTitle: displayTitle,
          subtitle: ch.subtitle || '年头岁尽自己九代称呼袱子本①。',
          pageNum: pageNum++
        });

        const pkts = ch.packets || [];
        const totalSub = Math.max(1, Math.ceil(pkts.length / 2));
        for (let i = 0; i < pkts.length; i += 2) {
          const pair = pkts.slice(i, i + 2).map((p, offset) => ({ ...p, pktIdx: i + offset }));
          const subIndex = Math.floor(i / 2) + 1;
          pages.push({
            type: 'fuzi',
            secId: `${ch.id}-p${subIndex}`,
            baseSecId: ch.id,
            chIdx,
            subIndex,
            totalSubPages: totalSub,
            title: `九代袱子 · ${pair.map(p => p.title).join(' · ')}`,
            chapterTitle: displayTitle,
            pkts: pair,
            pageNum: pageNum++
          });
        }
        return;
      }

      if (ch.kind === 'appendix2') {
        pages.push({
          type: 'appendix2',
          secId: ch.id,
          baseSecId: ch.id,
          chIdx,
          title: ch.name,
          chapterTitle: `附录二 · ${ch.name}`,
          items: (ch.items || []).map((it, idx) => ({ ...it, itemIdx: idx })),
          pageNum: pageNum++
        });
        return;
      }

      const subPages = splitChapterItems(ch, book.notes, disableSplit);
      const displayTitle = ch.kind === 'appendix1'
        ? `附录一 · ${ch.name}`
        : (ch.rawTitle || ch.name).replace(/[:：]/, ' · ');

      subPages.forEach((items, subIdx) => {
        pages.push({
          type: ch.kind === 'appendix1' ? 'appendix1' : 'chapter',
          secId: subIdx === 0 ? ch.id : `${ch.id}-p${subIdx + 1}`,
          baseSecId: ch.id,
          chIdx,
          subIndex: subIdx + 1,
          totalSubPages: subPages.length,
          title: ch.name,
          chapterTitle: displayTitle,
          items,
          pageNum: pageNum++
        });
      });
    });

    // 封三与封底
    navChapters.push({ id: 'back-cover', no: '尾', name: '封底书衣', special: true });
    pages.push({ type: 'back-inside', secId: 'back-inside', baseSecId: 'back-cover', title: '封三书衣衬页', pageNum: null });
    pages.push({ type: 'back-cover', secId: 'back-cover', baseSecId: 'back-cover', title: '封底书衣', pageNum: null });

    return { pages, navChapters };
  }

  return {
    CIRCLED_NUMS,
    MARK_PATTERN,
    MARK_RE,
    NOTE_LINE_RE,
    nextAvailableMark,
    stripMarks,
    extractMarks,
    parseTxtToBook,
    serializeBookToTxt,
    serializeBookToDataJs,
    serializeFuziPacketToLines,
    paginateBook
  };
});
