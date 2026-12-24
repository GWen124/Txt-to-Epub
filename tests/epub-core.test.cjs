'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const JSZip = require('../vendor/jszip.min.js');
const Core = require('../assets/epub-core.js');

/* ------------------------------------------------------------------ *
 * Helpers & fixtures
 * ------------------------------------------------------------------ */

function fromHex(hex) {
  return Uint8Array.from(hex.match(/../g).map((pair) => parseInt(pair, 16)));
}

function utf8(text) {
  return new TextEncoder().encode(text);
}

function utf16le(text, bom) {
  const encoded = Buffer.from(text, 'utf16le');
  return bom ? Uint8Array.from([0xff, 0xfe, ...encoded]) : Uint8Array.from(encoded);
}

function utf16be(text, bom) {
  const le = Buffer.from(text, 'utf16le');
  const out = new Uint8Array(le.length);
  for (let i = 0; i < le.length; i += 2) {
    out[i] = le[i + 1];
    out[i + 1] = le[i];
  }
  return bom ? Uint8Array.from([0xfe, 0xff, ...out]) : out;
}

// 由 Python codecs 生成的真实字节，用于验证浏览器端自动编码判断。
const GB18030_SIMPLE_HEX = 'd5e2cac7d2bbb6cebcf2cce5d6d0cec4a3acd3c3c0b4b2e2cad4b1e0c2ebcab6b1f0cac7b7f1d5fdc8b7a1a3cbfbbef5b5c3bdf1ccecccecc6f8badcbac3a3acd3dacac7bef6b6a8b3f6c8a5d7dfd7dfa1a3';
const GB18030_SIMPLE_TEXT = '这是一段简体中文，用来测试编码识别是否正确。他觉得今天天气很好，于是决定出去走走。';
const BIG5_HEX = 'b36fac4fa440ac71c163c5e9a4a4a4e5a141a5cea8d3b4fab8d5bd73bd58c3d1a74fac4fa75fa5bfbd54a143a54cc4b1b16fa4b5a4d1a4d1aef0abdca66ea141a9f3ac4fa84da977a558a568a8aba8aba143';
const BIG5_TEXT = '這是一段繁體中文，用來測試編碼識別是否正確。他覺得今天天氣很好，於是決定出去走走。';

const SAMPLE_COVER = {
  bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]),
  mimeType: 'image/jpeg',
  width: 600,
  height: 800
};

function baseBook(overrides) {
  return Object.assign({
    title: '测试之书',
    author: '张三',
    identifier: 'urn:uuid:12345678-1234-4234-8234-123456789abc',
    modified: '2024-01-02T03:04:05.678Z',
    language: 'zh-CN',
    chapters: [
      { title: '第一章 初见', kind: 'chapter', paragraphs: ['第一段。', '第二段。'] },
      { title: '第二章 重逢', kind: 'chapter', paragraphs: ['第三段。'] }
    ]
  }, overrides);
}

function manifestMap(opf) {
  const map = new Map();
  const regex = /<item\s+id="([^"]+)"\s+href="([^"]+)"\s+media-type="([^"]+)"([^>]*)\/>/g;
  let match;
  while ((match = regex.exec(opf))) {
    map.set(match[1], { href: match[2], mediaType: match[3], rest: match[4] });
  }
  return map;
}

function spineIds(opf) {
  return [...opf.matchAll(/<itemref\s+idref="([^"]+)"\s*\/>/g)].map((match) => match[1]);
}

/* ------------------------------------------------------------------ *
 * Encoding detection
 * ------------------------------------------------------------------ */

test('decodeText: UTF-8（含中文、无 BOM）', () => {
  const text = '第一章 初见\n你好，世界。';
  const result = Core.decodeText(utf8(text));
  assert.equal(result.encoding, 'utf-8');
  assert.equal(result.text, text);
  assert.equal(result.replacementCount, 0);
  assert.equal(result.auto, true);
});

