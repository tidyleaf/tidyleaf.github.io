/* Web Worker: reads the dropped file and builds downloads off the main thread. Nothing leaves the browser. */
importScripts('core.js', 'zip.js', 'docx.js', 'engine.js');
var convs = [];
var BATCH = 500;

function post(msg, transfer) { self.postMessage(msg, transfer || []); }

self.onmessage = async function (ev) {
  var m = ev.data;
  try {
    if (m.type === 'read') {
      convs = [];
      var batch = [];
      function flush() { if (batch.length) { post({ type: 'list', items: batch }); batch = []; } }
      var last = 0;
      var stats = await DGEngine.readExport(m.file, {
        onConv: function (c) {
          convs.push(c);
          batch.push({ id: c.id, title: c.title, created: c.created, site: c.site, n: c.messages.length });
          if (batch.length >= BATCH) flush();
        },
        onProgress: function (d, t) { var now = Date.now(); if (now - last > 100) { last = now; post({ type: 'progress', done: d, total: t, count: convs.length }); } }
      });
      flush();
      post({ type: 'done', stats: stats });
    } else if (m.type === 'search') {
      post({ type: 'search', seq: m.seq, ids: DGEngine.searchIds(convs, m.query) });
    } else if (m.type === 'export') {
      var sel = m.ids.map(function (i) { return convs[i]; }).filter(Boolean);
      var now = new Date().toISOString(), bytes, name, mime;
      if (m.kind === 'one') {
        bytes = DGEngine.build(sel[0], m.fmt, now);
        name = DG.entryName(sel[0], m.fmt);
        mime = { md: 'text/markdown', html: 'text/html', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }[m.fmt];
      } else if (m.kind === 'combined') {
        bytes = DGEngine.buildCombined(sel, now); name = 'conversations-combined.md'; mime = 'text/markdown';
      } else {
        bytes = DGEngine.buildZip(sel, m.fmt, now, function (d, t) { post({ type: 'exporting', done: d, total: t }); });
        name = 'conversations-' + m.fmt + '.zip'; mime = 'application/zip';
      }
      post({ type: 'file', name: name, mime: mime, bytes: bytes }, [bytes.buffer]);
    }
  } catch (e) {
    post({ type: 'error', message: e && e.message ? e.message : String(e) });
  }
};
