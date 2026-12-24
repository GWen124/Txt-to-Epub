/*!
 * TXT / EPUB — application interface
 * 负责交互、实时预览、图片处理与进度反馈；转换逻辑位于 epub-core.js。
 */
(function () {
  'use strict';

  const Core = window.EpubCore;
  const MAX_TXT_BYTES = 50 * 1024 * 1024;
  const MAX_COVER_BYTES = 10 * 1024 * 1024;
  const COVER_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
  const AUTO_COVER_WIDTH = 1200;
  const AUTO_COVER_HEIGHT = 1600;
  const MAX_COVER_SIDE = 1600;

  const $ = (id) => document.getElementById(id);

  const dom = {
    form: $('converterForm'),
    txtInput: $('txtFile'),
    dropzone: $('dropzone'),
    dropTitle: $('dropTitle'),
    dropHint: $('dropHint'),
    textStats: $('textStats'),
    encodingSelect: $('encodingSelect'),
    charCount: $('charCount'),
    chapterCount: $('chapterCount'),
    parseNote: $('parseNote'),
    bookTitle: $('bookTitle'),
    bookAuthor: $('bookAuthor'),
    convertBtn: $('convert'),
    btnSpinner: $('btnSpinner'),
    btnText: $('btnText'),
    btnArrow: $('btnArrow'),
    btnProgress: $('btnProgress'),
    errorBox: $('errorBox'),
    errorText: $('errorText'),
    resultBox: $('resultBox'),
    resultName: $('resultName'),
    resultMeta: $('resultMeta'),
    redownload: $('redownload'),
    resetBtn: $('resetBtn'),
    coverTrigger: $('coverTrigger'),
    coverImage: $('coverImage'),
    coverOverlayText: $('coverOverlayText'),
    coverFile: $('coverFile'),
    previewBookTitle: $('previewBookTitle'),
    previewBookAuthor: $('previewBookAuthor'),
    previewChapters: $('previewChapters'),
    previewWords: $('previewWords'),
    coverNote: $('coverNote'),
    resetCover: $('resetCover')
  };

  if (!Core || !window.JSZip) {
    const fail = () => {
      if (dom.errorText && dom.errorBox) {
        dom.errorText.textContent = '转换组件加载失败，请刷新页面后重试。';
        dom.errorBox.hidden = false;
      }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fail);
    else fail();
    return;
  }

  const {
    decodeText,
    friendlyEncoding,
    countCharacters,
    inferMetadata,
    parseChapters,
    buildEpub,
    sanitizeFilename,
    AUTO_SPLIT_CHARS
  } = Core;

  const INITIAL_DROP_TITLE = dom.dropTitle.innerHTML;
  const INITIAL_DROP_HINT = dom.dropHint.textContent;
  const INITIAL_COVER_NOTE = '点击封面可更换；默认自动生成黑白文字封面。';

  const state = {
    txtFile: null,
    bytes: null,
    decoded: null,
    parsed: null,
    charCount: 0,
    encodingPreference: 'auto',
    titleDirty: false,
    authorDirty: false,
    customCover: null,
    autoCover: null,
    busy: false,
    reading: false,
    coverBusy: false,
    result: null,
    progress: 0,
    readToken: 0,
    coverToken: 0,
    coverTimer: null,
    autoToken: 0
  };

  /* ------------------------------------------------------------------ *
   * 通用格式化与小工具
   * ------------------------------------------------------------------ */

  const numberFormatter = new Intl.NumberFormat('zh-CN');

  function formatNumber(value) {
    return numberFormatter.format(Number(value) || 0);
  }

  function formatFileSize(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} B`;
    const kb = value / 1024;
    if (kb < 1024) return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} KB`;
    const mb = kb / 1024;
    return `${mb >= 10 ? mb.toFixed(1) : mb.toFixed(2)} MB`;
  }

  function extensionOf(filename) {
    const match = String(filename || '').toLowerCase().match(/\.([^.]+)$/);
    return match ? match[1] : '';
  }

  function shortEncodingLabel(encoding) {
    const labels = {
      'utf-8': 'UTF-8',
      'utf-16le': 'UTF-16 LE',
      'utf-16be': 'UTF-16 BE',
      'gb18030': 'GB18030',
      'big5': 'Big5'
    };
    return labels[encoding] || friendlyEncoding(encoding);
  }

  function maskForLog(error) {
    return error && (error.code || error.name) ? `${error.name || 'Error'}:${error.code || ''}` : 'Error';
  }

  function friendlyErrorMessage(error) {
    if (error && typeof error.message === 'string' && error.message) {
      const coded = ['EMPTY_FILE', 'UNREADABLE_ENCODING', 'UNSUPPORTED_ENCODING', 'INVALID_INPUT', 'NO_CONTENT', 'INVALID_COVER'];
      if (coded.includes(error.code)) return error.message;
      if (error.name === 'NotReadableError') return '浏览器无法读取这个文件，请确认文件未被占用后重试。';
      if (error.name === 'QuotaExceededError' || /memory|allocation/i.test(error.message)) {
        return '浏览器可用内存不足，请关闭部分标签页，或换用较小的书稿后重试。';
      }
    }
    return '处理过程中遇到问题，请稍后重试。';
  }

  function isLocked() {
    return state.busy || state.reading || state.coverBusy;
  }

  /* ------------------------------------------------------------------ *
   * 自动文字封面（Canvas → JPEG）
   * ------------------------------------------------------------------ */

  let coverCanvas = null;
  // 与界面一致：Orbitron 负责西文展示字，Noto Sans SC 负责中文。
  const CANVAS_DISPLAY = '"Orbitron", "Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  const CANVAS_SANS = '"Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", "Helvetica Neue", sans-serif';
  const CJK_BREAK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\u3000-\u303F\u3040-\u30FF\uFF00-\uFFEF]/;
  const COVER_FONT_TIMEOUT = 3200;

  /**
   * Canvas 不会等待 CSS 字体换入，因此绘制前显式触发所需字形子集加载。
   * 在线字体不可用时在限定时间内回退到系统字体，不阻塞转换。
   */
  function loadCoverFonts(title, authorLine) {
    if (!document.fonts || typeof document.fonts.load !== 'function') return Promise.resolve();
    const sample = `${title} ${authorLine} TXT / EPUB EDITION GWEN124 0123456789`;
    const specs = [
      '900 100px "Noto Sans SC"',
      '600 38px "Noto Sans SC"',
      '700 24px "Orbitron"',
      '500 20px "Orbitron"',
      '600 18px "Orbitron"'
    ];
    const loading = Promise.all(specs.map((spec) => document.fonts.load(spec, sample).catch(() => []))).catch(() => []);
    const timeout = new Promise((resolve) => setTimeout(resolve, COVER_FONT_TIMEOUT));
    return Promise.race([loading, timeout]).then(() => undefined, () => undefined);
  }

  function getCoverCanvas() {
    if (!coverCanvas) coverCanvas = document.createElement('canvas');
    return coverCanvas;
  }

  function tokenizeForWrap(text) {
    const tokens = [];
    let word = '';
    const flush = () => {
      if (word) {
        tokens.push({ type: 'word', value: word });
        word = '';
      }
    };
    for (const ch of String(text || '').replace(/\s+/g, ' ').trim()) {
      if (ch === ' ') {
        flush();
        tokens.push({ type: 'space', value: ' ' });
      } else if (CJK_BREAK_RE.test(ch)) {
        flush();
        tokens.push({ type: 'char', value: ch });
      } else {
        word += ch;
      }
    }
    flush();
    return tokens;
  }

  function wrapCanvasText(ctx, text, maxWidth) {
    const lines = [];
    let line = '';
    const pushLine = () => {
      if (line.trim()) lines.push(line.trimEnd());
      line = '';
    };
    for (const token of tokenizeForWrap(text)) {
      if (token.type === 'space') {
        if (line && !line.endsWith(' ')) line += ' ';
        continue;
      }
      const piece = token.value;
      if (ctx.measureText(line + piece).width <= maxWidth) {
        line += piece;
        continue;
      }
      pushLine();
      if (ctx.measureText(piece).width <= maxWidth) {
        line = piece;
        continue;
      }
      // 只有一个超长英文单词时，才退回到逐字符折行。
      for (const ch of piece) {
        if (line && ctx.measureText(line + ch).width > maxWidth) pushLine();
        line += ch;
      }
    }
    if (line.trim()) lines.push(line.trimEnd());
    return lines.length ? lines : [''];
  }

  function drawTrackedText(ctx, text, x, y, tracking, align) {
    const chars = Array.from(String(text));
    const widths = chars.map((ch) => ctx.measureText(ch).width);
    const total = widths.reduce((sum, width) => sum + width, 0) + tracking * Math.max(0, chars.length - 1);
    let cursor = align === 'right' ? x - total : x;
    for (let i = 0; i < chars.length; i += 1) {
      ctx.fillText(chars[i], cursor, y);
      cursor += widths[i] + tracking;
    }
  }

  function dataUrlToBytes(dataUrl) {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) throw new Error('Invalid cover data URL');
    const binary = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  /**
   * 生成 1200×1600 的黑白文字封面。
   * 排版全部由 Canvas 2D 绘制；调用前由 loadCoverFonts 确保在线字体已可用。
   */
  function createAutoCover(title, authorLine) {
    const canvas = getCoverCanvas();
    const width = AUTO_COVER_WIDTH;
    const height = AUTO_COVER_HEIGHT;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is unavailable');

    const ink = '#111111';
    const paper = '#f6f6f6';
    const safeTitle = String(title || '未命名书稿').trim() || '未命名书稿';

    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, width, height);

    // 细线内框
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3;
    ctx.strokeRect(56, 56, width - 112, height - 112);

    // 顶部刊头
    ctx.fillStyle = ink;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.font = `700 23px ${CANVAS_DISPLAY}`;
    drawTrackedText(ctx, 'TXT / EPUB', 112, 158, 4.4, 'left');

    ctx.fillStyle = '#4b4b4b';
    ctx.font = `500 19px ${CANVAS_DISPLAY}`;
    drawTrackedText(ctx, `EDITION · ${new Date().getFullYear()}`, 1088, 158, 2.8, 'right');

    ctx.strokeStyle = 'rgba(17, 17, 17, 0.27)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(112, 201);
    ctx.lineTo(1088, 201);
    ctx.stroke();

    // 标题：在安全区域内自适应字号与行数
    const titleX = 112;
    const maxTextWidth = 976;
    const regionTop = 236;
    const regionHeight = 810;
    const sizes = [220, 200, 184, 170, 154, 137, 122, 108, 96, 84, 72, 62, 54, 46, 40];
    // 按字数预设理想行数：短书名尽量保持一行，避免出现「五个字 + 一个孤字」的难看折行。
    const titleLength = Array.from(safeTitle).length;
    const preferredLines = titleLength <= 8 ? 1 : titleLength <= 18 ? 2 : titleLength <= 32 ? 3 : titleLength <= 48 ? 4 : titleLength <= 66 ? 5 : 6;
    let chosen = null;
    let fallback = null;
    for (const size of sizes) {
      ctx.font = `900 ${size}px ${CANVAS_DISPLAY}`;
      const lines = wrapCanvasText(ctx, safeTitle, maxTextWidth);
      const lineHeight = Math.round(size * 1.25);
      const blockHeight = (lines.length - 1) * lineHeight + size;
      if (lines.length > 6 || blockHeight > regionHeight) continue;
      const candidate = { size, lines, lineHeight, blockHeight };
      if (!fallback) fallback = candidate;
      if (lines.length <= preferredLines) {
        chosen = candidate;
        break;
      }
    }
    if (!chosen) chosen = fallback;
    if (!chosen) {
      const size = 40;
      ctx.font = `900 ${size}px ${CANVAS_DISPLAY}`;
      const lines = wrapCanvasText(ctx, safeTitle, maxTextWidth).slice(0, 8);
      const lineHeight = 50;
      chosen = { size, lines, lineHeight, blockHeight: (lines.length - 1) * lineHeight + size };
    }

    const titleTop = regionTop + Math.max(0, (regionHeight - chosen.blockHeight) / 2);
    ctx.fillStyle = ink;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `900 ${chosen.size}px ${CANVAS_DISPLAY}`;
    chosen.lines.forEach((line, index) => {
      ctx.fillText(line, titleX, titleTop + index * chosen.lineHeight);
    });

    // 标题下方的短横线
    const ruleY = titleTop + chosen.blockHeight + 55;
    ctx.fillStyle = ink;
    ctx.fillRect(titleX, ruleY, 96, 7);

    // 右下角的黑色圆点：作为版式锚点，呼应页首的句号。
    if (ruleY + 7 < 1010) {
      ctx.beginPath();
      ctx.arc(966, 1126, 88, 0, Math.PI * 2);
      ctx.fillStyle = ink;
      ctx.fill();
    }

    // 底部黑色署名带
    const bandTop = 1360;
    ctx.fillStyle = ink;
    ctx.fillRect(56, bandTop, width - 112, height - 56 - bandTop);

    let authorSize = 38;
    const authorText = String(authorLine || '佚名 著');
    ctx.fillStyle = '#f7f7f7';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    do {
      ctx.font = `600 ${authorSize}px ${CANVAS_SANS}`;
      if (ctx.measureText(authorText).width <= 665 || authorSize <= 25) break;
      authorSize -= 2;
    } while (true);
    ctx.fillText(authorText, 112, bandTop + 107);

    ctx.fillStyle = '#b8b8b8';
    ctx.font = `600 18px ${CANVAS_DISPLAY}`;
    drawTrackedText(ctx, 'GWEN124', 1088, bandTop + 103, 2.6, 'right');

    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    if (!dataUrl || dataUrl.length < 128) throw new Error('Cover canvas export failed');
    return {
      bytes: dataUrlToBytes(dataUrl),
      mimeType: 'image/jpeg',
      extension: 'jpg',
      width,
      height,
      dataUrl
    };
  }

  function getAuthorName() {
    return dom.bookAuthor.value.trim() || '佚名';
  }

  function getPreviewTitle() {
    const typed = dom.bookTitle.value.trim();
    if (typed) return typed;
    return state.parsed ? '未命名书稿' : '你的下一本书';
  }

  function getCoverTitle() {
    const typed = dom.bookTitle.value.trim();
    if (typed) return typed;
    return state.parsed ? '未命名书稿' : '你的下一本书';
  }

  function getCoverAuthorLine() {
    if (!state.parsed) return '作者署名';
    return `${getAuthorName()} 著`;
  }

  function cancelScheduledCover() {
    if (state.coverTimer) {
      clearTimeout(state.coverTimer);
      state.coverTimer = null;
    }
  }

  /**
   * 等待在线字体后重绘自动封面。token 用来丢弃过期的异步结果（连续输入时很常见）。
   */
  async function regenerateAutoCover() {
    cancelScheduledCover();
    const token = (state.autoToken += 1);
    const title = getCoverTitle();
    const authorLine = getCoverAuthorLine();
    await loadCoverFonts(title, authorLine);
    if (token !== state.autoToken) return null;
    const cover = createAutoCover(title, authorLine);
    state.autoCover = cover;
    if (!state.customCover) dom.coverImage.src = cover.dataUrl;
    return cover;
  }

  async function ensureAutoCover() {
    cancelScheduledCover();
    // 总是等待在线字体后重绘，避免把首屏/重置时的系统字体回退图写进 EPUB。
    const generated = await regenerateAutoCover();
    if (generated) return generated;
    if (state.autoCover) return state.autoCover;
    throw new Error('Cover generation was superseded');
  }

  function scheduleAutoCover() {
    if (state.customCover) return;
    cancelScheduledCover();
    state.coverTimer = setTimeout(() => {
      state.coverTimer = null;
      if (state.customCover) return;
      regenerateAutoCover().catch((error) => console.error('生成文字封面失败:', maskForLog(error)));
    }, 70);
  }

  function showFallbackAutoCover() {
    try {
      state.autoCover = createAutoCover('你的下一本书', '作者署名');
      dom.coverImage.src = state.autoCover.dataUrl;
    } catch (error) {
      console.error('恢复默认封面失败:', maskForLog(error));
    }
  }

  /* ------------------------------------------------------------------ *
   * 自定义封面处理（校验、缩放、统一为 JPEG）
   * ------------------------------------------------------------------ */

  function loadImageElement(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Cover image could not be decoded'));
      img.src = url;
    });
  }

  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob && blob.size) resolve(blob);
        else reject(new Error('Cover canvas export failed'));
      }, type, quality);
    });
  }

  async function prepareCover(file) {
    const objectUrl = URL.createObjectURL(file);
    try {
      let img;
      try {
        img = await loadImageElement(objectUrl);
      } catch (error) {
        throw new Error('Cover image could not be decoded');
      }
      const naturalWidth = img.naturalWidth || img.width;
      const naturalHeight = img.naturalHeight || img.height;
      if (!naturalWidth || !naturalHeight) throw new Error('Cover image has no dimensions');

      const scale = Math.min(1, MAX_COVER_SIDE / Math.max(naturalWidth, naturalHeight));
      const width = Math.max(1, Math.round(naturalWidth * scale));
      const height = Math.max(1, Math.round(naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D is unavailable');
      // 透明 PNG/WebP 铺白底，避免转成 JPEG 后变黑。
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, width, height);

      const blob = await canvasToBlob(canvas, 'image/jpeg', 0.9);
      return {
        bytes: new Uint8Array(await blob.arrayBuffer()),
        blob,
        mimeType: 'image/jpeg',
        extension: 'jpg',
        width,
        height
      };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  /* ------------------------------------------------------------------ *
   * 界面渲染
   * ------------------------------------------------------------------ */

  function updateControls() {
    const loaded = Boolean(state.parsed);
    const locked = isLocked();
    const converting = state.busy;

    dom.txtInput.disabled = locked;
    dom.coverFile.disabled = locked || !loaded;
    dom.coverTrigger.disabled = locked || !loaded;
    dom.bookTitle.disabled = locked || !loaded;
    dom.bookAuthor.disabled = locked || !loaded;
    dom.encodingSelect.disabled = locked || !loaded;
    dom.convertBtn.disabled = locked || !loaded;
    dom.resetCover.disabled = locked;
    dom.redownload.disabled = converting;
    dom.resetBtn.disabled = converting;
    dom.form.setAttribute('aria-busy', String(converting));
  }

  function clearError() {
    dom.errorBox.hidden = true;
    dom.errorText.textContent = '';
  }

  function clearResult() {
    if (state.result) {
      if (state.result.url) URL.revokeObjectURL(state.result.url);
      state.result = null;
    }
    dom.resultBox.hidden = true;
  }

  function showError(message) {
    clearResult();
    dom.errorText.textContent = message;
    dom.errorBox.hidden = false;
    dom.resultBox.hidden = true;
  }

  function revokeCustomCover() {
    if (state.customCover && state.customCover.url) {
      URL.revokeObjectURL(state.customCover.url);
    }
    state.customCover = null;
  }

  function setConvertingUI(active) {
    dom.convertBtn.classList.toggle('is-loading', active);
    dom.convertBtn.setAttribute('aria-busy', String(active));
    if (active) {
      state.progress = 0;
      dom.btnProgress.style.width = '0%';
      dom.btnText.textContent = '正在排版 · 0%';
    } else {
      dom.btnProgress.style.width = '0%';
      dom.btnText.textContent = '生成 EPUB';
    }
  }

  function setProgress(percent) {
    state.progress = Math.max(state.progress, Math.min(100, percent));
    dom.btnProgress.style.width = `${state.progress}%`;
    dom.btnText.textContent = `正在生成 · ${Math.round(state.progress)}%`;
  }

  function renderStats() {
    if (!state.decoded || !state.parsed) {
      dom.textStats.hidden = true;
      dom.parseNote.hidden = true;
      dom.parseNote.textContent = '';
      dom.parseNote.classList.remove('is-warning');
      return;
    }

    dom.textStats.hidden = false;
    const autoOption = dom.encodingSelect.querySelector('option[value="auto"]');
    if (autoOption) {
      autoOption.textContent = state.encodingPreference === 'auto'
        ? `自动 · ${shortEncodingLabel(state.decoded.encoding)}`
        : '自动识别';
    }
    dom.encodingSelect.value = state.encodingPreference;
    dom.charCount.textContent = formatNumber(state.charCount);
    dom.chapterCount.textContent = formatNumber(state.parsed.chapters.length);

    let note = '';
    let warning = false;
    if (state.decoded.replacementCount > 0) {
      note = `当前编码下有 ${formatNumber(state.decoded.replacementCount)} 个字符无法识别，建议更换「文本编码」。`;
      warning = true;
    } else if (state.parsed.mode === 'split') {
      note = `未发现章节标题，已按约 ${formatNumber(AUTO_SPLIT_CHARS)} 字自动分为 ${state.parsed.chapters.length} 节。`;
    } else if (state.parsed.mode === 'single') {
      note = '未发现章节标题，将作为单篇正文输出。';
    } else if (state.parsed.droppedTocEntries > 0) {
      note = `已忽略文前目录中的 ${state.parsed.droppedTocEntries} 条重复条目。`;
    }

    dom.parseNote.hidden = !note;
    dom.parseNote.textContent = note;
    dom.parseNote.classList.toggle('is-warning', warning);
  }

  function renderPreview(updateCover) {
    const loaded = Boolean(state.parsed);
    const title = getPreviewTitle();

    dom.previewBookTitle.textContent = title;
    dom.previewBookTitle.title = title;
    dom.previewBookAuthor.textContent = loaded ? `作者 · ${getAuthorName()}` : '等待书稿';
    dom.previewChapters.textContent = loaded ? formatNumber(state.parsed.chapters.length) : '—';
    dom.previewWords.textContent = loaded ? formatNumber(state.charCount) : '—';
    dom.previewWords.title = loaded ? `${formatNumber(state.charCount)} 字（不含空白）` : '';
    dom.coverImage.alt = loaded ? `《${title}》的封面预览` : '书籍封面预览';

    const custom = Boolean(state.customCover);
    dom.resetCover.hidden = !custom;
    if (custom) {
      dom.coverNote.textContent = '正在使用自定义封面 · 已自动优化尺寸与体积。';
      if (updateCover !== false) dom.coverImage.src = state.customCover.url;
      return;
    }

    dom.coverNote.textContent = INITIAL_COVER_NOTE;
    if (updateCover !== false) regenerateAutoCover().catch((error) => console.error('生成文字封面失败:', maskForLog(error)));
  }

  function renderAll(updateCover) {
    renderStats();
    renderPreview(updateCover);
    updateControls();
  }

  /* ------------------------------------------------------------------ *
   * 下载
   * ------------------------------------------------------------------ */

  function triggerDownload(url, filename) {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  /* ------------------------------------------------------------------ *
   * 读取 TXT 与元数据
   * ------------------------------------------------------------------ */

  async function loadTxtFile(file) {
    if (!file || isLocked()) return;

    if (extensionOf(file.name) !== 'txt') {
      showError('仅支持 .txt 格式的文本文件，请重新选择。');
      return;
    }
    if (file.size > MAX_TXT_BYTES) {
      showError(`TXT 文件不能超过 50 MB（当前 ${formatFileSize(file.size)}）。`);
      return;
    }
    if (file.size === 0) {
      showError('文件是空的，换一个包含文字的 TXT 试试。');
      return;
    }

    const token = (state.readToken += 1);
    state.reading = true;
    updateControls();

    try {
      const buffer = await file.arrayBuffer();
      if (token !== state.readToken) return;

      const bytes = new Uint8Array(buffer);
      const decoded = decodeText(bytes, { encoding: 'auto' });
      const parsed = parseChapters(decoded.text);
      const charCount = countCharacters(decoded.text);
      if (token !== state.readToken) return;

      // 所有步骤成功后才整体替换，失败时不会破坏上一份可用书稿。
      if (state.coverTimer) {
        clearTimeout(state.coverTimer);
        state.coverTimer = null;
      }
      clearResult();
      clearError();
      revokeCustomCover();

      state.txtFile = file;
      state.bytes = bytes;
      state.decoded = decoded;
      state.parsed = parsed;
      state.charCount = charCount;
      state.encodingPreference = 'auto';
      state.titleDirty = false;
      state.authorDirty = false;
      state.autoCover = null;
      state.autoToken += 1;

      const metadata = inferMetadata(file.name, decoded.text);
      dom.bookTitle.value = metadata.title;
      dom.bookAuthor.value = metadata.author;
      dom.bookTitle.title = metadata.title;
      dom.bookAuthor.title = metadata.author;

      dom.dropzone.classList.add('has-file');
      dom.dropzone.classList.remove('is-dragging');
      dom.dropTitle.textContent = file.name;
      dom.dropTitle.title = file.name;
      dom.dropHint.textContent = `${formatFileSize(file.size)} · 点击或拖拽可更换`;
      renderAll(true);
    } catch (error) {
      if (token === state.readToken) {
        console.error('读取书稿失败:', maskForLog(error));
        showError(friendlyErrorMessage(error));
      }
    } finally {
      if (token === state.readToken) {
        state.reading = false;
        updateControls();
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * 编码切换
   * ------------------------------------------------------------------ */

  function handleEncodingChange() {
    if (!state.bytes || !state.parsed || isLocked()) return;
    const preference = dom.encodingSelect.value;
    if (preference === state.encodingPreference) return;

    const previous = state.encodingPreference;
    state.encodingPreference = preference;
    clearError();
    clearResult();

    try {
      const decoded = decodeText(state.bytes, { encoding: preference });
      const parsed = parseChapters(decoded.text);
      state.decoded = decoded;
      state.parsed = parsed;
      state.charCount = countCharacters(decoded.text);
      state.autoCover = null;
      state.autoToken += 1;

      const metadata = inferMetadata(state.txtFile.name, decoded.text);
      if (!state.titleDirty) dom.bookTitle.value = metadata.title;
      if (!state.authorDirty) dom.bookAuthor.value = metadata.author;
      dom.bookTitle.title = dom.bookTitle.value;
      dom.bookAuthor.title = dom.bookAuthor.value;

      renderAll(true);
    } catch (error) {
      state.encodingPreference = previous;
      console.error('切换编码失败:', maskForLog(error));
      showError(friendlyErrorMessage(error));
      renderStats();
      dom.encodingSelect.value = previous;
    }
    updateControls();
  }

  /* ------------------------------------------------------------------ *
   * 自定义封面选择 / 拖入 / 还原
   * ------------------------------------------------------------------ */

  async function handleCoverFile(file) {
    if (!file || isLocked() || !state.parsed) return;

    if (!COVER_EXTENSIONS.has(extensionOf(file.name))) {
      showError('封面仅支持 JPG、PNG 或 WebP 图片。');
      return;
    }
    if (file.size > MAX_COVER_BYTES) {
      showError(`封面图片不能超过 10 MB（当前 ${formatFileSize(file.size)}）。`);
      return;
    }

    const token = (state.coverToken += 1);
    state.autoToken += 1;
    cancelScheduledCover();
    clearError();
    clearResult();
    state.coverBusy = true;
    dom.coverTrigger.classList.add('is-loading');
    dom.coverOverlayText.textContent = '正在处理封面…';
    updateControls();

    try {
      const prepared = await prepareCover(file);
      if (token !== state.coverToken) return;
      prepared.url = URL.createObjectURL(prepared.blob);
      const previous = state.customCover;
      state.customCover = prepared;
      if (previous && previous.url) URL.revokeObjectURL(previous.url);
      dom.coverOverlayText.textContent = '更换封面';
      renderPreview(true);
    } catch (error) {
      if (token === state.coverToken) {
        console.error('处理封面失败:', maskForLog(error));
        showError('封面图片无法读取或已损坏，请换一张 JPG、PNG 或 WebP 图片。');
        dom.coverOverlayText.textContent = '更换封面';
      }
    } finally {
      if (token === state.coverToken) {
        state.coverBusy = false;
        dom.coverTrigger.classList.remove('is-loading', 'is-dragging');
        updateControls();
      }
    }
  }

  function handleResetCover() {
    if (isLocked() || !state.customCover) return;
    clearError();
    clearResult();
    revokeCustomCover();
    state.autoCover = null;
    dom.coverOverlayText.textContent = '更换封面';
    renderPreview(false);
    // 先用当前已加载字体即时恢复，再异步等待完整字形子集后精修。
    try {
      state.autoCover = createAutoCover(getCoverTitle(), getCoverAuthorLine());
      dom.coverImage.src = state.autoCover.dataUrl;
    } catch (error) {
      console.error('恢复默认封面失败:', maskForLog(error));
    }
    regenerateAutoCover().catch((error) => console.error('生成文字封面失败:', maskForLog(error)));
    updateControls();
  }

  /* ------------------------------------------------------------------ *
   * 表单与转换
   * ------------------------------------------------------------------ */

  async function handleSubmit(event) {
    event.preventDefault();
    if (isLocked()) return;
    if (!state.parsed) {
      showError('请先选择一个 TXT 文件。');
      return;
    }

    const title = dom.bookTitle.value.trim();
    if (!title) {
      showError('请填写书名后再生成。');
      dom.bookTitle.focus();
      return;
    }
    const author = getAuthorName();

    clearError();
    clearResult();
    state.busy = true;
    state.progress = 0;
    setConvertingUI(true);
    updateControls();

    try {
      const cover = state.customCover || await ensureAutoCover();
      const chapters = state.parsed.chapters;
      const bytes = await buildEpub({
        title,
        author,
        chapters,
        cover,
        language: 'zh-CN'
      }, {
        onProgress: (percent) => setProgress(8 + percent * 0.88)
      });

      const blob = new Blob([bytes], { type: 'application/epub+zip' });
      if (!blob.size) throw new Error('EPUB output is empty');
      const filename = sanitizeFilename(title);
      const url = URL.createObjectURL(blob);

      state.result = {
        url,
        filename,
        size: blob.size,
        chapters: chapters.length
      };

      setProgress(100);
      dom.btnText.textContent = '生成完成';

      dom.resultName.textContent = filename;
      dom.resultName.title = filename;
      dom.resultMeta.textContent = `已生成 · ${formatNumber(chapters.length)} 章 · ${formatFileSize(blob.size)}`;
      dom.resultBox.hidden = false;

      // 保留下载地址供「重新下载」使用，不再立即 revoke；下一次转换或重置时释放。
      triggerDownload(url, filename);
    } catch (error) {
      console.error('生成 EPUB 失败:', maskForLog(error));
      setConvertingUI(false);
      showError(friendlyErrorMessage(error));
    } finally {
      state.busy = false;
      setConvertingUI(false);
      updateControls();
    }
  }

  function handleMetadataInput(kind) {
    if (isLocked()) return;
    if (kind === 'title') state.titleDirty = true;
    else state.authorDirty = true;
    clearError();
    clearResult();
    renderPreview(false);
    if (!state.customCover) {
      state.autoCover = null;
      scheduleAutoCover();
    }
  }

  /* ------------------------------------------------------------------ *
   * 重置
   * ------------------------------------------------------------------ */

  function resetAll() {
    if (isLocked()) return;
    state.readToken += 1;
    state.coverToken += 1;
    state.autoToken += 1;
    cancelScheduledCover();
    clearResult();
    clearError();
    revokeCustomCover();

    state.txtFile = null;
    state.bytes = null;
    state.decoded = null;
    state.parsed = null;
    state.charCount = 0;
    state.encodingPreference = 'auto';
    state.titleDirty = false;
    state.authorDirty = false;
    state.autoCover = null;
    state.progress = 0;

    dom.form.reset();
    dom.txtInput.value = '';
    dom.coverFile.value = '';
    dom.bookTitle.value = '';
    dom.bookAuthor.value = '';
    dom.bookTitle.title = '';
    dom.bookAuthor.title = '';
    const autoOption = dom.encodingSelect.querySelector('option[value="auto"]');
    if (autoOption) autoOption.textContent = '自动识别';

    dom.dropzone.classList.remove('has-file', 'is-dragging');
    dom.dropTitle.innerHTML = INITIAL_DROP_TITLE;
    dom.dropTitle.removeAttribute('title');
    dom.dropHint.textContent = INITIAL_DROP_HINT;

    dom.textStats.hidden = true;
    dom.parseNote.hidden = true;
    dom.parseNote.textContent = '';
    dom.parseNote.classList.remove('is-warning');

    dom.coverTrigger.classList.remove('is-loading', 'is-dragging');
    dom.coverOverlayText.textContent = '更换封面';
    setConvertingUI(false);

    renderAll(false);
    showFallbackAutoCover();
    regenerateAutoCover().catch((error) => console.error('恢复默认封面失败:', maskForLog(error)));
  }

  /* ------------------------------------------------------------------ *
   * 事件绑定
   * ------------------------------------------------------------------ */

  function bindTxtDropzone() {
    let dragDepth = 0;
    const isFileDrag = (event) => event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files');

    dom.dropzone.addEventListener('dragenter', (event) => {
      if (!isFileDrag(event) || isLocked()) return;
      event.preventDefault();
      dragDepth += 1;
      dom.dropzone.classList.add('is-dragging');
    });
    dom.dropzone.addEventListener('dragover', (event) => {
      if (!isFileDrag(event) || isLocked()) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      dom.dropzone.classList.add('is-dragging');
    });
    dom.dropzone.addEventListener('dragleave', (event) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dom.dropzone.classList.remove('is-dragging');
    });
    dom.dropzone.addEventListener('drop', (event) => {
      event.preventDefault();
      dragDepth = 0;
      dom.dropzone.classList.remove('is-dragging');
      if (isLocked()) return;
      const files = event.dataTransfer ? Array.from(event.dataTransfer.files || []) : [];
      if (!files.length) return;
      const txtFile = files.find((file) => extensionOf(file.name) === 'txt') || files[0];
      loadTxtFile(txtFile);
    });
  }

  function bindCoverDropzone() {
    let depth = 0;
    const clear = () => {
      depth = 0;
      dom.coverTrigger.classList.remove('is-dragging');
      dom.coverOverlayText.textContent = dom.coverTrigger.classList.contains('is-loading') ? '正在处理封面…' : '更换封面';
    };
    dom.coverTrigger.addEventListener('dragenter', (event) => {
      if (isLocked() || !state.parsed) return;
      event.preventDefault();
      depth += 1;
      dom.coverTrigger.classList.add('is-dragging');
      dom.coverOverlayText.textContent = '松开以更换封面';
    });
    dom.coverTrigger.addEventListener('dragover', (event) => {
      if (isLocked() || !state.parsed) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
    dom.coverTrigger.addEventListener('dragleave', (event) => {
      if (isLocked() || !state.parsed) return;
      event.preventDefault();
      depth = Math.max(0, depth - 1);
      if (depth === 0) clear();
    });
    dom.coverTrigger.addEventListener('drop', (event) => {
      if (isLocked() || !state.parsed) return;
      event.preventDefault();
      clear();
      const files = event.dataTransfer ? Array.from(event.dataTransfer.files || []) : [];
      if (!files.length) return;
      const cover = files.find((file) => COVER_EXTENSIONS.has(extensionOf(file.name))) || files[0];
      handleCoverFile(cover);
    });
  }

  function bindEvents() {
    dom.form.addEventListener('submit', handleSubmit);

    dom.txtInput.addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (file) loadTxtFile(file);
    });

    dom.bookTitle.addEventListener('input', () => handleMetadataInput('title'));
    dom.bookAuthor.addEventListener('input', () => handleMetadataInput('author'));
    dom.encodingSelect.addEventListener('change', handleEncodingChange);

    dom.coverTrigger.addEventListener('click', () => {
      if (isLocked() || !state.parsed) return;
      dom.coverFile.click();
    });

    dom.coverFile.addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (file) handleCoverFile(file);
    });

    dom.resetCover.addEventListener('click', handleResetCover);
    dom.redownload.addEventListener('click', () => {
      if (state.result) triggerDownload(state.result.url, state.result.filename);
    });
    dom.resetBtn.addEventListener('click', resetAll);

    bindTxtDropzone();
    bindCoverDropzone();

    // 防止文件被拖到上传区之外时，浏览器直接打开 / 下载该文件。
    window.addEventListener('dragover', (event) => {
      if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) event.preventDefault();
    });
    window.addEventListener('drop', (event) => {
      if (event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files')) event.preventDefault();
    });

    window.addEventListener('pagehide', () => {
      cancelScheduledCover();
      if (state.result && state.result.url) URL.revokeObjectURL(state.result.url);
      if (state.customCover && state.customCover.url) URL.revokeObjectURL(state.customCover.url);
    });
  }

  function init() {
    bindEvents();
    renderPreview(false);
    updateControls();
    // 首屏先立即用回退字体绘制，避免空白；在线字体就绪后再替换为最终版本。
    showFallbackAutoCover();
    regenerateAutoCover().catch((error) => console.error('初始化默认封面失败:', maskForLog(error)));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