test('decodeText: UTF-8 BOM 被剥离', () => {
  const source = '\uFEFF第一行。\n第二行。';
  const result = Core.decodeText(Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8(source.slice(1))]));
  assert.equal(result.encoding, 'utf-8');
  assert.equal(result.text, source.slice(1));
  assert.equal(result.text.charCodeAt(0) !== 0xfeff, true);
});

test('decodeText: 自动识别带 BOM 的 UTF-16 LE / BE', () => {
  const text = '第一章 初见\n这是一段 UTF-16 文本。';
  const le = Core.decodeText(utf16le(text, true));
  assert.equal(le.encoding, 'utf-16le');
  assert.equal(le.text, text);
  assert.equal(le.bom, true);

  const be = Core.decodeText(utf16be(text, true));
  assert.equal(be.encoding, 'utf-16be');
  assert.equal(be.text, text);
});

test('decodeText: 自动识别无 BOM 的 UTF-16 LE / BE（纯中文）', () => {
  const text = '没有字节序标记的中文文本，也应该被正确识别。';
  const le = Core.decodeText(utf16le(text, false));
  assert.equal(le.encoding, 'utf-16le');
  assert.equal(le.text, text);

  const be = Core.decodeText(utf16be(text, false));
  assert.equal(be.encoding, 'utf-16be');
  assert.equal(be.text, text);
});

test('decodeText: 自动识别无 BOM 的 UTF-16 ASCII 内容', () => {
  const text = 'Chapter 1\r\nHello, plain world.\r\n';
  const le = Core.decodeText(utf16le(text, false));
  assert.equal(le.encoding, 'utf-16le');
  assert.equal(le.text, 'Chapter 1\nHello, plain world.\n');
});

test('decodeText: 自动识别 GB18030 / GBK', () => {
  const result = Core.decodeText(fromHex(GB18030_SIMPLE_HEX));
  assert.equal(result.encoding, 'gb18030');
  assert.equal(result.text, GB18030_SIMPLE_TEXT);
});

test('decodeText: 自动识别 Big5', () => {
  const result = Core.decodeText(fromHex(BIG5_HEX));
  assert.equal(result.encoding, 'big5');
  assert.equal(result.text, BIG5_TEXT);
});

test('decodeText: 手动指定编码可覆盖自动识别，并报告无法识别的字符', () => {
  const bytes = fromHex(GB18030_SIMPLE_HEX);
  const manual = Core.decodeText(bytes, { encoding: 'utf-8' });
  assert.equal(manual.encoding, 'utf-8');
  assert.equal(manual.auto, false);
  assert.ok(manual.replacementCount > 0);

  const gbkAlias = Core.decodeText(bytes, { encoding: 'gbk' });
  assert.equal(gbkAlias.encoding, 'gb18030');
  assert.equal(gbkAlias.text, GB18030_SIMPLE_TEXT);
});

test('decodeText: 统一换行、移除非法 XML 控制字符', () => {
  const raw = '第一行\r\n第二行\r第三行\u0000\u0001\u0008\u000B\u000C\u001F\u007F结束';
  const result = Core.decodeText(utf8(raw));
  assert.equal(result.text, '第一行\n第二行\n第三行\n结束');
  assert.equal(result.controlCount > 0, true);
});

test('decodeText: 空文件、纯空白、UTF-32 与不支持的编码有明确错误码', () => {
  assert.throws(() => Core.decodeText(new Uint8Array()), (error) => error.code === 'EMPTY_FILE');
  assert.throws(() => Core.decodeText(utf8(' \n\t　')), (error) => error.code === 'EMPTY_FILE');
  assert.throws(() => Core.decodeText(Uint8Array.from([0xff, 0xfe, 0, 0, 0x41, 0, 0, 0])), (error) => error.code === 'UNSUPPORTED_ENCODING');
  assert.throws(() => Core.decodeText(utf8('hello'), { encoding: 'not-a-real-encoding' }), (error) => error.code === 'UNSUPPORTED_ENCODING');
  assert.throws(() => Core.decodeText('not bytes'), (error) => error.code === 'INVALID_INPUT');
});

