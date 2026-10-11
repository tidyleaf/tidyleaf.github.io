/* Converter engine: streams a ChatGPT or Claude data export (conversations.json, a sharded
 * conversations-000.json, or the whole export .zip) and builds Markdown, HTML and DOCX in memory.
 * No network, no storage. Runs in a Web Worker (worker.js) and in Node (tests).
 *
 * Export formats (verified against community write-ups, not an official schema; both vendors can change them):
 *  - ChatGPT: conversations.json is an array; each item has title, create_time (epoch seconds), current_node and
 *    mapping {id: {id, message, parent, children}}; message.author.role, message.content {content_type, parts},
 *    message.metadata (is_visually_hidden_from_conversation, attachments). Newer exports shard it into
 *    conversations-000.json, conversations-001.json ... Sources:
 *    https://community.openai.com/t/decoding-exported-data-by-parsing-conversations-json-and-or-chat-html/403144
 *    https://ai-chat-importer.com/guides/chatgpt-export-format-explained
 *    https://levelup.gitconnected.com/your-chatgpt-history-is-a-tree-not-a-transcript-2026-5660ceb301d4
 *  - Claude: conversations.json is an array; each item has uuid, name, created_at, updated_at and chat_messages
 *    [{uuid, sender: "human"|"assistant", text, content: [{type, text}], created_at, attachments, files}].
 *    Sources: https://ai-chat-importer.com/blog/how-to-export-claude-conversations
 *    https://support.claude.com/en/articles/9450526 (how to request the export)
 * The tree walk, role filtering and Claude block handling come from the AI Chat Exporter parsers (core.js). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'), require('./zip.js'), require('./docx.js'));
  else root.DGEngine = factory(root.DG, root.DGZip, root.DGDocx);
})(typeof self !== 'undefined' ? self : this, function (DG, Zip, Docx) {
  'use strict';

  var MAX_OUTPUT = 800 * 1024 * 1024; // one in-memory zip; larger selections must be split

  /* ---------- Streaming JSON array scanner ---------- */

  // chunks: async iterable of strings. Calls onItem(text) with the source text of each top-level element of the
  // array (or of the single top-level object). Memory stays at one element plus one chunk, so a 1 GB file works.
  async function scanItems(chunks, onItem) {
    var depth = 0, inStr = false, esc = false, top = null; // top: '[' or '{' or null
    var parts = null, count = 0;
    for await (var chunk of chunks) {
      var n = chunk.length, i = 0, start = parts ? 0 : -1;
      if (count === 0 && top === null && chunk.charCodeAt(0) === 0xFEFF) i = 1;
      while (i < n) {
        if (inStr) {
          if (esc) { esc = false; i++; continue; }
          var q = chunk.indexOf('"', i), b = chunk.indexOf('\\', i);
          if (b !== -1 && (q === -1 || b < q)) {
            if (b + 1 >= n) { esc = true; i = n; } else i = b + 2;
            continue;
          }
          if (q === -1) { i = n; break; }
          inStr = false; i = q + 1; continue;
        }
        var c = chunk.charCodeAt(i);
        if (c === 34) { inStr = true; i++; continue; }
        if (top === null) {
          if (c === 91 || c === 123) { top = c === 91 ? '[' : '{'; if (top === '{') { depth = 1; parts = []; start = i; } }
          i++; continue;
        }
        if (top === '[') {
          if (depth === 0) {
            if (c === 123 || c === 91) { depth = 1; parts = []; start = i; }
            i++; continue;
          }
          if (c === 123 || c === 91) depth++;
          else if (c === 125 || c === 93) {
            depth--;
            if (depth === 0) {
              parts.push(chunk.slice(start, i + 1)); start = -1;
              onItem(parts.join('')); parts = null; count++;
            }
          }
          i++; continue;
        }
        // single top-level object
        if (c === 123 || c === 91) depth++;
        else if (c === 125 || c === 93) {
          depth--;
          if (depth === 0) { parts.push(chunk.slice(start, i + 1)); start = -1; onItem(parts.join('')); parts = null; count++; top = 'done'; }
        }
        i++;
      }
      if (parts && start !== -1) parts.push(chunk.slice(start));
      if (top === 'done') break;
    }
    if (parts) throw new Error('The file ends in the middle of a conversation (truncated or not JSON).');
    return count;
  }

  async function* textChunks(stream, onBytes) {
    var dec = new TextDecoder('utf-8');
    var reader = stream.getReader();
    for (;;) {
      var r = await reader.read();
      if (r.done) break;
      if (onBytes) onBytes(r.value.length);
      var s = dec.decode(r.value, { stream: true });
      if (s) yield s;
    }
    var tail = dec.decode();
    if (tail) yield tail;
  }

  /* ---------- ZIP reader (central directory, stored + deflate, zip64) ---------- */

  async function readSlice(blob, a, b) { return new DataView(await blob.slice(a, b).arrayBuffer()); }
  function num(v, o) { return Number(v.getBigUint64(o, true)); }

  async function zipEntries(blob) {
    var size = blob.size;
    var tailLen = Math.min(size, 65557 + 22 + 20);
    var tail = await readSlice(blob, size - tailLen, size);
    var e = -1;
    for (var i = tailLen - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('This is not a zip file (no end-of-archive record).');
    var total = tail.getUint16(e + 10, true), cdSize = tail.getUint32(e + 12, true), cdOff = tail.getUint32(e + 16, true);
    if (e >= 20 && tail.getUint32(e - 20, true) === 0x07064b50) {
      var z64 = await readSlice(blob, num(tail, e - 20 + 8), num(tail, e - 20 + 8) + 56);
      if (z64.getUint32(0, true) !== 0x06064b50) throw new Error('Unreadable zip64 directory.');
      total = num(z64, 32); cdSize = num(z64, 40); cdOff = num(z64, 48);
    }
    var cd = await readSlice(blob, cdOff, cdOff + cdSize);
    var dec = new TextDecoder('utf-8');
    var out = [], p = 0;
    for (var k = 0; k < total && p + 46 <= cd.byteLength; k++) {
      if (cd.getUint32(p, true) !== 0x02014b50) break;
      var flags = cd.getUint16(p + 8, true), method = cd.getUint16(p + 10, true);
      var comp = cd.getUint32(p + 20, true), uncomp = cd.getUint32(p + 24, true);
      var nl = cd.getUint16(p + 28, true), el = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true);
      var off = cd.getUint32(p + 42, true);
      var name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl));
      var xp = p + 46 + nl, xe = xp + el;
      while (xp + 4 <= xe) {
        var id = cd.getUint16(xp, true), len = cd.getUint16(xp + 2, true), q = xp + 4;
        if (id === 1) {
          if (uncomp === 0xFFFFFFFF) { uncomp = num(cd, q); q += 8; }
          if (comp === 0xFFFFFFFF) { comp = num(cd, q); q += 8; }
          if (off === 0xFFFFFFFF) { off = num(cd, q); q += 8; }
        }
        xp += 4 + len;
      }
      out.push({ name: name, method: method, comp: comp, uncomp: uncomp, offset: off, encrypted: !!(flags & 1) });
      p += 46 + nl + el + cl;
    }
    return out;
  }

  async function zipEntryStream(blob, ent) {
    if (ent.encrypted) throw new Error('The zip is password protected. Unzip it first and drop conversations.json.');
    var lh = await readSlice(blob, ent.offset, ent.offset + 30);
    var start = ent.offset + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    var s = blob.slice(start, start + ent.comp).stream();
    if (ent.method === 0) return s;
    if (ent.method !== 8) throw new Error('Unsupported zip compression method ' + ent.method + '.');
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot unzip files. Unzip the export and drop conversations.json instead.');
    return s.pipeThrough(new DecompressionStream('deflate-raw'));
  }

  var CONV_FILE = /(^|\/)conversations(-\d+)?\.json$/i;

  /* ---------- Reading a file into conversations ---------- */

  function normalize(item, index) {
    var conv;
    if (item && typeof item === 'object' && item.mapping && typeof item.mapping === 'object') conv = DG.parseChatGptApi(item, '');
    else if (item && typeof item === 'object' && Array.isArray(item.chat_messages)) conv = DG.parseClaudeApi(item, '');
    else return null;
    conv.id = index;
    return conv;
  }

  // file: Blob/File. opts: {onConv(conv), onProgress(done,total), onSkip(reason)}.
  // Resolves {count, skipped, provider counts}. Throws a readable Error for unusable input.
  async function readExport(file, opts) {
    var stats = { count: 0, skipped: 0, chatgpt: 0, claude: 0, files: 0 };
    var done = 0, total = file.size;
    function onBytes(n) { done += n; if (opts.onProgress) opts.onProgress(Math.min(done, total), total); }
    var next = 0;
    async function run(chunks) {
      stats.files++;
      await scanItems(chunks, function (text) {
        var item;
        try { item = JSON.parse(text); } catch (e) { stats.skipped++; return; }
        var conv = normalize(item, next);
        if (!conv) { stats.skipped++; return; }
        next++; stats.count++; stats[conv.site]++;
        opts.onConv(conv);
      });
    }
    var head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    var isZip = head[0] === 0x50 && head[1] === 0x4b;
    if (isZip) {
      var entries = (await zipEntries(file)).filter(function (e) { return CONV_FILE.test(e.name); });
      if (!entries.length) throw new Error('No conversations.json inside this zip. Is it the ChatGPT or Claude data export?');
      entries.sort(function (a, b) { return a.name < b.name ? -1 : 1; });
      var sum = entries.reduce(function (n, e) { return n + e.uncomp; }, 0) || 1;
      var base = 0;
      for (var k = 0; k < entries.length; k++) {
        var ent = entries[k], seen = 0;
        await run(textChunks(await zipEntryStream(file, ent), function (n) {
          seen += n; if (opts.onProgress) opts.onProgress(Math.min(base + seen, sum), sum);
        }));
        base += ent.uncomp;
      }
    } else {
      await run(textChunks(file.stream(), onBytes));
    }
    if (!stats.count) {
      throw new Error(stats.skipped
        ? 'Format not recognised: none of the ' + stats.skipped + ' entries look like a ChatGPT or Claude conversation.'
        : 'No conversations found in this file.');
    }
    return stats;
  }

  /* ---------- Output ---------- */

  var HTML_CSS = 'body{font:16px/1.55 -apple-system,Segoe UI,Roboto,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1f2328}' +
    'h1{font-size:1.6rem}.meta{color:#656d76}.msg{margin:1.2rem 0;padding:.2rem 1rem;border-left:4px solid #d0d7de}' +
    '.msg.user{border-color:#0969da;background:#f6f8fa}.role{font-weight:600;text-transform:uppercase;font-size:.75rem;letter-spacing:.05em;color:#656d76}' +
    'pre{background:#f6f8fa;border:1px solid #d0d7de;border-radius:6px;padding:.8rem;overflow:auto}code{font-family:ui-monospace,Consolas,monospace;font-size:.9em}' +
    '.lang{font-size:.75rem;color:#656d76}table{border-collapse:collapse}td,th{border:1px solid #d0d7de;padding:.3rem .6rem}blockquote{margin:0;padding-left:1rem;border-left:3px solid #d0d7de;color:#57606a}';

  function escHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  function toMarkdown(conv, exportedAt) {
    var head = '# ' + conv.title + '\n\n*' + conv.siteLabel + (conv.created ? ' - ' + conv.created.slice(0, 10) : '') +
      ' - converted ' + (exportedAt || new Date().toISOString()).slice(0, 10) + ' by Tidyleaf*';
    return [head].concat(conv.messages.map(function (m) {
      return '## ' + (m.role === 'user' ? 'User' : 'Assistant') + '\n\n' + m.content;
    })).join('\n\n') + '\n';
  }

  function toHtml(conv, exportedAt) {
    var p = DG.formatPrintHtml(conv, exportedAt);
    return '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>' + escHtml(conv.title) + '</title><style>' + HTML_CSS + '</style></head><body>' + p.body + '</body></html>\n';
  }

  function toDocx(conv, exportedAt) { return Docx.fromConversation(conv, exportedAt || new Date().toISOString()); }

  var EXT = { md: 'md', html: 'html', docx: 'docx' };

  function build(conv, fmt, exportedAt) {
    if (fmt === 'md') return new TextEncoder().encode(toMarkdown(conv, exportedAt));
    if (fmt === 'html') return new TextEncoder().encode(toHtml(conv, exportedAt));
    if (fmt === 'docx') return toDocx(conv, exportedAt);
    throw new Error('Unknown format ' + fmt);
  }

  // Zip of one file per conversation. convs: array of conv objects. Names are unique within the zip.
  function buildZip(convs, fmt, exportedAt, onProgress) {
    var used = {}, files = [], size = 0;
    convs.forEach(function (c, i) {
      var bytes = build(c, fmt, exportedAt);
      size += bytes.length;
      if (size > MAX_OUTPUT) throw new Error('The selection is larger than ' + Math.round(MAX_OUTPUT / 1048576) + ' MB, which is more than a browser can hold in one zip. Select fewer conversations and download again.');
      var name = DG.entryName(c, EXT[fmt]), key = name.toLowerCase(), n = 1;
      while (used[key]) { n++; name = DG.entryName(c, EXT[fmt]).replace(/\.\w+$/, ' (' + n + ').' + EXT[fmt]); key = name.toLowerCase(); }
      used[key] = 1;
      files.push({ name: name, bytes: bytes });
      if (onProgress && i % 50 === 0) onProgress(i + 1, convs.length);
    });
    return Zip.create(files);
  }

  function buildCombined(convs, exportedAt) {
    var out = convs.map(function (c) { return toMarkdown(c, exportedAt); }).join('\n---\n\n');
    return new TextEncoder().encode(out);
  }

  function searchIds(convs, query) {
    var q = String(query).toLowerCase().trim();
    if (!q) return convs.map(function (c) { return c.id; });
    var ids = [];
    convs.forEach(function (c) {
      if (c.title.toLowerCase().indexOf(q) >= 0) { ids.push(c.id); return; }
      for (var i = 0; i < c.messages.length; i++) if (c.messages[i].content.toLowerCase().indexOf(q) >= 0) { ids.push(c.id); return; }
    });
    return ids;
  }

  return {
    scanItems: scanItems, textChunks: textChunks, zipEntries: zipEntries, readExport: readExport,
    toMarkdown: toMarkdown, toHtml: toHtml, toDocx: toDocx, build: build, buildZip: buildZip,
    buildCombined: buildCombined, searchIds: searchIds, normalize: normalize, MAX_OUTPUT: MAX_OUTPUT
  };
});
