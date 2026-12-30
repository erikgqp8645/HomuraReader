import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { parseDocxContainer } from '../src/services/docxParser.ts';
import { parseDocxFile } from '../src/services/parsers.ts';

const { window } = new JSDOM();
globalThis.DOMParser = window.DOMParser;

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';

function relationshipsXml(body) {
  return `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
}

async function makeDocx(overrides = {}) {
  const zip = new JSZip();
  zip.file('word/document.xml', overrides.document || `<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:a="${A}" xmlns:wp="${WP}">
      <w:body>
        <w:p><w:r><w:t>前言：&lt;script&gt;alert("x")&lt;/script&gt;</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章</w:t></w:r></w:p>
        <w:p>
          <w:r><w:rPr><w:b/></w:rPr><w:t>加粗</w:t></w:r>
          <w:r><w:t xml:space="preserve"> 正文</w:t></w:r>
          <w:hyperlink r:id="rIdLink"><w:r><w:t>链接</w:t></w:r></w:hyperlink>
        </w:p>
        <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>第一项</w:t></w:r></w:p>
        <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>第二项</w:t></w:r></w:p>
        <w:tbl><w:tr><w:tc><w:p><w:r><w:t>单元格</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
        <w:p><w:r><w:drawing><wp:inline>
          <wp:docPr descr="示意图"/>
          <a:graphic><a:graphicData><a:blip r:embed="rIdImage"/></a:graphicData></a:graphic>
        </wp:inline></w:drawing></w:r></w:p>
        <w:p><w:r><w:drawing><wp:inline><wp:docPr descr="外链图"/>
          <a:blip r:embed="rIdExternal"/>
        </wp:inline></w:drawing></w:r></w:p>
      </w:body>
    </w:document>`);
  zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8"?>
    <w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Heading1">
      <w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr>
    </w:style></w:styles>`);
  zip.file('word/numbering.xml', `<?xml version="1.0" encoding="UTF-8"?>
    <w:numbering xmlns:w="${W}">
      <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
      <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
    </w:numbering>`);
  zip.file('word/_rels/document.xml.rels', relationshipsXml(`
    <Relationship Id="rIdImage" Target="media/pixel.png"/>
    <Relationship Id="rIdExternal" Target="https://evil.example/tracker.png" TargetMode="External"/>
    <Relationship Id="rIdLink" Target="https://example.com/read" TargetMode="External"/>`));
  zip.file('word/media/pixel.png', Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  ));
  zip.file('docProps/core.xml', `<?xml version="1.0" encoding="UTF-8"?>
    <cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
      xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>测试文稿</dc:title><dc:creator>测试作者</dc:creator>
    </cp:coreProperties>`);
  return new File([await zip.generateAsync({ type: 'uint8array' })], 'report.docx', {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  });
}

test('DOCX 提取标题、段落、列表、表格、链接与内嵌图片，并阻止外链图片', async () => {
  const file = await makeDocx();
  const book = await parseDocxFile(file);
  assert.ok(book);
  assert.equal(book.format, 'docx');
  assert.equal(book.type, 'novel');
  assert.equal(book.title, '测试文稿');
  assert.equal(book.author, '测试作者');
  assert.deepEqual(book.chapters.map(chapter => chapter.title), ['开始', '第一章']);

  const preface = book.chapters[0].htmlContent;
  assert.match(preface, /&lt;script&gt;alert\("x"\)&lt;\/script&gt;/);
  assert.doesNotMatch(preface, /<script/i);

  const body = book.chapters[1].htmlContent;
  assert.match(body, /<strong>加粗<\/strong>/);
  assert.match(body, /<ol><li>第一项<\/li><li>第二项<\/li><\/ol>/);
  assert.match(body, /<table><tbody><tr><td><p>单元格<\/p><\/td><\/tr><\/tbody><\/table>/);
  assert.match(body, /<a href="https:\/\/example\.com\/read">链接<\/a>/);
  assert.match(body, /<img src="data:image\/png;base64,[A-Za-z0-9+/=]+" alt="示意图">/);
  assert.doesNotMatch(body, /evil\.example|外链图/);
});

test('DOCX 缺少正文或不是有效 ZIP 时明确拒绝', async () => {
  const empty = new File([await new JSZip().generateAsync({ type: 'uint8array' })], 'empty.docx');
  await assert.rejects(parseDocxContainer(empty, '空稿'), /缺少正文/);
  const broken = new File(['not a zip'], 'broken.docx');
  await assert.rejects(parseDocxContainer(broken, '损坏稿'), /不是有效的 DOCX/);
});