test('friendlyEncoding: 统一且可读的编码名称', () => {
  assert.equal(Core.friendlyEncoding('utf-8'), 'UTF-8');
  assert.equal(Core.friendlyEncoding('gbk'), 'GB18030 / GBK');
  assert.equal(Core.friendlyEncoding('big5'), 'Big5');
  assert.equal(Core.friendlyEncoding('utf-16be'), 'UTF-16 BE');
});

/* ------------------------------------------------------------------ *
 * Metadata inference
 * ------------------------------------------------------------------ */

test('inferMetadata: 文件名书名号优先，作者支持全角冒号与「著」缀尾', () => {
  const meta = Core.inferMetadata('《长夜微光》.txt', '书名：另一个标题\n作者：林见川 著\n\n第一章 灯下\n正文。');
  assert.deepEqual(meta, { title: '长夜微光', author: '林见川' });
});

test('inferMetadata: 无书名号时使用正文开头的书名、标题或《书名》', () => {
  assert.deepEqual(
    Core.inferMetadata('novel.txt', '书名：《风起时》\n作 者：刘慈欣 著\n第一章 开始\n正文'),
    { title: '风起时', author: '刘慈欣' }
  );
  assert.deepEqual(
    Core.inferMetadata('novel.txt', '《风起时》\n作者：李四（译）\n第一章 开始\n正文'),
    { title: '风起时', author: '李四' }
  );
  assert.equal(Core.inferMetadata('novel.txt', '标题：独立书名\n正文').title, '独立书名');
});

test('inferMetadata: 兼容同行「书名 + 作者」，且不误删以「译」结尾的姓名', () => {
  assert.deepEqual(
    Core.inferMetadata('x.txt', '书名：海上花 作者：张译\n第一章 开始\n正文'),
    { title: '海上花', author: '张译' }
  );
  assert.equal(Core.inferMetadata('x.txt', '作者：张译\n正文').author, '张译');
});

test('inferMetadata: 回退到文件名，去掉扩展名并把下划线变为空格', () => {
  assert.deepEqual(Core.inferMetadata('我的_第一本书.TXT', '普通的正文，没有元数据。'), { title: '我的 第一本书', author: '' });
  assert.equal(Core.inferMetadata('....txt', '').title, '未命名书稿');
});

test('inferMetadata: 不把正文深处的「作者：」当作作者', () => {
  const body = '第一章 开始\n' + '正文。\n'.repeat(60) + '作者：不该被提取\n';
  assert.equal(Core.inferMetadata('x.txt', body).author, '');
});

/* ------------------------------------------------------------------ *
 * Chapter parsing
 * ------------------------------------------------------------------ */

test('parseChapters: 标准章节解析，保留段落与空白规范化', () => {
  const parsed = Core.parseChapters('第一章 初见\r\n甲段。\r\n\r\n  乙段。  \r\n第二章 重逢\n丙段。');
  assert.equal(parsed.mode, 'chapters');
  assert.equal(parsed.detectedHeadings, true);
  assert.equal(parsed.chapters.length, 2);
  assert.deepEqual(parsed.chapters[0], { title: '第一章 初见', kind: 'chapter', paragraphs: ['甲段。', '乙段。'] });
  assert.deepEqual(parsed.chapters[1].paragraphs, ['丙段。']);
});

test('parseChapters: 中文数字、阿拉伯数字、全角数字与多种章回体', () => {
  const text = [
    '第一章 初见', '内容一。',
    '第十章 再会', '内容十。',
    '第一百二十三章 终局', '内容百。',
    '第３章 全角', '内容三。',
    '第 4 回 回合', '内容四。',
    '第三节 小标题', '内容节。'
  ].join('\n');
  const parsed = Core.parseChapters(text);
  assert.deepEqual(parsed.chapters.map((c) => c.title), ['第一章 初见', '第十章 再会', '第一百二十三章 终局', '第３章 全角', '第 4 回 回合', '第三节 小标题']);
});

