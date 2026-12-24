/*!
 * TXT / EPUB core
 * 纯函数式的文本解析与 EPUB 3 构建内核，不依赖 DOM。
 * 浏览器环境暴露为 window.EpubCore；Node 环境可直接 require 用于测试。
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../vendor/jszip.min.js'));
  } else {
    root.EpubCore = factory(root.JSZip);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (JSZip) {
  'use strict';

  if (!JSZip) {
    throw new Error('EpubCore requires JSZip to be loaded first.');
  }

  const EPUB_VERSION = '3.0';
  const AUTO_SPLIT_CHARS = 8000;
  const MAX_HEADING_LENGTH = 60;
  const MAX_TITLE_LENGTH = 80;
  const MAX_AUTHOR_LENGTH = 60;
  const DEFAULT_TITLE = '未命名书稿';
  const DEFAULT_AUTHOR = '佚名';
  const MIMETYPE = 'application/epub+zip';

  class EpubError extends Error {
    constructor(code, message) {
      super(message);
      this.name = 'EpubError';
      this.code = code;
    }
  }

  /* ------------------------------------------------------------------ *
   * 基础文本处理
   * ------------------------------------------------------------------ */

  const XML_INVALID_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFE\uFFFF]/g;

  function stripInvalidXmlChars(value) {
    return String(value).replace(XML_INVALID_RE, '');
  }

  function normalizeText(value) {
    return String(value)
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u2028\u2029\u0085]/g, '\n')
      .replace(/\f/g, '\n')
      .replace(XML_INVALID_RE, '');
  }

  function escapeXml(value) {
    return stripInvalidXmlChars(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function cleanInline(value, maxLength) {
    const cleaned = stripInvalidXmlChars(value == null ? '' : value)
      .replace(/\s+/g, ' ')
      .trim();
    if (!maxLength || cleaned.length <= maxLength) return cleaned;
    return Array.from(cleaned).slice(0, maxLength).join('').trim();
  }

  /**
   * 统计非空白字符数，按 Unicode 码点计，忽略常见空白字符。
   */
  function countCharacters(text) {
    const value = String(text || '');
    let count = 0;
    for (let i = 0; i < value.length; i += 1) {
      const code = value.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
        const next = value.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          i += 1;
          count += 1;
          continue;
        }
      }
      if (
        code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d ||
        code === 0x0b || code === 0x0c || code === 0xa0 || code === 0x3000 ||
        code === 0x1680 || code === 0x2028 || code === 0x2029 || code === 0x202f ||
        code === 0x205f || code === 0xfeff || (code >= 0x2000 && code <= 0x200a)
      ) {
        continue;
      }
      count += 1;
    }
    return count;
  }

  /* ------------------------------------------------------------------ *
   * 编码检测与解码
   * ------------------------------------------------------------------ */

  const ENCODING_LABELS = Object.freeze({
    'utf-8': 'UTF-8',
    'utf-16le': 'UTF-16 LE',
    'utf-16be': 'UTF-16 BE',
    'gb18030': 'GB18030 / GBK',
    'big5': 'Big5'
  });

  const ENCODING_ALIASES = Object.freeze({
    auto: 'auto',
    'auto-detect': 'auto',
    'utf-8': 'utf-8',
    utf8: 'utf-8',
    'utf-16': 'utf-16le',
    'utf-16le': 'utf-16le',
    utf16le: 'utf-16le',
    'utf-16be': 'utf-16be',
    utf16be: 'utf-16be',
    gb18030: 'gb18030',
    gbk: 'gb18030',
    gb2312: 'gb18030',
    'gbk-gb18030': 'gb18030',
    big5: 'big5',
    'big5-hkscs': 'big5'
  });

  function canonicalEncoding(value) {
    const key = String(value || '').trim().toLowerCase();
    return ENCODING_ALIASES[key] || null;
  }

  function friendlyEncoding(encoding) {
    return ENCODING_LABELS[canonicalEncoding(encoding)] || String(encoding || '').toUpperCase();
  }

  function asBytes(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    return null;
  }

  // 常用简体 + 繁体汉字表，用于区分「GB18030 误读 Big5」与真正的乱码。
  const COMMON_HANZI = new Set(Array.from(
    '的一是不了在人有我他這中大來上國個到說們為子和你地出道也時年得就那要下以生會自著去之過家學對可她裡後小麼心多天而能好都然沒日於起還發成事只作當想看文無開手十用主行方又如前所本見經頭面公同三已老從動兩長知民樣現分將外但身些與高意進把法此實回二理美點月明其種聲全工己話兒者向情部正名定女問力機給等幾很業最間新什打便位因重被走電四第門相次東政海口使教西再平真聽世氣信北少關并內加化由卻代軍產入先山五太水萬市眼體別處總才場師書比住員九笑性通目華報立馬命張活難神數件安表原車白應路期叫死常提感金何更反合放做系計或司利受光王果親界及今京務制解各任至清物台象記邊共風戰干接它許八特覺望直服毛林題建南度統色字請交愛讓認算論百吃義科怎元社術結六功指思非流每青管夫連遠資隊跟帶花快條院變聯言權往展陽經嗎吧啊'
  ));

  function decoderFor(encoding, fatal) {
    try {
      return new TextDecoder(encoding, { fatal: Boolean(fatal) });
    } catch (error) {
      throw new EpubError('UNSUPPORTED_ENCODING', '当前浏览器不支持所选编码，请换一种编码再试。');
    }
  }

  function countReplacements(value) {
    let count = 0;
    for (let i = 0; i < value.length; i += 1) {
      if (value.charCodeAt(i) === 0xfffd) count += 1;
    }
    return count;
  }

  function countDisallowedControls(value) {
    let count = 0;
    for (let i = 0; i < value.length; i += 1) {
      const code = value.charCodeAt(i);
      if (code === 0 || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || (code >= 0x7f && code <= 0x9f)) {
        count += 1;
      }
    }
    return count;
  }

  function scoreDecodedText(raw) {
    if (!raw) return -Infinity;
    const length = raw.length;
    const sampleLimit = 48000;
    const step = length > sampleLimit ? Math.ceil(length / sampleLimit) : 1;
    let score = 0;
    let samples = 0;
    let common = 0;
    let replacements = 0;
    let controls = 0;
    for (let i = 0; i < length; i += step) {
      const code = raw.charCodeAt(i);
      samples += 1;
      if (code === 0xfffd) {
        replacements += 1;
        score -= 80;
      } else if (
        (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
        (code >= 0x7f && code <= 0x9f)
      ) {
        controls += 1;
        score -= 45;
      } else if (code >= 0xd800 && code <= 0xdfff) {
        // 落单代理项通常意味着字节被错误地按 UTF-16 拆分了。
        score -= 20;
      } else if (code >= 0x20 && code < 0x7f) {
        score += 0.08;
      } else if (code >= 0x4e00 && code <= 0x9fff) {
        const ch = raw[i];
        score += 1;
        if (COMMON_HANZI.has(ch)) {
          common += 1;
          score += 5;
        }
      } else if (code >= 0x3400 && code <= 0x4dbf) {
        // 扩展 A 区生僻字：错位解码 ASCII 常落入这里，权重略低于正常可打印 ASCII。
        score += 0.05;
      } else if (code >= 0x20000 && code <= 0x2fa1f) {
        score += 0.2;
      } else if (code >= 0x3040 && code <= 0x30ff) {
        score += 0.4;
      } else if (code >= 0xe000 && code <= 0xf8ff) {
        score -= 12;
      } else if (code >= 0x3000 && code <= 0x303f) {
        score += 0.35;
      } else if (code >= 0xff00 && code <= 0xffef) {
        score += 0.15;
      } else {
        score -= 0.06;
      }
    }
    /* 乱码往往随机碰中少量常用字，过高替换率必须一票否决。 */
    if (replacements / samples > 0.08) score -= 10000;
    if (controls / samples > 0.05) score -= 10000;
    // 对极短文本，常用字奖励容易失真，压低权重差。
    if (samples < 12) return score * 0.2 + common;
    return score;
  }

  function finalizeDecoded(raw, encoding, extra) {
    const replacementCount = countReplacements(raw);
    const controlCount = countDisallowedControls(raw);
    const text = normalizeText(raw);
    if (!text.trim()) {
      throw new EpubError('EMPTY_FILE', '文件是空的，换一个包含文字的 TXT 试试。');
    }
    return Object.assign({
      text,
      encoding,
      replacementCount,
      controlCount
    }, extra || {});
  }

  function decodeStrict(raw, encoding, extra) {
    try {
      const decoder = decoderFor(encoding, true);
      return finalizeDecoded(decoder.decode(raw), encoding, extra);
    } catch (error) {
      if (error instanceof EpubError) throw error;
      return null;
    }
  }

  function looksLikeUtf16(bytes) {
    const pairs = Math.min(Math.floor(bytes.length / 2), 4096);
    if (pairs < 2) return null;
    let evenZeros = 0;
    let oddZeros = 0;
    for (let i = 0; i < pairs * 2; i += 2) {
      if (bytes[i] === 0) evenZeros += 1;
      if (bytes[i + 1] === 0) oddZeros += 1;
    }
    if (oddZeros / pairs > 0.3 && oddZeros > evenZeros * 3) return 'utf-16le';
    if (evenZeros / pairs > 0.3 && evenZeros > oddZeros * 3) return 'utf-16be';
    return null;
  }

  function decodeAuto(bytes) {
    // 1. BOM 的优先级最高。
    if (bytes.length >= 4) {
      if (bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0 && bytes[3] === 0) {
        throw new EpubError('UNSUPPORTED_ENCODING', '暂不支持 UTF-32 文本，请先另存为 UTF-8 或 UTF-16。');
      }
      if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0xfe && bytes[3] === 0xff) {
        throw new EpubError('UNSUPPORTED_ENCODING', '暂不支持 UTF-32 文本，请先另存为 UTF-8 或 UTF-16。');
      }
    }
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      const decoded = decodeStrict(bytes.subarray(3), 'utf-8', { auto: true, bom: true });
      if (!decoded) throw new EpubError('UNREADABLE_ENCODING', '文件带有 UTF-8 标记，但内容已损坏。');
      return decoded;
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
      const decoded = decodeStrict(bytes.subarray(2), 'utf-16le', { auto: true, bom: true });
      if (!decoded) throw new EpubError('UNREADABLE_ENCODING', '文件带有 UTF-16 LE 标记，但内容已损坏。');
      return decoded;
    }
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      const decoded = decodeStrict(bytes.subarray(2), 'utf-16be', { auto: true, bom: true });
      if (!decoded) throw new EpubError('UNREADABLE_ENCODING', '文件带有 UTF-16 BE 标记，但内容已损坏。');
      return decoded;
    }

    // 2. 无 BOM 时先尝试 UTF-8。包含 NUL 或孤立代理项的文件不当作普通 UTF-8。
    let hasNul = false;
    const probeLength = Math.min(bytes.length, 8192);
    for (let i = 0; i < probeLength; i += 1) {
      if (bytes[i] === 0) { hasNul = true; break; }
    }
    if (!hasNul) {
      const utf8 = decodeStrict(bytes, 'utf-8', { auto: true });
      if (utf8) return utf8;
    }

    // 3. ASCII 占比较高的无 BOM UTF-16 具有稳定的零字节分布，优先按字节序严格解码。
    const sniffedUtf16 = looksLikeUtf16(bytes);
    if (sniffedUtf16) {
      const strictUtf16 = decodeStrict(bytes, sniffedUtf16, { auto: true });
      if (strictUtf16) return strictUtf16;
    }

    // 4. 对常见的双字节编码与无 BOM 的 UTF-16 打分，选择最可信的一种。
    const candidates = ['gb18030', 'big5', 'utf-16le', 'utf-16be'];
    let best = null;
    for (const encoding of candidates) {
      let raw;
      try {
        raw = decoderFor(encoding, false).decode(bytes);
      } catch (error) {
        continue;
      }
      const score = scoreDecodedText(raw);
      const replacements = countReplacements(raw);
      const controls = countDisallowedControls(raw);
      const candidate = { encoding, raw, score, replacements, controls };
      if (!best || candidate.score > best.score) best = candidate;
    }
    if (!best) throw new EpubError('UNREADABLE_ENCODING', '无法识别文本编码，请在编码选项中手动选择。');

    const rawLength = Math.max(best.raw.length, 1);
    const suspicious = best.replacements / rawLength > 0.03 || best.controls / rawLength > 0.03;
    if (suspicious) {
      // 纯 ASCII 之外的内容如果两种中文编码都解不开，优先提示手动选择，而不是输出乱码。
      const fallback = decodeStrict(bytes, looksLikeUtf16(bytes) || 'utf-8', { auto: true });
      if (fallback) return fallback;
      throw new EpubError('UNREADABLE_ENCODING', '无法可靠识别文本编码，请在编码选项中手动选择。');
    }
    return finalizeDecoded(best.raw, best.encoding, { auto: true });
  }

  /**
   * 将 TXT 字节解码为文本。
   * @param {ArrayBuffer|Uint8Array} input
   * @param {{encoding?: string}} [options] encoding 为 auto（默认）或具体编码
   * @returns {{text:string, encoding:string, auto:boolean, replacementCount:number, controlCount:number}}
   */
  function decodeText(input, options) {
    const bytes = asBytes(input);
    if (!bytes) throw new EpubError('INVALID_INPUT', '无法读取文件内容，请重新选择文件。');
    if (bytes.length === 0) throw new EpubError('EMPTY_FILE', '文件是空的，换一个包含文字的 TXT 试试。');

    const requested = canonicalEncoding((options && options.encoding) || 'auto');
    if (!requested) throw new EpubError('UNSUPPORTED_ENCODING', '不支持所选编码，请换一种编码再试。');
    if (requested === 'auto') return decodeAuto(bytes);

    const raw = decoderFor(requested, false).decode(bytes);
    return finalizeDecoded(raw, requested, { auto: false });
  }

  /* ------------------------------------------------------------------ *
   * 书名、作者与章节解析
   * ------------------------------------------------------------------ */

  const CN_NUMERAL = '[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟廿卅]+';
  const DIGIT_NUMERAL = '[0-9０-９]+';
  const NUMBER_TOKEN = `(?:${CN_NUMERAL}|${DIGIT_NUMERAL})`;
  const SEPARATOR = '[\\s:：、.．·—\\-]';

  const CHAPTER_RE = new RegExp(`^第\\s*${NUMBER_TOKEN}\\s*[章回](.*)$`);
  const VOLUME_RE = new RegExp(`^第\\s*${NUMBER_TOKEN}\\s*卷(.*)$`);
  const PART_RE = new RegExp(`^第\\s*${NUMBER_TOKEN}\\s*部(?:$|${SEPARATOR}.*$)`);
  const VOLUME_ALT_RE = new RegExp(`^卷\\s*${NUMBER_TOKEN}(.*)$`);
  const SECTION_RE = new RegExp(`^第\\s*${NUMBER_TOKEN}\\s*[节集篇](?:$|${SEPARATOR}.*$)`);
  const SPECIAL_RE = /^(?:楔子|序章|序言|引言|引子|前言|后记|尾声|终章|终局|完本感言|完结感言|后序|序)(?:$|[\s:：、.．·—\-].*)$/;
  const EXTRA_RE = new RegExp(`^(?:番外(?:篇)?|外传|附录)(?:\\s*${NUMBER_TOKEN})?(?:$|${SEPARATOR}.*$)`);
  const ENGLISH_RE = /^(?:chapter|part)\s+(?:\d+|[ivxlcdm]+)\b.{0,48}$/i;
  const BAD_HEADING_END_RE = /[。；，、]$/;
  const SEPARATOR_START_RE = /^[\s:：、.．·—\-]/;
  // 无分隔符时，「第一章的内容…」「第二卷讲述了…」更像正文残行而不是标题。
  const PROSE_CONTINUATION_RE = /^[的中里内所讲写说描介提到]/;

  const TITLE_LINE_RE = /^(?:书\s*名|标\s*题)\s*[:：]\s*(.+)$/;
  const AUTHOR_LINE_RE = /^(?:作\s*者|著\s*者|作\s*家)\s*[:：]\s*(.+)$/;
  const BRACKET_TITLE_RE = /^《([^《》]+)》$/;
  const AUTHOR_SUFFIX_RE = /(?:\s+(?:原著|编著|主编|著|编|译|撰)\s*|[（(【\[]\s*(?:原著|编著|主编|著|编|译|撰)\s*[）)】\]]\s*)$/;

  function looksLikeProseTail(tail) {
    return Boolean(tail) && !SEPARATOR_START_RE.test(tail) && PROSE_CONTINUATION_RE.test(tail);
  }

  function headingInfo(rawLine) {
    const line = String(rawLine || '').trim();
    if (!line || line.length > MAX_HEADING_LENGTH) return null;
    if (BAD_HEADING_END_RE.test(line)) return null;

    const volume = line.match(VOLUME_RE) || line.match(VOLUME_ALT_RE);
    if (PART_RE.test(line) || (volume && !looksLikeProseTail(volume[1]))) {
      return { kind: 'volume' };
    }
    const chapter = line.match(CHAPTER_RE);
    if ((chapter && !looksLikeProseTail(chapter[1])) || SECTION_RE.test(line)) {
      return { kind: 'chapter' };
    }
    if (SPECIAL_RE.test(line) || EXTRA_RE.test(line)) {
      return { kind: 'chapter' };
    }
    if (ENGLISH_RE.test(line)) {
      return { kind: 'chapter' };
    }
    return null;
  }

  function isWrappedTitleLine(line) {
    return BRACKET_TITLE_RE.test(line) && line.length <= MAX_TITLE_LENGTH + 2;
  }

  function isDirectoryNoise(line) {
    return /^目\s*录$/.test(line) || /^contents$/i.test(line);
  }

  function isMetadataNoiseLine(line) {
    const value = line.trim();
    if (!value) return true;
    if (TITLE_LINE_RE.test(value) || AUTHOR_LINE_RE.test(value)) return true;
    if (isWrappedTitleLine(value)) return true;
    if (isDirectoryNoise(value)) return true;
    return false;
  }

  function cleanTitleValue(raw) {
    let value = cleanInline(raw, 120);
    const titled = value.match(/^《([^》]+)》$/);
    if (titled) value = titled[1].trim();
    return cleanInline(value, MAX_TITLE_LENGTH);
  }

  function cleanAuthorValue(raw) {
    let value = cleanInline(raw, 100);
    const titled = value.match(/^《([^》]+)》$/);
    if (titled) value = titled[1].trim();
    // 去掉「张三 著」「李四（译）」这类缀尾，但保留名字本身。
    value = value.replace(AUTHOR_SUFFIX_RE, '').trim();
    return cleanInline(value, MAX_AUTHOR_LENGTH);
  }

  function extractHeaderMetadata(text) {
    const lines = normalizeText(text).split('\n');
    const result = { title: '', author: '' };
    let inspected = 0;
    let firstContentSeen = false;
    for (let i = 0; i < lines.length && inspected < 80; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      inspected += 1;
      if (headingInfo(line)) break;

      if (!result.title) {
        const titleMatch = line.match(TITLE_LINE_RE);
        if (titleMatch) {
          let value = titleMatch[1];
          // 兼容「书名：xxx 作者：yyy」写在同一行的文件。
          const inlineAuthor = value.match(/^(.*?)\s+(?:作\s*者|著\s*者)\s*[:：]\s*(.+)$/);
          if (inlineAuthor) {
            value = inlineAuthor[1];
            if (!result.author) result.author = cleanAuthorValue(inlineAuthor[2]);
          }
          result.title = cleanTitleValue(value);
          firstContentSeen = true;
          continue;
        }
        if (!firstContentSeen && isWrappedTitleLine(line)) {
          result.title = cleanTitleValue(line);
          firstContentSeen = true;
          continue;
        }
      }
      if (!result.author) {
        const authorMatch = line.match(AUTHOR_LINE_RE);
        if (authorMatch) {
          result.author = cleanAuthorValue(authorMatch[1]);
          firstContentSeen = true;
          continue;
        }
      }
      if (result.title && result.author) break;
      firstContentSeen = true;
      if (inspected >= 40) break;
    }
    return result;
  }

  function stripExtension(filename) {
    return String(filename || '').replace(/\.[^./\\]+$/, '');
  }

  /**
   * 从文件名与正文开头推断书名、作者。作者仅作自动填充，界面层应允许用户修改。
   */
  function inferMetadata(filename, text) {
    const basename = stripExtension(filename);
    const header = extractHeaderMetadata(text || '');
    let title = '';
    const bracket = basename.match(/《([^》]+)》/);
    if (bracket && bracket[1].trim()) title = cleanTitleValue(bracket[1]);
    if (!title) title = header.title;
    if (!title) title = cleanTitleValue(basename.replace(/_+/g, ' '));
    if (!title || /^[.\s·_-]+$/.test(title)) title = DEFAULT_TITLE;
    return { title: title || DEFAULT_TITLE, author: header.author || '' };
  }

  function toParagraphs(lines) {
    const paragraphs = [];
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (line) paragraphs.push(line);
    }
    return paragraphs;
  }

  function normalizedHeadingKey(title) {
    return String(title || '')
      .replace(/[\s\u3000]+/g, '')
      .replace(/[.．·…—\-]{2,}[0-9０-９]+$/, '')
      .replace(/[（(][0-9０-９]+[）)]$/, '');
  }

  function splitOversizedParagraph(paragraph, limit) {
    const chunks = [];
    let remaining = paragraph;
    while (remaining.length > limit) {
      let cut = limit;
      const windowText = remaining.slice(0, limit + 1);
      const breakAt = Math.max(
        windowText.lastIndexOf('。'), windowText.lastIndexOf('！'), windowText.lastIndexOf('？'),
        windowText.lastIndexOf('；'), windowText.lastIndexOf('!'), windowText.lastIndexOf('?'),
        windowText.lastIndexOf('…')
      );
      if (breakAt >= Math.floor(limit * 0.6)) cut = breakAt + 1;
      // 避免把代理对拆成两半。
      if (cut > 0) {
        const code = remaining.charCodeAt(cut - 1);
        if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
      }
      if (cut < 1) cut = 1;
      const chunk = remaining.slice(0, cut).trim();
      if (chunk) chunks.push(chunk);
      remaining = remaining.slice(cut).trimStart();
    }
    const tail = remaining.trim();
    if (tail) chunks.push(tail);
    return chunks;
  }

  function fallbackChapters(text, threshold) {
    const limit = Number.isFinite(threshold) && threshold >= 500 ? threshold : AUTO_SPLIT_CHARS;
    const paragraphs = toParagraphs(text.split('\n'));
    if (!paragraphs.length) throw new EpubError('EMPTY_FILE', '文件是空的，换一个包含文字的 TXT 试试。');

    const expanded = [];
    for (const paragraph of paragraphs) {
      if (paragraph.length > limit) expanded.push(...splitOversizedParagraph(paragraph, limit));
      else expanded.push(paragraph);
    }

    const total = expanded.reduce((sum, paragraph) => sum + paragraph.length, 0);
    if (expanded.length === 1 || total <= limit) {
      return [{ title: '正文', kind: 'chapter', paragraphs: expanded }];
    }

    const parts = [];
    let current = [];
    let currentLength = 0;
    const flush = () => {
      if (!current.length) return;
      parts.push(current);
      current = [];
      currentLength = 0;
    };
    for (const paragraph of expanded) {
      if (current.length && currentLength + paragraph.length > limit) flush();
      current.push(paragraph);
      currentLength += paragraph.length;
      if (currentLength >= limit) flush();
    }
    flush();
    if (parts.length === 1) return [{ title: '正文', kind: 'chapter', paragraphs: parts[0] }];
    return parts.map((chunk, index) => ({
      title: `正文 · ${index + 1}`,
      kind: 'chapter',
      paragraphs: chunk
    }));
  }

  /**
   * 解析章节。始终返回可转换的结果：
   * - 有章节标记：按标记切分，并保留文前序言；
   * - 没有章节标记：短文作为「正文」，长文按 AUTO_SPLIT_CHARS 自动分节。
   * @param {string} input
   * @param {{splitThreshold?: number}} [options]
   */
  function parseChapters(input, options) {
    const text = normalizeText(input == null ? '' : input);
    if (!text.trim()) throw new EpubError('EMPTY_FILE', '文件是空的，换一个包含文字的 TXT 试试。');
    const lines = text.split('\n');
    const headings = [];
    for (let index = 0; index < lines.length; index += 1) {
      const info = headingInfo(lines[index]);
      if (info) headings.push({ index, title: lines[index].trim(), kind: info.kind });
    }

    if (!headings.length) {
      const chapters = fallbackChapters(text, options && options.splitThreshold);
      return {
        chapters,
        mode: chapters.length > 1 ? 'split' : 'single',
        detectedHeadings: false,
        droppedTocEntries: 0
      };
    }

    let chapters = [];
    const firstHeadingLine = headings[0].index;
    const preambleLines = lines.slice(0, firstHeadingLine).filter((line) => !isMetadataNoiseLine(line));
    const prefaceParagraphs = toParagraphs(preambleLines);
    if (prefaceParagraphs.length) {
      chapters.push({ title: '序言', kind: 'preface', paragraphs: prefaceParagraphs });
    }

    for (let i = 0; i < headings.length; i += 1) {
      const heading = headings[i];
      const nextLine = i + 1 < headings.length ? headings[i + 1].index : lines.length;
      chapters.push({
        title: heading.title,
        kind: heading.kind,
        paragraphs: toParagraphs(lines.slice(heading.index + 1, nextLine))
      });
    }

    // TXT 文前常带一份章节目录：这些标题行之间没有正文，且稍后会再次出现。
    const contentTitleKeys = new Set(
      chapters.filter((chapter) => chapter.paragraphs.length > 0).map((chapter) => normalizedHeadingKey(chapter.title))
    );
    const beforeCleanup = chapters.length;
    chapters = chapters.filter((chapter) => chapter.paragraphs.length > 0 || !contentTitleKeys.has(normalizedHeadingKey(chapter.title)));

    return {
      chapters,
      mode: 'chapters',
      detectedHeadings: true,
      droppedTocEntries: beforeCleanup - chapters.length
    };
  }

  /* ------------------------------------------------------------------ *
   * EPUB 3 构建
   * ------------------------------------------------------------------ */

  function randomUuid() {
    if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
      const random = (Math.random() * 16) | 0;
      const value = char === 'x' ? random : ((random & 0x3) | 0x8);
      return value.toString(16);
    });
  }

  function formatModified(dateValue) {
    let date = dateValue instanceof Date ? dateValue : new Date(dateValue || Date.now());
    if (Number.isNaN(date.getTime())) date = new Date();
    return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  function padNumber(value, width) {
    return String(value).padStart(width, '0');
  }

  function normalizeLanguage(value) {
    const language = cleanInline(value || 'zh-CN', 35);
    return /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(language) ? language : 'zh-CN';
  }

  function safeCover(cover) {
    if (!cover) return null;
    const bytes = asBytes(cover.bytes || cover.data);
    const config = {
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/png': 'png'
    };
    const mimeType = String(cover.mimeType || '').toLowerCase();
    const extension = config[mimeType];
    if (!bytes || !bytes.length || !extension) {
      throw new EpubError('INVALID_COVER', '封面图片格式无效，仅支持已处理的 JPG 或 PNG 图片。');
    }
    const width = Number.isFinite(Number(cover.width)) && Number(cover.width) > 0 ? Math.round(Number(cover.width)) : 600;
    const height = Number.isFinite(Number(cover.height)) && Number(cover.height) > 0 ? Math.round(Number(cover.height)) : 800;
    return {
      bytes,
      mimeType: extension === 'jpg' ? 'image/jpeg' : 'image/png',
      extension,
      width,
      height
    };
  }

  const STYLESHEET = `@charset "UTF-8";
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  padding: 0;
  color: #111;
  background: #fff;
  font-family: "Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;
  line-height: 1.9;
  text-align: justify;
}
.chapter { padding: 1.4em 6% 2.2em; }
.chapter-title {
  margin: 1.2em 0 1.9em;
  padding-bottom: 0.65em;
  color: #111;
  font-family: "Orbitron", "Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 1.55em;
  font-weight: 700;
  line-height: 1.45;
  letter-spacing: 0.07em;
  text-align: center;
  border-bottom: 1px solid #111;
  page-break-after: avoid;
  break-after: avoid;
}
.chapter p {
  margin: 0 0 0.55em;
  text-indent: 2em;
  orphans: 2;
  widows: 2;
  word-wrap: break-word;
}
body.cover { margin: 0; padding: 0; background: #fff; text-align: center; }
.cover-svg { display: block; width: 100%; height: 100vh; margin: 0; padding: 0; }
.navigation { padding: 1.6em 6%; text-align: left; }
.toc-title {
  margin: 0.8em 0 1.4em;
  padding-bottom: 0.6em;
  font-family: "Orbitron", "Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 1.7em;
  letter-spacing: 0.1em;
  border-bottom: 1px solid #111;
}
nav ol { margin: 0; padding: 0; list-style: none; }
nav li { margin: 0.7em 0; font-size: 1.02em; }
nav a { color: #111; text-decoration: none; }
nav h2 { margin: 1.8em 0 0.8em; font-size: 1em; letter-spacing: 0.1em; }
`;

  function renderChapterDocument(chapter, index, title, language) {
    const paras = chapter.paragraphs.length
      ? `${chapter.paragraphs.map((paragraph) => `    <p>${escapeXml(paragraph)}</p>`).join('\n')}\n`
      : '';
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(language)}" lang="${escapeXml(language)}">
<head>
  <meta charset="utf-8"/>
  <title>${escapeXml(chapter.title)}</title>
  <link rel="stylesheet" type="text/css" href="../style.css"/>
</head>
<body epub:type="bodymatter">
  <section class="chapter${chapter.kind === 'volume' ? ' volume' : ''}" epub:type="chapter" id="chapter-${index + 1}">
    <h1 class="chapter-title">${escapeXml(chapter.title)}</h1>
${paras}  </section>
</body>
</html>`;
  }

  function renderCoverDocument(cover, title, language) {
    const href = `../images/cover.${cover.extension}`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(language)}" lang="${escapeXml(language)}">
<head>
  <meta charset="utf-8"/>
  <title>封面</title>
  <link rel="stylesheet" type="text/css" href="../style.css"/>
</head>
<body class="cover" epub:type="cover">
  <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" class="cover-svg" version="1.1" viewBox="0 0 ${cover.width} ${cover.height}" preserveAspectRatio="xMidYMid meet" role="img" aria-labelledby="cover-title">
    <title id="cover-title">${escapeXml(title)} · 封面</title>
    <image width="${cover.width}" height="${cover.height}" xlink:href="${escapeXml(href)}"/>
  </svg>
</body>
</html>`;
  }

  function renderNavDocument(bookTitle, chapters, cover, language) {
    const items = [];
    if (cover) {
      items.push('      <li><a href="text/cover.xhtml">封面</a></li>');
    }
    chapters.forEach((chapter) => {
      items.push(`      <li><a href="text/${chapter.id}.xhtml">${escapeXml(chapter.title)}</a></li>`);
    });
    const landmarks = [];
    if (cover) landmarks.push('      <li><a epub:type="cover" href="text/cover.xhtml">封面</a></li>');
    const bodyStart = chapters.find((chapter) => chapter.kind !== 'preface') || chapters[0];
    landmarks.push(`      <li><a epub:type="bodymatter" href="text/${bodyStart.id}.xhtml">正文</a></li>`);
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(language)}" lang="${escapeXml(language)}">
<head>
  <meta charset="utf-8"/>
  <title>目录 · ${escapeXml(bookTitle)}</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body class="navigation">
  <nav epub:type="toc" id="toc">
    <h1 class="toc-title">目录</h1>
    <ol>
