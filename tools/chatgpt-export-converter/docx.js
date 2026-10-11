/* Word (.docx) writer, hand-built OOXML in a zip (zip.js). No library, no network, no remote code.
 * fromConversation(conv, exportedAt) returns a Uint8Array that Word, Google Docs and LibreOffice open.
 * It reads the Markdown the parsers already produce: headings, paragraphs, bold/italic/code/links,
 * bullet and numbered lists (as indented paragraphs with the marker typed in), tables, quotes, code blocks. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./zip.js'));
  else root.DGDocx = factory(root.DGZip);
})(typeof self !== 'undefined' ? self : this, function (Zip) {
  'use strict';

  function x(s) {
    // XML 1.0 forbids most control characters; drop them rather than corrupt the file.
    return String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function Doc() { this.links = []; this.body = []; }
  Doc.prototype.link = function (url) {
    this.links.push(url);
    return 'rIdL' + this.links.length;
  };

  // A run of text. props: {b,i,code,link}
  function run(doc, text, p) {
    var rpr = '';
    if (p.link) rpr += '<w:rStyle w:val="Hyperlink"/>';
    if (p.code) rpr += '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>';
    if (p.b) rpr += '<w:b/>';
    if (p.i) rpr += '<w:i/>';
    if (p.s) rpr += '<w:strike/>';
    if (p.code) rpr += '<w:shd w:val="clear" w:color="auto" w:fill="EEEEEE"/>';
    var parts = String(text).split('\n');
    var inner = parts.map(function (line, k) {
      return (k ? '<w:br/>' : '') + '<w:t xml:space="preserve">' + x(line) + '</w:t>';
    }).join('');
    var r = '<w:r>' + (rpr ? '<w:rPr>' + rpr + '</w:rPr>' : '') + inner + '</w:r>';
    if (p.link) r = '<w:hyperlink r:id="' + doc.link(p.link) + '" w:history="1">' + r + '</w:hyperlink>';
    return r;
  }

  // Inline Markdown to runs. Handles `code`, **bold**, *italic*, ~~strike~~, [text](url), ![alt](url).
  function inline(doc, text, base) {
    base = base || {};
    var out = '';
    var re = /(`+)([\s\S]+?)\1|!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|~~([\s\S]+?)~~|(?:^|(?<=[^*\w]))\*(?!\s)([^*]+?)(?<!\s)\*(?![*\w])/g;
    var pos = 0, m;
    function merge(a, b) { var o = {}; for (var k in a) o[k] = a[k]; for (var j in b) o[j] = b[j]; return o; }
    while ((m = re.exec(text))) {
      if (m.index > pos) out += run(doc, text.slice(pos, m.index), base);
      if (m[1]) out += run(doc, m[2].replace(/^ (.*) $/, '$1'), merge(base, { code: true }));
      else if (m[4] !== undefined) out += run(doc, '[Image: ' + (m[3] || 'image') + '] ' + m[4], base);
      else if (m[6] !== undefined) out += inlineLink(doc, m[5], m[6], base, merge);
      else if (m[7] !== undefined) out += inline(doc, m[7], merge(base, { b: true }));
      else if (m[8] !== undefined) out += inline(doc, m[8], merge(base, { b: true }));
      else if (m[9] !== undefined) out += inline(doc, m[9], merge(base, { s: true }));
      else out += inline(doc, m[10], merge(base, { i: true }));
      pos = m.index + m[0].length;
    }
    if (pos < text.length) out += run(doc, text.slice(pos), base);
    return out;
  }
  function inlineLink(doc, label, url, base, merge) {
    if (!/^(https?:|mailto:)/i.test(url)) return run(doc, label + ' (' + url + ')', base);
    return run(doc, label, merge(base, { link: url }));
  }

  function para(doc, text, o) {
    o = o || {};
    var ppr = '';
    if (o.style) ppr += '<w:pStyle w:val="' + o.style + '"/>';
    if (o.keepNext) ppr += '<w:keepNext/>';
    if (o.ind) ppr += '<w:ind w:left="' + o.ind + '"' + (o.hang ? ' w:hanging="' + o.hang + '"' : '') + '/>';
    return '<w:p>' + (ppr ? '<w:pPr>' + ppr + '</w:pPr>' : '') + inline(doc, text, o.base) + '</w:p>';
  }

  function codeBlock(doc, text) {
    return text.split('\n').map(function (line, k, a) {
      var ppr = '<w:pStyle w:val="Code"/>';
      return '<w:p><w:pPr>' + ppr + '</w:pPr>' + run(doc, line, { code: true }) + '</w:p>';
    }).join('');
  }

  function splitRow(line) {
    var cells = [], cur = '';
    line = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    for (var i = 0; i < line.length; i++) {
      if (line[i] === '\\' && line[i + 1] === '|') { cur += '|'; i++; }
      else if (line[i] === '|') { cells.push(cur.trim()); cur = ''; }
      else cur += line[i];
    }
    cells.push(cur.trim());
    return cells;
  }

  function table(doc, rows) {
    var cols = Math.max.apply(null, rows.map(function (r) { return r.length; }));
    var grid = '';
    for (var c = 0; c < cols; c++) grid += '<w:gridCol w:w="' + Math.floor(9000 / cols) + '"/>';
    var b = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(function (n) {
      return '<w:' + n + ' w:val="single" w:sz="4" w:space="0" w:color="999999"/>';
    }).join('');
    var xml = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' + b + '</w:tblBorders></w:tblPr><w:tblGrid>' + grid + '</w:tblGrid>';
    rows.forEach(function (r, ri) {
      xml += '<w:tr>';
      for (var c = 0; c < cols; c++) {
        xml += '<w:tc><w:tcPr><w:tcW w:w="' + Math.floor(9000 / cols) + '" w:type="dxa"/>' + (ri === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="F0F0F0"/>' : '') + '</w:tcPr>' +
          para(doc, r[c] || '', { base: ri === 0 ? { b: true } : {} }) + '</w:tc>';
      }
      xml += '</w:tr>';
    });
    return xml + '</w:tbl>' + '<w:p/>';
  }

  var SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  var LIST = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;

  function markdown(doc, md) {
    var lines = String(md).replace(/\r\n/g, '\n').split('\n');
    var xml = '';
    var i = 0;
    var buf = [];
    function flush() {
      if (buf.length) { xml += para(doc, buf.join('\n')); buf = []; }
    }
    while (i < lines.length) {
      var line = lines[i];
      var fence = line.match(/^(\s*)(`{3,}|~{3,})\s*([^\s`]*)/);
      if (fence) {
        flush();
        var close = new RegExp('^\\s*' + fence[2][0] + '{' + fence[2].length + ',}\\s*$');
        var code = [];
        i++;
        while (i < lines.length && !close.test(lines[i])) { code.push(lines[i].slice(Math.min(fence[1].length, (lines[i].match(/^\s*/) || [''])[0].length))); i++; }
        i++;
        xml += codeBlock(doc, code.join('\n'));
        continue;
      }
      if (!line.trim()) { flush(); i++; continue; }
      var h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
      if (h) { flush(); xml += para(doc, h[2], { style: 'Heading' + h[1].length, keepNext: true }); i++; continue; }
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
        flush();
        xml += '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="999999"/></w:pBdr></w:pPr></w:p>';
        i++; continue;
      }
      if (line.indexOf('|') >= 0 && i + 1 < lines.length && SEP.test(lines[i + 1]) && lines[i + 1].indexOf('-') >= 0) {
        flush();
        var rows = [splitRow(line)];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') >= 0) { rows.push(splitRow(lines[i])); i++; }
        xml += table(doc, rows);
        continue;
      }
      if (/^\s*>/.test(line)) {
        flush();
        var q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        xml += para(doc, q.join('\n'), { style: 'Quote' });
        continue;
      }
      var li = line.match(LIST);
      if (li) {
        flush();
        var depth = Math.floor(li[1].replace(/\t/g, '    ').length / 2);
        var marker = /\d/.test(li[2]) ? li[2] : '\u2022';
        xml += para(doc, marker + '\t' + li[3], { ind: 360 + depth * 360, hang: 360 });
        i++; continue;
      }
      buf.push(line.replace(/ {2,}$/, ''));
      i++;
    }
    flush();
    return xml;
  }

  var NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

  function styles() {
    function heading(n, size) {
      return '<w:style w:type="paragraph" w:styleId="Heading' + n + '"><w:name w:val="heading ' + n + '"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
        '<w:pPr><w:keepNext/><w:spacing w:before="' + (n === 1 ? 360 : 240) + '" w:after="120"/><w:outlineLvl w:val="' + (n - 1) + '"/></w:pPr><w:rPr><w:b/><w:sz w:val="' + size + '"/></w:rPr></w:style>';
    }
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ' + NS + '>' +
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>' +
      heading(1, 32) + heading(2, 28) + heading(3, 26) + heading(4, 24) + heading(5, 22) + heading(6, 22) +
      '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="BBBBBB"/></w:pBdr><w:ind w:left="360"/></w:pPr><w:rPr><w:i/><w:color w:val="555555"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F3F3F3"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/></w:rPr></w:style>' +
      '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>' +
      '</w:styles>';
  }

  function roleLabel(role) { return role === 'user' ? 'User' : 'Assistant'; }

  function fromConversation(conv, exportedAt, when) {
    var doc = new Doc();
    var iso = exportedAt || new Date().toISOString();
    var xml = para(doc, conv.title, { style: 'Title' });
    xml += para(doc, 'Source: ' + conv.siteLabel + (conv.url ? ' - ' + conv.url : '') + ' - exported ' + iso.slice(0, 10), { base: { i: true } });
    conv.messages.forEach(function (m) {
      xml += para(doc, roleLabel(m.role), { style: 'Heading2', keepNext: true });
      xml += markdown(doc, m.content);
    });
    var document = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ' + NS + '><w:body>' + xml +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>';
    var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      doc.links.map(function (u, k) {
        return '<Relationship Id="rIdL' + (k + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="' + x(u) + '" TargetMode="External"/>';
      }).join('') + '</Relationships>';
    var core = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      '<dc:title>' + x(conv.title) + '</dc:title><dc:creator>Tidyleaf AI Chat Exporter</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">' + x(iso.slice(0, 19) + 'Z') + '</dcterms:created></cp:coreProperties>';
    return Zip.create([
      { name: '[Content_Types].xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>' },
      { name: '_rels/.rels', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>' },
      { name: 'word/document.xml', text: document },
      { name: 'word/styles.xml', text: styles() },
      { name: 'word/_rels/document.xml.rels', text: rels },
      { name: 'docProps/core.xml', text: core }
    ], when);
  }

  return { fromConversation: fromConversation, markdown: markdown };
});