test('parseChapters: 识别卷、部、集篇、特殊篇章与英文章节', () => {
  const text = [
    '楔子', '很久以前。',
    '序章 起点', '序章内容。',
    '第一卷 风起', '第一卷内容。',
    '第一章 初见', '正文。',
    '第二部 雨落', '第二部内容。',
    '卷二 归途', '卷二内容。',
    '番外一 归来', '番外内容。',
    '附录 年表', '附录内容。',
    'Chapter 12 The End', 'English content.',
    '后记', '写完了。'
  ].join('\n');
  const parsed = Core.parseChapters(text);
  assert.equal(parsed.chapters.length, 10);
  assert.deepEqual(parsed.chapters.map((c) => c.kind), ['chapter', 'chapter', 'volume', 'chapter', 'volume', 'volume', 'chapter', 'chapter', 'chapter', 'chapter']);
});

test('parseChapters: 无分隔符的正文残行不会被误判为标题', () => {
  for (const line of ['第一章的内容非常精彩', '第一卷讲述了往事', '第二卷中的人物', '第一章说明了原因']) {
    const parsed = Core.parseChapters(`${line}\n后续正文。`);
    assert.equal(parsed.mode, 'single', `should stay prose: ${line}`);
  }
  // 真正的无空格标题仍然识别。
  assert.equal(Core.parseChapters('第一章初见\n正文。').chapters[0].title, '第一章初见');
  assert.equal(Core.parseChapters('卷一风起\n正文。').chapters[0].kind, 'volume');
});

test('parseChapters: 以句号、逗号、分号结尾的正文残行不当作标题', () => {
  for (const line of ['第一章的内容很精彩。', '第二回的标题，', '第3章结束；']) {
    assert.equal(Core.parseChapters(`${line}\n正文。`).mode, 'single');
  }
});

test('parseChapters: 保留文前序言，过滤书名/作者等元数据行', () => {
  const withIntro = Core.parseChapters('书名：风起\n作者：张三 著\n\n简介：\n这是一段简介。\n\n第一章 开始\n正文。');
  assert.equal(withIntro.chapters[0].title, '序言');
  assert.equal(withIntro.chapters[0].kind, 'preface');
  assert.deepEqual(withIntro.chapters[0].paragraphs, ['简介：', '这是一段简介。']);
  assert.equal(withIntro.chapters.length, 2);

  const metadataOnly = Core.parseChapters('书名：风起\n作者：张三 著\n\n第一章 开始\n正文。');
  assert.equal(metadataOnly.chapters.length, 1);
  assert.equal(metadataOnly.chapters[0].title, '第一章 开始');
});

test('parseChapters: 清理文前目录中重复的空条目', () => {
  const text = '目录\n第一章 初见\n第二章 重逢\n\n第一章 初见\n正文甲。\n\n第二章 重逢\n正文乙。';
  const parsed = Core.parseChapters(text);
  assert.equal(parsed.droppedTocEntries, 2);
  assert.deepEqual(parsed.chapters.map((c) => c.title), ['第一章 初见', '第二章 重逢']);
  assert.deepEqual(parsed.chapters[0].paragraphs, ['正文甲。']);
});

test('parseChapters: 有实际内容的同名章节不会被误删', () => {
  const parsed = Core.parseChapters('第一章 开始\n第一份内容。\n第二章 开始\n第二份内容。');
  assert.equal(parsed.chapters.length, 2);
  assert.equal(parsed.droppedTocEntries, 0);
});

test('parseChapters: 短的无章节文本输出为单篇正文', () => {
  const parsed = Core.parseChapters('第一段没有章节标记。\n\n第二段也没有。\n第三段。');
  assert.equal(parsed.mode, 'single');
  assert.equal(parsed.detectedHeadings, false);
  assert.equal(parsed.chapters.length, 1);
  assert.equal(parsed.chapters[0].title, '正文');
  assert.deepEqual(parsed.chapters[0].paragraphs, ['第一段没有章节标记。', '第二段也没有。', '第三段。']);
});

