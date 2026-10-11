/* UI for the converter. All work happens in worker.js on this device; this file never sends data anywhere. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  /* UI strings. Localized pages define window.TIDYLEAF_I18N before this script; any missing key falls back to English. */
  var EN = {
    reading: 'Reading {0} of {1} - {2} conversations so far',
    found: 'Found {0} conversations',
    foundAnd: ' and ',
    skipped: ' ({0} entries skipped: not in a known format)',
    nothingUploaded: '. Nothing was uploaded.',
    building: 'Building files: {0} of {1}',
    downloaded: 'Downloaded {0} ({1}).',
    noWorker: 'The converter could not start in this browser. Try a current Chrome, Edge, Firefox or Safari.',
    noWorkerAtAll: 'This browser cannot run the converter (no Web Workers).',
    readingFile: 'Reading {0} ({1}) in your browser...',
    buildingShort: 'Building...',
    claude: 'Claude', chatgpt: 'ChatGPT', msgs: 'msgs',
    selectLabel: 'Select {0}', downloadAs: 'Download {0} as .{1}',
    counts: '{0} of {1} conversations', selected: '{0} selected',
    errors: []   /* [[english message prefix, translation], ...] for messages that come from the worker */
  };
  var T = Object.assign({}, EN, window.TIDYLEAF_I18N || {});
  function fmt(k) { var a = arguments, t = T[k]; return t.replace(/\{(\d)\}/g, function (_, i) { return a[+i + 1]; }); }
  function tr(msg) { for (var i = 0; i < T.errors.length; i++) if (msg.indexOf(T.errors[i][0]) === 0) return T.errors[i][1]; return msg; }
  var worker = null, fresh = false, items = [], byId = {}, selected = new Set(), visible = null, shown = 0, PAGE = 200, busy = false, pending = null, seq = 0, searchTimer = null;

  var drop = $('drop'), picker = $('picker'), status = $('status'), prog = $('prog'), results = $('results'), list = $('list');

  function say(msg, kind) { status.textContent = msg; status.className = kind || ''; }
  function mb(n) { return n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.round(n / 1e5) / 10 + ' MB'; }

  function startWorker() {
    if (worker) worker.terminate();
    fresh = true;
    worker = new Worker('worker.js');
    worker.onmessage = function (ev) {
      var m = ev.data;
      if (m.type === 'list') {
        m.items.forEach(function (it) { items.push(it); byId[it.id] = it; });
        results.hidden = false; render(true);
      } else if (m.type === 'progress') {
        prog.hidden = false; prog.max = m.total; prog.value = m.done;
        say(fmt('reading', mb(m.done), mb(m.total), m.count.toLocaleString()));
      } else if (m.type === 'done') {
        prog.hidden = true;
        var s = m.stats, bits = [];
        if (s.chatgpt) bits.push(s.chatgpt.toLocaleString() + ' ' + T.chatgpt);
        if (s.claude) bits.push(s.claude.toLocaleString() + ' ' + T.claude);
        say(fmt('found', bits.join(T.foundAnd)) + (s.skipped ? fmt('skipped', s.skipped) : '') + T.nothingUploaded, 'ok');
        busyOff();
      } else if (m.type === 'search') {
        if (m.seq === seq) { visible = m.ids; shown = 0; render(true); }
      } else if (m.type === 'exporting') {
        say(fmt('building', m.done, m.total));
      } else if (m.type === 'file') {
        save(m); say(fmt('downloaded', m.name, mb(m.bytes.length)), 'ok'); busyOff();
      } else if (m.type === 'error') {
        prog.hidden = true; say(tr(m.message), 'err'); busyOff();
      }
    };
    worker.onerror = function () { say(T.noWorker, 'err'); busyOff(); };
  }

  function busyOff() {
    busy = false;
    document.querySelectorAll('button[data-act]').forEach(function (b) { b.disabled = false; });
    updateCount();
  }

  function load(file) {
    if (!file) return;
    items = []; byId = {}; selected = new Set(); visible = null; shown = 0; list.textContent = '';
    results.hidden = true; $('q').value = '';
    busy = true; prog.hidden = false; prog.value = 0; prog.max = 1;
    say(fmt('readingFile', file.name, mb(file.size)));
    if (!fresh) startWorker();
    fresh = false;
    worker.postMessage({ type: 'read', file: file });
  }

  function ids() { return visible || items.map(function (i) { return i.id; }); }

  function render(reset) {
    if (reset) { list.textContent = ''; shown = 0; }
    var all = ids(), end = Math.min(all.length, shown + PAGE);
    var frag = document.createDocumentFragment();
    for (var k = shown; k < end; k++) {
      var it = byId[all[k]];
      if (!it) continue;
      var li = document.createElement('li');
      var lab = document.createElement('label');
      var cb = document.createElement('input');
      cb.type = 'checkbox'; cb.value = it.id; cb.checked = selected.has(it.id);
      cb.setAttribute('aria-label', fmt('selectLabel', it.title));
      var t = document.createElement('span'); t.className = 't'; t.textContent = it.title;
      var meta = document.createElement('span'); meta.className = 'm';
      meta.textContent = (it.site === 'claude' ? T.claude : T.chatgpt) + (it.created ? ' - ' + it.created.slice(0, 10) : '') + ' - ' + it.n + ' ' + T.msgs;
      lab.appendChild(cb); lab.appendChild(t); lab.appendChild(meta);
      li.appendChild(lab);
      ['md', 'docx', 'html'].forEach(function (f) {
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'mini'; b.dataset.act = 'one'; b.dataset.fmt = f; b.dataset.id = it.id;
        b.textContent = '.' + f; b.setAttribute('aria-label', fmt('downloadAs', it.title, f));
        li.appendChild(b);
      });
      frag.appendChild(li);
    }
    list.appendChild(frag);
    shown = end;
    $('more').hidden = shown >= all.length;
    $('count').textContent = fmt('counts', all.length.toLocaleString(), items.length.toLocaleString());
    updateCount();
  }

  function updateCount() {
    var n = selected.size;
    $('sel').textContent = fmt('selected', n.toLocaleString());
    document.querySelectorAll('button[data-kind]').forEach(function (b) { b.disabled = busy || !n; });
  }

  function ask(msg) {
    if (busy) return;
    busy = true;
    document.querySelectorAll('button[data-act]').forEach(function (b) { b.disabled = true; });
    say(T.buildingShort);
    worker.postMessage(msg);
  }

  function save(m) {
    var blob = new Blob([m.bytes], { type: m.mime });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = m.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
  }

  list.addEventListener('change', function (e) {
    if (e.target.type !== 'checkbox') return;
    var id = Number(e.target.value);
    if (e.target.checked) selected.add(id); else selected.delete(id);
    updateCount();
  });
  document.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.act === 'one') ask({ type: 'export', kind: 'one', fmt: b.dataset.fmt, ids: [Number(b.dataset.id)] });
    else if (b.dataset.kind === 'zip') ask({ type: 'export', kind: 'zip', fmt: b.dataset.fmt, ids: Array.from(selected).sort(function (a, c) { return a - c; }) });
    else if (b.dataset.kind === 'combined') ask({ type: 'export', kind: 'combined', fmt: 'md', ids: Array.from(selected).sort(function (a, c) { return a - c; }) });
  });
  $('more').addEventListener('click', function () { render(false); });
  $('all').addEventListener('click', function () { ids().forEach(function (i) { selected.add(i); }); render(true); });
  $('none').addEventListener('click', function () { selected.clear(); render(true); });
  $('q').addEventListener('input', function () {
    clearTimeout(searchTimer);
    var q = this.value;
    searchTimer = setTimeout(function () {
      if (!q.trim()) { visible = null; render(true); return; }
      seq++; worker.postMessage({ type: 'search', query: q, seq: seq });
    }, 250);
  });
  picker.addEventListener('change', function () { load(picker.files[0]); picker.value = ''; });
  ['dragenter', 'dragover'].forEach(function (n) { drop.addEventListener(n, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (n) { drop.addEventListener(n, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
  drop.addEventListener('drop', function (e) { load(e.dataTransfer.files[0]); });
  drop.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picker.click(); } });
  drop.addEventListener('click', function (e) { if (e.target === drop || e.target.tagName === 'P') picker.click(); });
  if (typeof Worker !== 'undefined') startWorker();
  if (typeof Worker === 'undefined') say(T.noWorkerAtAll, 'err');
})();