${items.join('\n')}
    </ol>
  </nav>
  <nav epub:type="landmarks" id="landmarks" hidden="hidden">
    <h2>阅读导航</h2>
    <ol>
${landmarks.join('\n')}
    </ol>
  </nav>
</body>
</html>`;
  }

  function renderNcx(identifier, bookTitle, author, chapters, cover, language) {
    let playOrder = 0;
    const points = [];
    if (cover) {
      playOrder += 1;
      points.push(`    <navPoint id="nav-cover" playOrder="${playOrder}">
      <navLabel><text>封面</text></navLabel>
      <content src="text/cover.xhtml"/>
    </navPoint>`);
    }
    chapters.forEach((chapter) => {
      playOrder += 1;
      points.push(`    <navPoint id="nav-${chapter.id}" playOrder="${playOrder}">
      <navLabel><text>${escapeXml(chapter.title)}</text></navLabel>
      <content src="text/${chapter.id}.xhtml"/>
    </navPoint>`);
    });
    return `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="${escapeXml(language)}">
  <head>
    <meta name="dtb:uid" content="${escapeXml(identifier)}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(bookTitle)}</text></docTitle>
  <docAuthor><text>${escapeXml(author)}</text></docAuthor>
  <navMap>
${points.join('\n')}
  </navMap>