test('parseChapters: 长文无章节标记时自动均衡分节且不丢字', () => {
  const paragraphs = Array.from({ length: 60 }, (_, i) => `第${i + 1}段。` + '夜色落在旧书店的窗台上，纸页轻轻翻动。'.repeat(4));
  const source = paragraphs.join('\n\n');
  const parsed = Core.parseChapters(source, { splitThreshold: 1000 });
  assert.equal(parsed.mode, 'split');
  assert.ok(parsed.chapters.length > 2);
  assert.deepEqual(parsed.chapters.map((c) => c.title), parsed.chapters.map((_, i) => `正文 · ${i + 1}`));
  const rejoined = parsed.chapters.flatMap((c) => c.paragraphs);
  assert.deepEqual(rejoined, paragraphs);
  for (const chapter of parsed.chapters) {
    const length = chapter.paragraphs.join('').length;
    assert.ok(length <= 1000 + 1, 'each part should stay near threshold');
  }
});

test('parseChapters: 单个超长段落在句末标点处切分，内容零丢失', () => {
  const sentence = '风从走廊尽头吹来，带来旧纸和雨水的味道。';
  const source = sentence.repeat(120);
  const parsed = Core.parseChapters(source, { splitThreshold: 600 });
  assert.equal(parsed.mode, 'split');
  assert.ok(parsed.chapters.length > 1);
  assert.equal(parsed.chapters.flatMap((c) => c.paragraphs).join(''), source);
  for (const chapter of parsed.chapters) {
    for (const paragraph of chapter.paragraphs) assert.ok(paragraph.endsWith('。'));
  }
});

test('parseChapters: 空文本抛出 EMPTY_FILE', () => {
  assert.throws(() => Core.parseChapters(''), (error) => error.code === 'EMPTY_FILE');
  assert.throws(() => Core.parseChapters(' \r\n\t'), (error) => error.code === 'EMPTY_FILE');
});

test('countCharacters: 不计空白，代理对按一个字计', () => {
  assert.equal(Core.countCharacters('你好，世界！\n A B'), 8);
  assert.equal(Core.countCharacters('读书 📖 写作'), 5);
  assert.equal(Core.countCharacters(''), 0);
});

/* ------------------------------------------------------------------ *
 * EPUB generation
 * ------------------------------------------------------------------ */

test('buildEpub: 产出可重新读取的 ZIP，mimetype 是首个且不压缩的条目', async () => {
  const bytes = await Core.buildEpub(baseBook());
  assert.ok(bytes instanceof Uint8Array);
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  // 本地文件头：签名(4) version(2) flags(2) method(2)...
  const method = bytes[8] | (bytes[9] << 8);
  const nameLength = bytes[26] | (bytes[27] << 8);
  const extraLength = bytes[28] | (bytes[29] << 8);
  assert.equal(method, 0, 'mimetype must be STORED');
  assert.equal(extraLength, 0, 'mimetype must not carry an extra field');
  assert.equal(Buffer.from(bytes.slice(30, 30 + nameLength)).toString('ascii'), 'mimetype');
  assert.equal(Buffer.from(bytes.slice(30 + nameLength, 30 + nameLength + 20)).toString('ascii'), 'application/epub+zip');

  const zip = await JSZip.loadAsync(bytes);
  assert.equal(await zip.file('mimetype').async('string'), 'application/epub+zip');
  for (const path of [
    'META-INF/container.xml', 'OEBPS/content.opf', 'OEBPS/nav.xhtml', 'OEBPS/toc.ncx', 'OEBPS/style.css',
    'OEBPS/text/chapter-001.xhtml', 'OEBPS/text/chapter-002.xhtml'
  ]) {
    assert.ok(zip.file(path), `missing ${path}`);
  }
});

test('buildEpub: EPUB 3 包文件、清单、阅读顺序与所有相对链接一致（有封面）', async () => {
  const bytes = await Core.buildEpub(baseBook({ cover: SAMPLE_COVER }));
  const zip = await JSZip.loadAsync(bytes);
  const opf = await zip.file('OEBPS/content.opf').async('string');
  const nav = await zip.file('OEBPS/nav.xhtml').async('string');
  const ncx = await zip.file('OEBPS/toc.ncx').async('string');

  assert.match(opf, /<package[^>]+version="3\.0"[^>]+unique-identifier="pub-id"/);
  assert.match(opf, /<dc:identifier id="pub-id">urn:uuid:12345678-1234-4234-8234-123456789abc<\/dc:identifier>/);
  assert.match(opf, /<dc:title>测试之书<\/dc:title>/);
  assert.match(opf, /<dc:creator>张三<\/dc:creator>/);
  assert.match(opf, /<dc:language>zh-CN<\/dc:language>/);
  assert.match(opf, /<meta property="dcterms:modified">2024-01-02T03:04:05Z<\/meta>/);
  assert.match(opf, /<meta name="cover" content="cover-image"\/>/);

  const manifest = manifestMap(opf);
  assert.deepEqual([...manifest.keys()], ['nav', 'ncx', 'css', 'cover-image', 'cover-page', 'chapter-001', 'chapter-002']);
  assert.match(manifest.get('nav').rest, /properties="nav"/);
  assert.match(manifest.get('cover-image').rest, /properties="cover-image"/);
  assert.match(manifest.get('cover-page').rest, /properties="svg"/);
  assert.equal(manifest.get('cover-image').href, 'images/cover.jpg');
  assert.equal(manifest.get('css').mediaType, 'text/css');

  for (const item of manifest.values()) {
    assert.ok(zip.file(`OEBPS/${item.href}`), `manifest target missing: ${item.href}`);
  }
  assert.equal(new Set(manifest.keys()).size, manifest.size);

  const spine = spineIds(opf);
  assert.deepEqual(spine, ['cover-page', 'chapter-001', 'chapter-002']);
  assert.match(opf, /<spine toc="ncx">/);
  for (const idref of spine) assert.ok(manifest.has(idref), `spine idref missing: ${idref}`);
  assert.equal(/\bguide\b/.test(opf), false, 'EPUB 3 output must not carry a stale EPUB 2 guide');

  const navHrefs = [...nav.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  for (const href of navHrefs) assert.ok(zip.file(`OEBPS/${href}`), `nav link missing: ${href}`);
  assert.match(nav, /<nav epub:type="toc" id="toc">/);
  assert.match(nav, /<nav epub:type="landmarks"/);
  assert.match(nav, /<a epub:type="cover" href="text\/cover\.xhtml">封面<\/a>/);
  assert.match(nav, /<a epub:type="bodymatter" href="text\/chapter-001\.xhtml">正文<\/a>/);

  const ncxOrders = [...ncx.matchAll(/<navPoint\b[^>]*playOrder="(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(ncxOrders, [1, 2, 3]);
  const ncxSources = [...ncx.matchAll(/<content src="([^"]+)"\/>/g)].map((m) => m[1]);
  for (const src of ncxSources) assert.ok(zip.file(`OEBPS/${src}`), `NCX target missing: ${src}`);
  assert.match(ncx, /<meta name="dtb:uid" content="urn:uuid:12345678-1234-4234-8234-123456789abc"\/>/);

  const coverPage = await zip.file('OEBPS/text/cover.xhtml').async('string');
  assert.match(coverPage, /epub:type="cover"/);
  assert.match(coverPage, /<image width="600" height="800" xlink:href="\.\.\/images\/cover\.jpg"\/>/);
  const coverImage = await zip.file('OEBPS/images/cover.jpg').async('uint8array');
  assert.deepEqual([...coverImage], [...SAMPLE_COVER.bytes]);
});

test('buildEpub: 无封面时不留失效引用，首个 playOrder 从 1 开始', async () => {
  const bytes = await Core.buildEpub(baseBook());
  const zip = await JSZip.loadAsync(bytes);
  const opf = await zip.file('OEBPS/content.opf').async('string');
  const nav = await zip.file('OEBPS/nav.xhtml').async('string');
  const ncx = await zip.file('OEBPS/toc.ncx').async('string');

  assert.deepEqual(spineIds(opf), ['chapter-001', 'chapter-002']);
  assert.equal(/cover/i.test(opf), false);
  assert.equal(zip.file('OEBPS/text/cover.xhtml'), null);
  assert.equal(nav.includes('cover.xhtml'), false);
  assert.equal(nav.includes('epub:type="cover"'), false);
  assert.match(nav, /<a epub:type="bodymatter" href="text\/chapter-001\.xhtml">正文<\/a>/);
  assert.equal(ncx.includes('cover.xhtml'), false);
  const orders = [...ncx.matchAll(/playOrder="(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(orders, [1, 2]);
});

test('buildEpub: 序言存在时 landmarks 的正文指向第一则真正章节', async () => {
  const chapters = [
    { title: '序言', kind: 'preface', paragraphs: ['这是序言。'] },
    { title: '第一章 开始', kind: 'chapter', paragraphs: ['正文开始。'] }
  ];
  const bytes = await Core.buildEpub(baseBook({ chapters }));
  const zip = await JSZip.loadAsync(bytes);
  const nav = await zip.file('OEBPS/nav.xhtml').async('string');
  assert.match(nav, /<a epub:type="bodymatter" href="text\/chapter-002\.xhtml">正文<\/a>/);
  assert.equal(nav.includes('chapter-001.xhtml">正文'), false);
});

test('buildEpub: 书名、作者、章节标题、段落与导航全部做 XML 转义', async () => {
  const evil = '<script>alert("x")</script> & \'quoted\'';
  const input = baseBook({
    title: `书名 ${evil}`,
    author: `作者 & <b>${evil}</b>`,
    cover: SAMPLE_COVER,
    chapters: [
      { title: `第一章 ${evil}`, kind: 'chapter', paragraphs: [`段落 ${evil}`, 'A & B < C > D "双引" \'单引\''] }
    ]
  });
  const bytes = await Core.buildEpub(input);
  const zip = await JSZip.loadAsync(bytes);
  const opf = await zip.file('OEBPS/content.opf').async('string');
  const nav = await zip.file('OEBPS/nav.xhtml').async('string');
  const ncx = await zip.file('OEBPS/toc.ncx').async('string');
  const chapter = await zip.file('OEBPS/text/chapter-001.xhtml').async('string');
  const cover = await zip.file('OEBPS/text/cover.xhtml').async('string');

  for (const [name, doc] of Object.entries({ opf, nav, ncx, chapter, cover })) {
    assert.equal(doc.includes('<script>'), false, `${name} must not contain raw script tags`);
    assert.equal(doc.includes('<b>'), false, `${name} must not contain raw markup from metadata`);
  }
  assert.ok(opf.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &apos;quoted&apos;'));
  assert.ok(chapter.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'));
  assert.ok(chapter.includes('A &amp; B &lt; C &gt; D &quot;双引&quot; &apos;单引&apos;'));
  assert.ok(nav.includes('&lt;script&gt;'));
  assert.ok(ncx.includes('&lt;script&gt;'));
  assert.ok(cover.includes('&lt;script&gt;alert(&quot;x&quot;)'));
});

test('buildEpub: 元数据与正文中的非法 XML 控制字符被清除', async () => {
  const dirty = '干\u0000净\u0001的\u0008文\u000B字\u000C就\u001F这\u007F样\u009F';
  const bytes = await Core.buildEpub(baseBook({
    title: `书${dirty}名`,
    author: `作${dirty}者`,
    chapters: [{ title: `章${dirty}节`, paragraphs: [`段${dirty}落`] }]
  }));
  const zip = await JSZip.loadAsync(bytes);
  for (const path of ['OEBPS/content.opf', 'OEBPS/nav.xhtml', 'OEBPS/toc.ncx', 'OEBPS/text/chapter-001.xhtml']) {
    const doc = await zip.file(path).async('string');
    assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/.test(doc), false, `control char leaked into ${path}`);
  }
  const chapter = await zip.file('OEBPS/text/chapter-001.xhtml').async('string');
  const opf = await zip.file('OEBPS/content.opf').async('string');
  assert.ok(opf.includes('<dc:title>书干净的文字就这样名</dc:title>'));
  assert.ok(chapter.includes('<h1 class="chapter-title">章干净的文字就这样节</h1>'));
  assert.ok(chapter.includes('<p>段干净的文字就这样落</p>'));
});

test('buildEpub: PNG 封面使用正确扩展名、媒体类型与 SVG 声明', async () => {
  const png = { bytes: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), mimeType: 'image/png', width: 1200, height: 1600 };
  const zip = await JSZip.loadAsync(await Core.buildEpub(baseBook({ cover: png })));
  const opf = await zip.file('OEBPS/content.opf').async('string');
  assert.ok(zip.file('OEBPS/images/cover.png'));
  assert.match(opf, /href="images\/cover\.png" media-type="image\/png" properties="cover-image"/);
  const coverPage = await zip.file('OEBPS/text/cover.xhtml').async('string');
  assert.ok(coverPage.includes('xlink:href="../images/cover.png"'));
});

test('buildEpub: 缺省元数据、缺省标识符与空章节仍产生结构完整的 EPUB', async () => {
  const bytes = await Core.buildEpub({ chapters: [{ title: '', paragraphs: [] }] });
  const zip = await JSZip.loadAsync(bytes);
  const opf = await zip.file('OEBPS/content.opf').async('string');
  assert.match(opf, /<dc:title>未命名书稿<\/dc:title>/);
  assert.match(opf, /<dc:creator>佚名<\/dc:creator>/);
  assert.match(opf, /<dc:identifier id="pub-id">urn:uuid:[0-9a-f-]{36}<\/dc:identifier>/);
  assert.match(opf, /<dc:language>zh-CN<\/dc:language>/);
  const chapter = await zip.file('OEBPS/text/chapter-001.xhtml').async('string');
  assert.match(chapter, /<h1 class="chapter-title">第 1 章<\/h1>/);
  assert.equal(chapter.includes('<p></p>'), false);
});

test('buildEpub: 输入非法时返回明确错误码', async () => {
  await assert.rejects(() => Core.buildEpub({ chapters: [] }), (error) => error.code === 'NO_CONTENT');
  await assert.rejects(() => Core.buildEpub(null), (error) => error.code === 'INVALID_INPUT');
  await assert.rejects(
    () => Core.buildEpub(baseBook({ cover: { bytes: new Uint8Array([1]), mimeType: 'image/webp' } })),
    (error) => error.code === 'INVALID_COVER'
  );
});

test('生成的样式表优先声明在线字体并保留离线回退字体', async () => {
  const zip = await JSZip.loadAsync(await Core.buildEpub(baseBook()));
  const css = await zip.file('OEBPS/style.css').async('string');
  assert.match(css, /font-family: "Noto Sans SC", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", sans-serif;/);
  assert.match(css, /"Orbitron", "Noto Sans SC"/);
  assert.equal(/@import|https?:\/\//.test(css), false, 'EPUB stylesheet must stay offline and self-contained');
});

/* ------------------------------------------------------------------ *
 * Filenames
 * ------------------------------------------------------------------ */

test('sanitizeFilename: 清理非法字符、首尾点号并保留中文', () => {
  assert.equal(Core.sanitizeFilename('长夜微光'), '长夜微光.epub');
  assert.equal(Core.sanitizeFilename('  a/b:c*?"<>|d  '), 'a_b_c______d.epub');
  assert.equal(Core.sanitizeFilename('...书名...'), '书名.epub');
  assert.equal(Core.sanitizeFilename('   '), '未命名书稿.epub');
  assert.equal(Core.sanitizeFilename('CON'), '_CON.epub');
  assert.equal(Core.sanitizeFilename('第一章\n标题\t结束'), '第一章 标题 结束.epub');
});

test('sanitizeFilename: 超长书名按码点截断而不破坏代理对', () => {
  const long = '书'.repeat(100);
  const name = Core.sanitizeFilename(long);
  assert.equal(name, `${'书'.repeat(80)}.epub`);
  assert.equal(Array.from(name).length, 85);
});