</ncx>`;
  }

  function renderPackage(identifier, bookTitle, author, language, modified, chapters, cover) {
    const manifest = [
      '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
      '    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
      '    <item id="css" href="style.css" media-type="text/css"/>'
    ];
    const spine = [];
    if (cover) {
      manifest.push(`    <item id="cover-image" href="images/cover.${cover.extension}" media-type="${cover.mimeType}" properties="cover-image"/>`);
      manifest.push('    <item id="cover-page" href="text/cover.xhtml" media-type="application/xhtml+xml" properties="svg"/>');
      spine.push('    <itemref idref="cover-page"/>');
    }
    chapters.forEach((chapter) => {
      manifest.push(`    <item id="${chapter.id}" href="text/${chapter.id}.xhtml" media-type="application/xhtml+xml"/>`);
      spine.push(`    <itemref idref="${chapter.id}"/>`);
    });
    const legacyCover = cover ? '\n    <meta name="cover" content="cover-image"/>' : '';
    return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="${EPUB_VERSION}" unique-identifier="pub-id" xml:lang="${escapeXml(language)}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="pub-id">${escapeXml(identifier)}</dc:identifier>
    <dc:title>${escapeXml(bookTitle)}</dc:title>
    <dc:creator>${escapeXml(author)}</dc:creator>
    <dc:language>${escapeXml(language)}</dc:language>
    <dc:date>${modified.slice(0, 10)}</dc:date>
    <meta property="dcterms:modified">${modified}</meta>${legacyCover}
  </metadata>
  <manifest>
${manifest.join('\n')}
  </manifest>
  <spine toc="ncx">
${spine.join('\n')}
  </spine>
</package>`;
  }

  /**
   * 生成 EPUB 3 字节。包含兼容旧阅读器的 NCX 目录，所有资源均位于 OEBPS 并登记在 OPF 清单中。
   * @param {{title:string, author?:string, chapters:Array, cover?:object, language?:string, identifier?:string, modified?:string|Date}} input
   * @param {{onProgress?:(percent:number)=>void}} [options]
   * @returns {Promise<Uint8Array>}
   */
  async function buildEpub(input, options) {
    if (!input || typeof input !== 'object') throw new EpubError('INVALID_INPUT', '缺少书籍信息。');
    const sourceChapters = Array.isArray(input.chapters) ? input.chapters : [];
    if (!sourceChapters.length) throw new EpubError('NO_CONTENT', '书稿中没有可写入的章节。');

    const bookTitle = cleanInline(input.title, MAX_TITLE_LENGTH) || DEFAULT_TITLE;
    const author = cleanInline(input.author, MAX_AUTHOR_LENGTH) || DEFAULT_AUTHOR;
    const language = normalizeLanguage(input.language);
    const identifier = cleanInline(input.identifier || `urn:uuid:${randomUuid()}`, 180);
    const modified = formatModified(input.modified);
    const cover = safeCover(input.cover);
    const chapters = sourceChapters.map((chapter, index) => {
      const title = cleanInline(chapter && chapter.title, 120) || `第 ${index + 1} 章`;
      const paragraphs = Array.isArray(chapter && chapter.paragraphs)
        ? chapter.paragraphs
          .map((paragraph) => stripInvalidXmlChars(paragraph == null ? '' : paragraph).trim())
          .filter(Boolean)
        : [];
      let kind = 'chapter';
      if (chapter && chapter.kind === 'volume') kind = 'volume';
      else if (chapter && chapter.kind === 'preface') kind = 'preface';
      return {
        id: `chapter-${padNumber(index + 1, 3)}`,
        title,
        paragraphs,
        kind
      };
    });

    const zip = new JSZip();
    // mimetype 必须是压缩包的第一个文件，且不压缩、不附带额外字段。
    zip.file('mimetype', MIMETYPE, { compression: 'STORE' });
    zip.file('META-INF/container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`);

    zip.file('OEBPS/style.css', STYLESHEET);
    zip.file('OEBPS/nav.xhtml', renderNavDocument(bookTitle, chapters, cover, language));
    zip.file('OEBPS/toc.ncx', renderNcx(identifier, bookTitle, author, chapters, cover, language));
    zip.file('OEBPS/content.opf', renderPackage(identifier, bookTitle, author, language, modified, chapters, cover));

    chapters.forEach((chapter, index) => {
      zip.file(`OEBPS/text/${chapter.id}.xhtml`, renderChapterDocument(chapter, index, bookTitle, language));
    });

    if (cover) {
      zip.file(`OEBPS/images/cover.${cover.extension}`, cover.bytes, { binary: true });
      zip.file('OEBPS/text/cover.xhtml', renderCoverDocument(cover, bookTitle, language));
    }

    const onProgress = options && typeof options.onProgress === 'function' ? options.onProgress : null;
    return zip.generateAsync({
      type: 'uint8array',
      mimeType: MIMETYPE,
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    }, (metadata) => {
      if (onProgress) onProgress(Math.max(0, Math.min(100, Number(metadata.percent) || 0)));
    });
  }

  /**
   * 生成适合各平台文件系统的 .epub 文件名（不是完整路径）。
   */
  function sanitizeFilename(title) {
    let name = stripInvalidXmlChars(title == null ? '' : title)
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[.\s]+|[.\s]+$/g, '');
    name = Array.from(name).slice(0, 80).join('').replace(/[.\s]+$/g, '');
    if (!name) name = DEFAULT_TITLE;
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) name = `_${name}`;
    return `${name}.epub`;
  }

  return Object.freeze({
    EPUB_VERSION,
    AUTO_SPLIT_CHARS,
    EpubError,
    decodeText,
    friendlyEncoding,
    countCharacters,
    inferMetadata,
    parseChapters,
    buildEpub,
    sanitizeFilename,
    escapeXml
  });
});
