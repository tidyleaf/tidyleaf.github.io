/* AI Chat Exporter core: DOM parsers, API parsers and formatters.
 * Pure functions over a DOM Document or plain JSON, so the same file runs in
 * the content script and in the Node tests (jsdom). No network, no storage. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DG = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- UI strings: chrome.i18n with an English fallback ----------
   * Where chrome.i18n is missing (Node and jsdom tests) the English text comes from
   * _locales/en/messages.json when the file can be required, otherwise t() returns the key. */
  var EN = null;
  function enMessages() {
    if (EN) return EN;
    EN = {};
    try { if (typeof require === 'function') EN = require('./_locales/en/messages.json'); } catch (e) { /* keys are returned as is */ }
    return EN;
  }
  // Same rules as Chrome: $name$ takes the placeholder's content, $1..$9 take the substitutions, $$ is a dollar sign.
  function formatMessage(entry, subs) {
    var ph = entry.placeholders || {};
    var s = String(entry.message).replace(/\$([A-Za-z0-9_@]+)\$/g, function (m, name) {
      var p = ph[name.toLowerCase()];
      return p ? p.content : m;
    });
    return s.replace(/\$(\d|\$)/g, function (m, d) {
      return d === '$' ? '$' : (subs[Number(d) - 1] !== undefined ? subs[Number(d) - 1] : '');
    });
  }
  function t(key, subs) {
    subs = subs === undefined || subs === null ? [] : [].concat(subs).map(String);
    try {
      var api = typeof chrome !== 'undefined' && chrome.i18n && chrome.i18n.getMessage;
      if (api) {
        var m = chrome.i18n.getMessage(key, subs);
        if (m) return m;
      }
    } catch (e) { /* fall through to English */ }
    var en = enMessages()[key];
    return en ? formatMessage(en, subs) : key;
  }
  // Fills an extension page: data-i18n marks an element whose text is a message, data-i18n-attr lists attribute:message pairs split by semicolons.
  function applyI18n(doc) {
    [].forEach.call(doc.querySelectorAll('[data-i18n]'), function (el) { el.textContent = t(el.getAttribute('data-i18n')); });
    [].forEach.call(doc.querySelectorAll('[data-i18n-attr]'), function (el) {
      el.getAttribute('data-i18n-attr').split(';').forEach(function (pair) {
        var i = pair.indexOf(':');
        if (i > 0) el.setAttribute(pair.slice(0, i).trim(), t(pair.slice(i + 1).trim()));
      });
    });
    try {
      var lang = chrome.i18n.getUILanguage();
      if (lang) doc.documentElement.lang = lang;
    } catch (e) { /* keep the page's own lang */ }
  }

  var NBSP = new RegExp(String.fromCharCode(160), 'g');
  var ELEMENT = 1;
  var TEXT = 3;
  var SKIP_TAGS = {
    script: 1, style: 1, noscript: 1, button: 1, svg: 1, template: 1, textarea: 1,
    input: 1, select: 1, canvas: 1, iframe: 1, nav: 1, audio: 1, video: 1
  };
  var SKIP_CLASS = ['sr-only', 'code-block-decoration', 'md-code-block-banner-wrap', 'katex-html', 'visually-hidden', 'cdk-visually-hidden'];
  var NOT_LANG = /^(copy|copy code|copied|edit|run|download|code|share|retry|preview|publish)$/i;

  function tagOf(el) { return el.tagName ? el.tagName.toLowerCase() : ''; }
  function hasClass(el, c) { return !!(el.classList && el.classList.contains(c)); }

  function mathSource(el) {
    var a = el.querySelector && el.querySelector('annotation[encoding="application/x-tex"]');
    if (a) return a.textContent.trim();
    if (el.getAttribute && el.getAttribute('data-math')) return el.getAttribute('data-math').trim();
    return null;
  }

  function isSkipped(el) {
    if (SKIP_TAGS[tagOf(el)]) return true;
    if (el.hasAttribute('hidden')) return true;
    if (el.hasAttribute('data-pplx-citation')) return true; // Perplexity's "site +2" source chips
    for (var i = 0; i < SKIP_CLASS.length; i++) if (hasClass(el, SKIP_CLASS[i])) return true;
    if (el.getAttribute('aria-hidden') === 'true' && tagOf(el) !== 'img') return true;
    // Div-based buttons (DeepSeek's code-block "Copy") carry no message content.
    if (el.getAttribute('role') === 'button' && !el.querySelector('pre, p, img, table, li')) return true;
    return false;
  }

  function resolveUrl(el, u) {
    try { return new URL(u, el.ownerDocument.baseURI || undefined).href; } catch (e) { return u; }
  }

  function fenceFor(text) {
    var runs = text.match(/`+/g) || [];
    var n = 3;
    runs.forEach(function (r) { if (r.length >= n) n = r.length + 1; });
    return new Array(n + 1).join('`');
  }

  function inlineFence(text) {
    var longest = 0;
    (text.match(/`+/g) || []).forEach(function (r) { if (r.length > longest) longest = r.length; });
    return new Array(longest + 2).join('`');
  }

  function detectLang(pre, code) {
    var r = detectLangInfo(pre, code);
    return r.lang;
  }

  function detectLangInfo(pre, code) {
    var fromAttr = langFromAttrs(pre, code);
    var label = findLabel(pre, code);
    if (fromAttr) return { lang: fromAttr, label: label && label.el };
    return label ? { lang: label.lang, label: label.el } : { lang: '' };
  }

  function langFromAttrs(pre, code) {
    var re = /(?:^|\s)(?:language|lang)-([\w+#.-]+)/;
    var cands = [code, pre, pre.parentElement];
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (!c) continue;
      var m = (c.getAttribute('class') || '').match(re);
      if (m) return m[1].toLowerCase();
      var d = c.getAttribute('data-language') || c.getAttribute('data-lang');
      if (d) return d.toLowerCase();
    }
    return '';
  }

  // Header label ("python", "Bash") sitting in the code block chrome.
  function findLabel(pre, code) {
    var codeLen = (code || pre).textContent.length;
    var containers = [pre];
    for (var up = pre.parentElement, depth = 0; up && depth < 4; up = up.parentElement, depth++) containers.push(up);
    for (var j = 0; j < containers.length; j++) {
      var box = containers[j];
      if (!box || box.querySelectorAll('pre').length !== 1) continue;
      if (box.textContent.length - codeLen > 80) continue;
      var kids = box.querySelectorAll('span, div, p, small, label');
      for (var k = 0; k < kids.length; k++) {
        var el = kids[k];
        if (el.children.length || (code && code.contains(el))) continue;
        if (tagOf(el) === 'button' || el.closest('button')) continue;
        var t = el.textContent.trim();
        if (/^[A-Za-z][\w+#. -]{0,19}$/.test(t) && !NOT_LANG.test(t)) return { lang: t.toLowerCase().replace(/\s+/g, ''), el: el };
      }
    }
    return null;
  }

  /* ---------- DOM -> Markdown ---------- */

  function toMarkdown(rootEl, opts) {
    var ctx = { codes: [], preserve: !!(opts && opts.preserveWhitespace), langs: new Map(), labels: new Set() };
    var pres = rootEl.querySelectorAll ? rootEl.querySelectorAll('pre') : [];
    for (var pi = 0; pi < pres.length; pi++) {
      var info = detectLangInfo(pres[pi], pres[pi].querySelector('code'));
      ctx.langs.set(pres[pi], info.lang);
      if (info.label) ctx.labels.add(info.label);
    }
    var out = blocks(rootEl, ctx);
    out = out.replace(NBSP, ' ').replace(/^[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
    return out.replace(/^([ >]*)\u0000CODE(\d+)\u0000$/gm, function (m, prefix, idx) {
      var c = ctx.codes[+idx];
      var f = fenceFor(c.text);
      var block = f + c.lang + '\n' + c.text + '\n' + f;
      return block.split('\n').map(function (l) { return prefix + l; }).join('\n');
    });
  }

  function blocks(el, ctx) {
    var s = '';
    for (var n = el.firstChild; n; n = n.nextSibling) s += node(n, ctx);
    return s;
  }

  function wrap(open, inner, close) {
    var lead = inner.match(/^\s*/)[0];
    var trail = inner.match(/\s*$/)[0];
    var core = inner.trim();
    return core ? lead + open + core + close + trail : inner;
  }

  function node(n, ctx) {
    if (n.nodeType === TEXT) {
      var t = n.nodeValue;
      return ctx.preserve ? t : t.replace(/[ \t\r\n\f]+/g, ' ');
    }
    if (n.nodeType !== ELEMENT) return '';
    var el = n;
    var tag = tagOf(el);

    if (hasClass(el, 'katex-display') || hasClass(el, 'math-block')) {
      var dm = mathSource(el);
      if (dm !== null) return '\n\n$$\n' + dm + '\n$$\n\n';
    }
    if (hasClass(el, 'katex') || hasClass(el, 'math-inline') || (el.hasAttribute('data-math') && tag !== 'div')) {
      var im = mathSource(el);
      if (im !== null) return '$' + im + '$';
    }
    if (el.hasAttribute('data-math') && tag === 'div') {
      return '\n\n$$\n' + el.getAttribute('data-math').trim() + '\n$$\n\n';
    }
    if (isSkipped(el) || ctx.labels.has(el)) return '';

    var inner;
    switch (tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
        inner = blocks(el, ctx).replace(/\s+/g, ' ').trim();
        return inner ? '\n\n' + new Array(+tag[1] + 1).join('#') + ' ' + inner + '\n\n' : '';
      case 'p': case 'div': case 'section': case 'article': case 'figure': case 'figcaption':
      case 'main': case 'header': case 'footer': case 'details': case 'summary': case 'dl': case 'dd': case 'dt':
        inner = blocks(el, ctx);
        return inner.trim() ? '\n\n' + inner.trim() + '\n\n' : '';
      case 'br': return ctx.preserve ? '\n' : '  \n';
      case 'hr': return '\n\n---\n\n';
      case 'strong': case 'b': return wrap('**', blocks(el, ctx), '**');
      case 'em': case 'i': return wrap('*', blocks(el, ctx), '*');
      case 'del': case 's': case 'strike': return wrap('~~', blocks(el, ctx), '~~');
      case 'code': {
        var txt = el.textContent;
        if (!txt) return '';
        var f = inlineFence(txt);
        var pad = /^`|`$/.test(txt) ? ' ' : '';
        return f + pad + txt + pad + f;
      }
      case 'pre': {
        var code = el.querySelector('code');
        var text = (code || el).textContent.replace(/\r\n/g, '\n').replace(/\n$/, '');
        ctx.codes.push({ lang: ctx.langs.has(el) ? ctx.langs.get(el) : detectLang(el, code), text: text });
        return '\n\n\u0000CODE' + (ctx.codes.length - 1) + '\u0000\n\n';
      }
      case 'a': {
        var href = el.getAttribute('href');
        var label = blocks(el, ctx).replace(/[\u2060\u200b]/g, '').replace(/\s+/g, ' ').trim();
        if (!label) return '';
        if (!href || /^(javascript:|#)/i.test(href)) return label;
        return '[' + label + '](' + resolveUrl(el, href) + ')';
      }
      case 'img': {
        var src = el.getAttribute('src') || '';
        var alt = (el.getAttribute('alt') || '').replace(/[\[\]\n]/g, ' ').trim();
        if (!src || /^(data|blob):/i.test(src)) return '[Image: ' + (alt || 'image') + ']';
        return '![' + alt + '](' + resolveUrl(el, src) + ')';
      }
      case 'blockquote': {
        inner = blocks(el, ctx).replace(/\n{3,}/g, '\n\n').trim();
        if (!inner) return '';
        return '\n\n' + inner.split('\n').map(function (l) { return '> ' + l; }).join('\n') + '\n\n';
      }
      case 'ul': case 'ol': return list(el, ctx);
      case 'table': return table(el, ctx);
      default:
        // Custom elements and unknown containers: treat unknown block-ish tags as transparent.
        return blocks(el, ctx);
    }
  }

  function list(el, ctx) {
    var ordered = tagOf(el) === 'ol';
    var start = parseInt(el.getAttribute('start'), 10);
    if (isNaN(start)) start = 1;
    var items = [];
    for (var c = el.firstElementChild; c; c = c.nextElementSibling) if (tagOf(c) === 'li') items.push(c);
    var lines = items.map(function (li, i) {
      var marker = ordered ? (start + i) + '. ' : '- ';
      var inner = blocks(li, ctx).trim().replace(/\n\n+(?=[ >]*(?:[-*] |\d+\. ))/g, '\n');
      var indent = new Array(marker.length + 1).join(' ');
      return marker + inner.split('\n').map(function (l, j) {
        return j && l ? indent + l : l;
      }).join('\n');
    });
    return lines.length ? '\n\n' + lines.join('\n') + '\n\n' : '';
  }

  function table(el, ctx) {
    var rows = [];
    var trs = el.querySelectorAll('tr');
    for (var i = 0; i < trs.length; i++) {
      if (trs[i].closest('table') !== el) continue;
      var cells = [];
      for (var c = trs[i].firstElementChild; c; c = c.nextElementSibling) {
        if (tagOf(c) !== 'td' && tagOf(c) !== 'th') continue;
        cells.push(blocks(c, ctx).replace(/\n+/g, ' ').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim());
      }
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return '';
    var width = Math.max.apply(null, rows.map(function (r) { return r.length; }));
    var pad = function (r) { while (r.length < width) r.push(''); return '| ' + r.join(' | ') + ' |'; };
    var out = [pad(rows[0]), '| ' + new Array(width).fill('---').join(' | ') + ' |'];
    for (var k = 1; k < rows.length; k++) out.push(pad(rows[k]));
    return '\n\n' + out.join('\n') + '\n\n';
  }

  /* ---------- Site adapters (DOM) ---------- */

  function imageLines(scope, skipInside) {
    var out = [];
    var imgs = scope.querySelectorAll('img');
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      if (skipInside && skipInside.contains(img)) continue;
      if (img.getAttribute('aria-hidden') === 'true' || img.getAttribute('role') === 'presentation') continue;
      var src = img.getAttribute('src') || '';
      if (/avatar|profile/i.test(img.getAttribute('class') || '') || /\/avatar|profile/i.test(src)) continue;
      out.push(toMarkdown(wrapOne(img)));
    }
    return out;
  }
  function wrapOne(img) { var d = img.ownerDocument.createElement('div'); d.appendChild(img.cloneNode(true)); return d; }

  var PPLX_SEL = '[class*="group/user-bubble"], [data-workflow-final-text], [class*="group/query"], [id^="markdown-content-"]';

  var SITES = {
    chatgpt: {
      id: 'chatgpt', label: 'ChatGPT', hosts: ['chatgpt.com', 'chat.openai.com'],
      closestMessage: function (t) { return t.closest('article[data-turn]') || t.closest('[data-message-author-role]'); },
      messages: function (doc) {
        var els = [].slice.call(doc.querySelectorAll('article[data-turn]'));
        if (!els.length) els = [].slice.call(doc.querySelectorAll('[data-message-author-role]'));
        return els;
      },
      role: function (el) {
        var t = el.getAttribute('data-turn');
        if (t === 'user' || t === 'assistant') return t;
        var r = el.getAttribute('data-message-author-role');
        if (!r) { var inner = el.querySelector('[data-message-author-role]'); r = inner && inner.getAttribute('data-message-author-role'); }
        return r === 'user' || r === 'assistant' ? r : null;
      },
      body: function (el, role) {
        if (role === 'user') {
          var t = el.querySelector('.whitespace-pre-wrap') || el.querySelector('.user-message-bubble-color');
          return { els: t ? [t] : [], preserve: true, extra: imageLines(el, t) };
        }
        var md = [].slice.call(el.querySelectorAll('.markdown'));
        return { els: md.length ? md : [el], preserve: false, extra: [] };
      },
      title: function (doc) {
        return cleanTitle(doc.title, /\s*[-|]\s*ChatGPT$|^ChatGPT\s*[-|]\s*/i, /^ChatGPT$/i);
      }
    },
    claude: {
      id: 'claude', label: 'Claude', hosts: ['claude.ai'],
      closestMessage: function (t) { return t.closest('[data-testid="user-message"], .font-claude-response'); },
      messages: function (doc) {
        var all = [].slice.call(doc.querySelectorAll('[data-testid="user-message"], .font-claude-response'));
        return all.filter(function (e) { return !(e.parentElement && e.parentElement.closest('.font-claude-response')); });
      },
      role: function (el) { return el.getAttribute('data-testid') === 'user-message' ? 'user' : 'assistant'; },
      body: function (el, role) {
        if (role === 'user') return { els: [el], preserve: true, extra: [] };
        var md = [].slice.call(el.querySelectorAll('.standard-markdown, .progressive-markdown'));
        md = md.filter(function (e) { return !(e.parentElement && e.parentElement.closest('.standard-markdown, .progressive-markdown')); });
        return { els: md.length ? md : [el], preserve: false, extra: [] };
      },
      title: function (doc) {
        return cleanTitle(doc.title, /\s*[-|\u2013\u2014]\s*Claude$/i, /^Claude$/i);
      }
    },
    gemini: {
      id: 'gemini', label: 'Gemini', hosts: ['gemini.google.com'], scrollLoad: true,
      closestMessage: function (t) { return t.closest('user-query, model-response'); },
      messages: function (doc) { return [].slice.call(doc.querySelectorAll('user-query, model-response')); },
      role: function (el) { return tagOf(el) === 'user-query' ? 'user' : 'assistant'; },
      body: function (el, role) {
        if (role === 'user') {
          var q = el.querySelector('.query-text');
          return { els: q ? [q] : [el], preserve: false, extra: imageLines(el, q) };
        }
        var mc = el.querySelector('message-content .markdown') || el.querySelector('.markdown') || el.querySelector('message-content');
        return { els: [mc || el], preserve: false, extra: [] };
      },
      title: function (doc) {
        var sel = doc.querySelector('[data-test-id="conversation"].selected .conversation-title, .conversation.selected .conversation-title, a.conversation[aria-current="page"] .conversation-title');
        var t = sel && sel.textContent.trim();
        return t || cleanTitle(doc.title, /\s*[-|]\s*(Google )?Gemini$/i, /^(Google )?Gemini$/i);
      }
    },
    /* DeepSeek, Perplexity, Grok and Copilot: selectors are best-effort (see TESTING.md). These sites hash or
     * rename their classes often, so every site lists several known hooks and falls back to the whole element. */
    deepseek: {
      id: 'deepseek', label: 'DeepSeek', hosts: ['chat.deepseek.com'],
      closestMessage: function (t) { return t.closest('.ds-message'); },
      messages: function (doc) {
        var all = [].slice.call(doc.querySelectorAll('.ds-message'));
        return all.filter(function (e) { return !(e.parentElement && e.parentElement.closest('.ds-message')); });
      },
      role: function (el) { return el.querySelector('.ds-markdown') ? 'assistant' : 'user'; },
      body: function (el, role) {
        if (role === 'user') return { els: [el], preserve: true, extra: [] };
        // The reasoning ("thinking") block is not part of the answer.
        var md = [].slice.call(el.querySelectorAll('.ds-markdown')).filter(function (e) { return !e.closest('.ds-think-content'); });
        return { els: md.length ? md : [el], preserve: false, extra: [] };
      },
      title: function (doc) {
        return cleanTitle(doc.title, /\s*[-|]\s*DeepSeek$|^DeepSeek\s*[-|]\s*/i, /^(DeepSeek|New chat|Into the Unknown|DeepSeek - Into the Unknown)$/i);
      }
    },
    perplexity: {
      id: 'perplexity', label: 'Perplexity', hosts: ['perplexity.ai'],
      // 2026 layout (verified on a public thread): the question sits in [class*="group/user-bubble"], the answer in
      // [data-workflow-final-text] with the Markdown in a [data-renderer] block. The older layout (group/query,
      // #markdown-content-N) is kept as a fallback.
      closestMessage: function (t) { return t.closest(PPLX_SEL); },
      messages: function (doc) {
        return [].slice.call(doc.querySelectorAll(PPLX_SEL))
          .filter(function (e) { return !(e.parentElement && e.parentElement.closest(PPLX_SEL)); });
      },
      role: function (el) {
        if (el.hasAttribute('data-workflow-final-text') || (el.id && /^markdown-content-/.test(el.id))) return 'assistant';
        return 'user';
      },
      body: function (el, role) {
        // The question sits in a renderer block or an h1; passing that element keeps it from becoming a Markdown heading.
        if (role === 'user') return { els: [el.querySelector('[data-renderer]') || el.querySelector('h1') || el], preserve: true, extra: [] };
        var r = el.querySelector('[data-renderer]');
        return { els: [r || el], preserve: false, extra: [] };
      },
      title: function (doc) {
        return cleanTitle(doc.title, /\s*[-|]\s*Perplexity( AI)?$/i, /^Perplexity( AI)?$/i);
      }
    },
    grok: {
      id: 'grok', label: 'Grok', hosts: ['grok.com', 'x.com'],
      closestMessage: function (t) { return t.closest('[id^="response-"]'); },
      messages: function (doc) { return [].slice.call(doc.querySelectorAll('[id^="response-"]')); },
      // A turn's alignment tells the sides apart: the user's bubble is right-aligned (items-end).
      role: function (el) {
        var c = ' ' + (el.getAttribute('class') || '') + ' ';
        if (/\sitems-end\s/.test(c)) return 'user';
        if (/\sitems-start\s/.test(c) || el.querySelector('.response-content-markdown')) return 'assistant';
        return null;
      },
      body: function (el, role) {
        if (role === 'user') {
          var b = el.querySelector('.message-bubble');
          return { els: [b || el], preserve: true, extra: [] };
        }
        var md = [].slice.call(el.querySelectorAll('.response-content-markdown'));
        return { els: md.length ? md : [el.querySelector('.message-bubble') || el], preserve: false, extra: [] };
      },
      title: function (doc) {
        return cleanTitle(doc.title, /\s*[-|]\s*(Shared )?Grok( Conversation)?$|^Grok\s*[-|]\s*/i, /^(Grok|X \/ Grok|Grok \/ X)$/i);
      }
    },
    // Copilot: pending verification on a real page; NOT in manifest matches, so unreachable in shipped builds.
    copilot: {
      id: 'copilot', label: 'Copilot', hosts: ['copilot.microsoft.com'],
      closestMessage: function (t) { return t.closest('[data-content="user-message"], [data-content="ai-message"], [data-testid="user-message"], [data-testid="ai-message"]'); },
      messages: function (doc) {
        return [].slice.call(doc.querySelectorAll('[data-content="user-message"], [data-content="ai-message"], [data-testid="user-message"], [data-testid="ai-message"]'))
          .filter(function (e) { return !(e.parentElement && e.parentElement.closest('[data-content$="-message"], [data-testid$="-message"]')); });
      },
      role: function (el) {
        var v = el.getAttribute('data-content') || el.getAttribute('data-testid');
        return v === 'user-message' ? 'user' : v === 'ai-message' ? 'assistant' : null;
      },
      body: function (el, role) {
        return { els: [el], preserve: role === 'user', extra: [] };
      },
      title: function (doc) {
        return cleanTitle(doc.title, /\s*[-|]\s*(Microsoft )?Copilot$|^(Microsoft )?Copilot\s*[-|]\s*/i, /^(Microsoft )?Copilot$/i);
      }
    }
  };

  function cleanTitle(title, strip, empty) {
    var t = String(title || '').replace(strip, '').trim();
    return empty.test(t) ? '' : t;
  }

  function siteForHost(host) {
    host = String(host || '').toLowerCase();
    for (var id in SITES) {
      if (SITES[id].hosts.some(function (h) { return host === h || host.slice(-h.length - 1) === '.' + h; })) return SITES[id];
    }
    return null;
  }

  function messageFromElement(site, el) {
    var role = site.role(el);
    if (!role) return null;
    var b = site.body(el, role);
    var parts = b.els.map(function (e) { return toMarkdown(e, { preserveWhitespace: b.preserve }); }).filter(Boolean);
    b.extra.forEach(function (x) { if (x) parts.push(x); });
    var text = parts.join('\n\n').trim();
    return text ? { role: role, content: text } : null;
  }

  function firstLine(s, n) {
    var l = String(s || '').split('\n').map(function (x) { return x.trim(); }).filter(Boolean)[0] || '';
    l = l.replace(/[#>*`]/g, '').trim();
    return l.length > n ? l.slice(0, n - 1).trim() + '\u2026' : l;
  }

  function parseDom(site, doc, url) {
    if (typeof site === 'string') site = SITES[site];
    var messages = [];
    site.messages(doc).forEach(function (el) {
      var m = messageFromElement(site, el);
      if (m) messages.push(m);
    });
    var first = messages.filter(function (m) { return m.role === 'user'; })[0];
    return {
      site: site.id, siteLabel: site.label, source: 'dom', url: url || '',
      title: site.title(doc) || firstLine(first && first.content, 60) || 'Untitled conversation',
      messages: messages
    };
  }

  /* ---------- API parsers ---------- */

  // ChatGPT sends epoch seconds, Claude sends ISO strings. Anything unreadable becomes ''.
  function toIso(v) {
    if (v === null || v === undefined || v === '') return '';
    var d = typeof v === 'number' ? new Date(v * 1000) : new Date(v);
    return isNaN(d.getTime()) ? '' : d.toISOString();
  }

  function cleanChatGptText(s) {
    return String(s)
      .replace(/\ue200entity\ue202\[\s*"[^"]*"\s*,\s*"([^"]*)"[^\]]*\]\ue201/g, '$1')
      .replace(/\ue200[^\ue201]*\ue201/g, '')
      .replace(/[\ue200-\ue206]/g, '');
  }

  function chatGptNodeText(m) {
    var c = m.content || {};
    var type = c.content_type;
    var text = '';
    if (type === 'text') {
      text = (c.parts || []).filter(function (p) { return typeof p === 'string'; }).join('\n');
    } else if (type === 'multimodal_text') {
      text = (c.parts || []).map(function (p) {
        if (typeof p === 'string') return p;
        if (p && p.content_type === 'image_asset_pointer') return '[Image attachment]';
        if (p && p.content_type === 'audio_transcription' && p.text) return p.text;
        return '';
      }).filter(Boolean).join('\n\n');
    } else if (type === 'code' && m.recipient === 'python') {
      var f = fenceFor(c.text || '');
      text = f + 'python\n' + (c.text || '') + '\n' + f;
    } else {
      return '';
    }
    text = cleanChatGptText(text).trim();
    var atts = (m.metadata && m.metadata.attachments) || [];
    atts.forEach(function (a) { if (a && a.name) text += (text ? '\n\n' : '') + '[Attachment: ' + a.name + ']'; });
    return text;
  }

  function parseChatGptApi(json, url) {
    var map = (json && json.mapping) || {};
    var id = json.current_node;
    if (!id) {
      var leaf = Object.keys(map).filter(function (k) { return !(map[k].children && map[k].children.length); })[0];
      id = leaf;
    }
    var chain = [];
    var seen = {};
    while (id && map[id] && !seen[id]) { seen[id] = 1; chain.push(map[id]); id = map[id].parent; }
    chain.reverse();
    var messages = [];
    chain.forEach(function (nd) {
      var m = nd.message;
      if (!m || !m.author) return;
      var role = m.author.role;
      if (role !== 'user' && role !== 'assistant') return;
      var meta = m.metadata || {};
      if (meta.is_visually_hidden_from_conversation || meta.is_user_system_message) return;
      if (role === 'assistant' && m.recipient && m.recipient !== 'all' && m.recipient !== 'python') return;
      var text = chatGptNodeText(m);
      if (!text) return;
      var prev = messages[messages.length - 1];
      if (prev && prev.role === 'assistant' && role === 'assistant') { prev.content += '\n\n' + text; return; }
      var out = { role: role, content: text };
      if (role === 'assistant' && meta.model_slug) out.model = meta.model_slug;
      messages.push(out);
    });
    var model = '';
    messages.forEach(function (m) { if (!model && m.model) model = m.model; });
    return {
      site: 'chatgpt', siteLabel: 'ChatGPT', source: 'api', url: url || '',
      title: json.title || firstLine(messages[0] && messages[0].content, 60) || 'Untitled conversation',
      created: toIso(json.create_time), model: model,
      messages: messages
    };
  }

  var CLAUDE_ARTIFACT_LANG = {
    'text/html': 'html', 'text/markdown': 'markdown', 'application/vnd.ant.react': 'jsx',
    'image/svg+xml': 'svg', 'application/vnd.ant.mermaid': 'mermaid'
  };

  function claudeMessageText(msg) {
    var parts = [];
    if (Array.isArray(msg.content) && msg.content.length) {
      msg.content.forEach(function (b) {
        if (!b) return;
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) parts.push(b.text.trim());
        else if (b.type === 'tool_use' && b.name === 'artifacts' && b.input && b.input.content &&
                 (b.input.command === 'create' || b.input.command === 'rewrite')) {
          var lang = b.input.language || CLAUDE_ARTIFACT_LANG[b.input.type] || '';
          var f = fenceFor(b.input.content);
          parts.push('**Artifact: ' + (b.input.title || 'untitled') + '**\n\n' + f + lang + '\n' + b.input.content + '\n' + f);
        }
      });
    } else if (typeof msg.text === 'string' && msg.text.trim()) {
      parts.push(msg.text.trim());
    }
    (msg.attachments || []).forEach(function (a) { if (a && a.file_name) parts.push('[Attachment: ' + a.file_name + ']'); });
    (msg.files_v2 || msg.files || []).forEach(function (f) {
      if (!f || !f.file_name) return;
      var kind = f.file_kind === 'image' || /^image\//.test(f.mime_type || '') ? 'Image' : 'Attachment';
      var link = f.preview_url ? ' (' + (f.preview_url.charAt(0) === '/' ? 'https://claude.ai' : '') + f.preview_url + ')' : '';
      parts.push('[' + kind + ': ' + f.file_name + ']' + link);
    });
    return parts.join('\n\n');
  }

  function parseClaudeApi(json, url) {
    var all = Array.isArray(json.chat_messages) ? json.chat_messages : [];
    var branch = all;
    if (typeof json.current_leaf_message_uuid === 'string') {
      var by = {};
      all.forEach(function (m) { if (m && m.uuid) by[m.uuid] = m; });
      var chain = [];
      var seen = {};
      var id = json.current_leaf_message_uuid;
      while (id && by[id] && !seen[id]) { seen[id] = 1; chain.push(by[id]); id = by[id].parent_message_uuid; }
      if (chain.length) branch = chain.reverse();
    }
    var messages = [];
    branch.forEach(function (m) {
      var role = m.sender === 'human' ? 'user' : m.sender === 'assistant' ? 'assistant' : null;
      if (!role) return;
      var text = claudeMessageText(m);
      if (text) messages.push({ role: role, content: text });
    });
    return {
      site: 'claude', siteLabel: 'Claude', source: 'api', url: url || '',
      title: (json.name && String(json.name).trim()) || firstLine(messages[0] && messages[0].content, 60) || 'Untitled conversation',
      created: toIso(json.created_at), model: typeof json.model === 'string' ? json.model : '',
      messages: messages
    };
  }

  /* ---------- Pro formats: Obsidian and Notion ---------- */

  function yamlStr(s) { return JSON.stringify(String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim()); }

  // Properties Obsidian reads as note metadata. Unknown values are left out, never guessed.
  function frontmatter(conv, exportedAt) {
    var model = conv.model || '';
    if (!model) conv.messages.forEach(function (m) { if (!model && m.model) model = m.model; });
    var lines = ['---', 'title: ' + yamlStr(conv.title), 'provider: ' + yamlStr(conv.siteLabel)];
    if (model) lines.push('model: ' + yamlStr(model));
    if (conv.created) lines.push('created: ' + conv.created.slice(0, 10));
    if (conv.url) lines.push('url: ' + yamlStr(conv.url));
    lines.push('exported: ' + (exportedAt || new Date().toISOString()).slice(0, 10));
    lines.push('tags:', '  - ai-chat', '  - ' + conv.site);
    lines.push('---');
    return lines.join('\n');
  }

  function formatObsidian(conv, exportedAt) {
    var body = conv.messages.map(function (m) { return '## ' + roleLabel(m.role) + '\n\n' + m.content; });
    return [frontmatter(conv, exportedAt)].concat(body).join('\n\n') + '\n';
  }

  // Notion has three heading levels and shows YAML as plain text, so message headings move under
  // the role heading (all become ###) and the details sit in one plain line. Code fences are untouched.
  function demoteHeadings(md) {
    var fence = null;
    return md.split('\n').map(function (line) {
      var f = line.match(/^\s*(`{3,}|~{3,})/);
      if (f) {
        if (!fence) fence = f[1];
        else if (f[1][0] === fence[0] && f[1].length >= fence.length && /^\s*[`~]+\s*$/.test(line)) fence = null;
        return line;
      }
      if (fence) return line;
      return line.replace(/^#{1,6}(?=\s)/, '###');
    }).join('\n');
  }

  function formatNotion(conv, exportedAt) {
    var model = conv.model || '';
    if (!model) conv.messages.forEach(function (m) { if (!model && m.model) model = m.model; });
    var info = [conv.siteLabel, model, conv.created ? conv.created.slice(0, 10) : '', conv.url].filter(Boolean).join(' - ');
    var body = conv.messages.map(function (m) { return '## ' + roleLabel(m.role) + '\n\n' + demoteHeadings(m.content); });
    return ['# ' + conv.title, info].concat(body).join('\n\n') + '\n';
  }

  /* ---------- Formatters ---------- */

  function roleLabel(role) { return role === 'user' ? 'User' : 'Assistant'; }

  function formatMarkdown(conv, exportedAt) {
    var head = '# ' + conv.title + '\n\n' +
      '*Source: ' + conv.siteLabel + (conv.url ? ' - ' + conv.url : '') + ' - exported ' + (exportedAt || new Date().toISOString()).slice(0, 10) + '*';
    var body = conv.messages.map(function (m) { return '## ' + roleLabel(m.role) + '\n\n' + m.content; });
    return [head].concat(body).join('\n\n') + '\n';
  }

  function markdownToPlain(md) {
    var inFence = false;
    return md.split('\n').map(function (line) {
      if (/^\s*(`{3,}|~{3,})/.test(line)) { inFence = !inFence; return null; }
      if (inFence) return '    ' + line;
      return line
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, '[Image: $1] $2')
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
        .replace(/(\*\*|__)(.+?)\1/g, '$2')
        .replace(/(^|[^*\w])\*(?!\s)(.+?)(?<!\s)\*(?![*\w])/g, '$1$2')
        .replace(/~~(.+?)~~/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/^\s*>\s?/, '    ');
    }).filter(function (l) { return l !== null; }).join('\n');
  }

  function formatText(conv, exportedAt) {
    var lines = [conv.title, new Array(Math.min(conv.title.length, 70) + 1).join('='),
      'Source: ' + conv.siteLabel + (conv.url ? ' - ' + conv.url : '') + ' - exported ' + (exportedAt || new Date().toISOString()).slice(0, 10), ''];
    conv.messages.forEach(function (m) {
      lines.push(roleLabel(m.role).toUpperCase() + ':', markdownToPlain(m.content), '');
    });
    return lines.join('\n');
  }

  function formatJson(conv, exportedAt) {
    return JSON.stringify({
      schema: 'ai-chat-exporter/1',
      title: conv.title, site: conv.site, url: conv.url,
      exportedAt: exportedAt || new Date().toISOString(),
      messages: conv.messages.map(function (m) {
        var o = { role: m.role, content: m.content };
        if (m.model) o.model = m.model;
        return o;
      })
    }, null, 2) + '\n';
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function inlineHtml(s) {
    var codes = [];
    s = s.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, function (m, f, c) { codes.push(c.trim()); return '\u0001' + (codes.length - 1) + '\u0001'; });
    s = esc(s);
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, function (m, alt, u) {
      return /^https?:/i.test(u) ? '<img alt="' + alt + '" src="' + u + '">' : '[Image: ' + alt + ']';
    });
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (m, t, u) {
      return /^(https?:|mailto:)/i.test(u) ? '<a href="' + u + '">' + t + '</a>' : t;
    });
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*\w])\*(?!\s)(.+?)(?<!\s)\*(?![*\w])/g, '$1<em>$2</em>')
      .replace(/~~(.+?)~~/g, '<del>$1</del>')
      .replace(/\n/g, '<br>');
    return s.replace(/\u0001(\d+)\u0001/g, function (m, i) { return '<code>' + esc(codes[+i]) + '</code>'; });
  }

  var LIST_RE = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
  var SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

  function splitRow(line) {
    var t = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    return t.split(/(?<!\\)\|/).map(function (c) { return c.trim().replace(/\\\|/g, '|'); });
  }

  function markdownToHtml(md) {
    var lines = String(md).replace(/\r\n/g, '\n').split('\n');
    var out = [];
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      var m;
      if (!line.trim()) { i++; continue; }
      if ((m = line.match(/^(\s*)(`{3,}|~{3,})\s*([^\s`]*)/))) {
        var ind = m[1].length;
        var buf = [];
        i++;
        while (i < lines.length && !new RegExp('^\\s*' + m[2][0] + '{' + m[2].length + ',}\\s*$').test(lines[i])) {
          buf.push(lines[i].slice(Math.min(ind, lines[i].length - lines[i].replace(/^\s+/, '').length)));
          i++;
        }
        i++;
        out.push('<pre>' + (m[3] ? '<div class="lang">' + esc(m[3]) + '</div>' : '') + '<code>' + esc(buf.join('\n')) + '</code></pre>');
        continue;
      }
      if (/^\s*\$\$/.test(line)) {
        var one = line.match(/^\s*\$\$(.+)\$\$\s*$/);
        if (one) { out.push('<div class="math">' + esc(one[1].trim()) + '</div>'); i++; continue; }
        var mb = [];
        i++;
        while (i < lines.length && !/^\s*\$\$\s*$/.test(lines[i])) mb.push(lines[i++]);
        i++;
        out.push('<div class="math">' + esc(mb.join('\n')) + '</div>');
        continue;
      }
      if ((m = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/))) {
        out.push('<h' + m[1].length + '>' + inlineHtml(m[2]) + '</h' + m[1].length + '>');
        i++; continue;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
      if (/^\s*>/.test(line)) {
        var q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''));
        out.push('<blockquote>' + markdownToHtml(q.join('\n')) + '</blockquote>');
        continue;
      }
      if (line.indexOf('|') >= 0 && i + 1 < lines.length && SEP_RE.test(lines[i + 1]) && lines[i + 1].indexOf('-') >= 0) {
        var head = splitRow(line);
        i += 2;
        var rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') >= 0) rows.push(splitRow(lines[i++]));
        out.push('<table><thead><tr>' + head.map(function (c) { return '<th>' + inlineHtml(c) + '</th>'; }).join('') + '</tr></thead><tbody>' +
          rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + inlineHtml(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>');
        continue;
      }
      if ((m = line.match(LIST_RE))) {
        var base = m[1].length;
        var ordered = /\d/.test(m[2]);
        var items = [];
        while (i < lines.length) {
          var lm = lines[i].match(LIST_RE);
          if (lm && lm[1].length === base && /\d/.test(lm[2]) === ordered) {
            var width = lm[1].length + lm[2].length + 1;
            var item = [lm[3]];
            i++;
            while (i < lines.length) {
              var l = lines[i];
              var lead = l.length - l.replace(/^\s+/, '').length;
              if (!l.trim()) {
                var nx = lines[i + 1];
                if (nx !== undefined && nx.trim() && (nx.length - nx.replace(/^\s+/, '').length) >= width) { item.push(''); i++; continue; }
                break;
              }
              if (lead >= width) { item.push(l.slice(width)); i++; continue; }
              break;
            }
            items.push(item.join('\n'));
          } else break;
        }
        var tag = ordered ? 'ol' : 'ul';
        out.push('<' + tag + '>' + items.map(function (it) {
          var h = markdownToHtml(it);
          if (it.indexOf('\n\n') < 0) h = h.replace(/^<p>([\s\S]*?)<\/p>/, '$1');
          return '<li>' + h + '</li>';
        }).join('') + '</' + tag + '>');
        continue;
      }
      var para = [];
      while (i < lines.length && lines[i].trim() && !/^\s*(`{3,}|~{3,}|#{1,6}\s|>|\$\$)/.test(lines[i]) &&
             !LIST_RE.test(lines[i]) && !/^\s*([-*_])(\s*\1){2,}\s*$/.test(lines[i])) {
        para.push(lines[i++]);
      }
      if (!para.length) { para.push(lines[i++]); }
      out.push('<p>' + inlineHtml(para.join('\n')) + '</p>');
    }
    return out.join('\n');
  }

  function formatPrintHtml(conv, exportedAt) {
    var body = '<header><h1>' + esc(conv.title) + '</h1><p class="meta">' + esc(conv.siteLabel) +
      ' conversation, exported ' + esc((exportedAt || new Date().toISOString()).slice(0, 10)) + '</p></header>' +
      conv.messages.map(function (m) {
        return '<section class="msg ' + m.role + '"><div class="role">' + roleLabel(m.role) + '</div>' + markdownToHtml(m.content) + '</section>';
      }).join('\n');
    return { title: conv.title, body: body };
  }

  // Name for one file inside a bulk zip: "2026-10-09 Title.md". Characters that break file systems or
  // Obsidian links are dropped; the caller makes names unique.
  function entryName(conv, ext) {
    var t = String(conv.title).replace(/[\\/:*?"<>|#^\[\]\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim() || 'Untitled';
    return (conv.created ? conv.created.slice(0, 10) + ' ' : '') + t + '.' + ext;
  }

  function fileName(conv, ext, exportedAt) {
    var slug = String(conv.title).toLowerCase().replace(/[^a-z0-9\u00c0-\uffff]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'conversation';
    return slug + '-' + (exportedAt || new Date().toISOString()).slice(0, 10).replace(/-/g, '') + '.' + ext;
  }

  /* ---------- Long chats: scroll to the top so the page loads older turns ---------- */

  // Gemini renders a long chat in pieces as you scroll up. This scrolls the chat to the top until no new
  // turns appear for `settle` rounds, or `maxMs` / `maxRounds` is hit, then puts the scroll position back.
  // opts: {sleep(ms)->Promise, stepMs, settle, maxMs, maxRounds, onProgress(count), now()}. Resolves {count, complete}.
  function findScroller(doc) {
    var sels = ['infinite-scroller', '#chat-history', '.chat-history', 'main'];
    var first = null;
    for (var i = 0; i < sels.length; i++) {
      var list = doc.querySelectorAll(sels[i]);
      for (var j = 0; j < list.length; j++) {
        if (!first) first = list[j];
        if (list[j].scrollHeight > list[j].clientHeight + 1) return list[j];
      }
    }
    return first;
  }

  function loadHistory(site, doc, opts) {
    opts = opts || {};
    var sleep = opts.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var now = opts.now || Date.now;
    var stepMs = opts.stepMs === undefined ? 450 : opts.stepMs;
    var settle = opts.settle || 3;
    var maxMs = opts.maxMs || 45000;
    var maxRounds = opts.maxRounds || 120;
    var sc = findScroller(doc);
    var count = function () { return site.messages(doc).length; };
    if (!sc) return Promise.resolve({ count: count(), complete: true });
    var startTop = sc.scrollTop;
    var wasAtBottom = sc.scrollHeight - sc.clientHeight - sc.scrollTop < 40;
    var t0 = now();
    var rounds = 0;
    var still = 0;
    var last = count();
    var lastHeight = sc.scrollHeight;
    function done(complete) {
      sc.scrollTop = wasAtBottom ? sc.scrollHeight : startTop;
      return { count: count(), complete: complete };
    }
    function step() {
      sc.scrollTop = 0;
      return sleep(stepMs).then(function () {
        rounds++;
        var c = count();
        if (opts.onProgress) opts.onProgress(c);
        // Grown content (more turns or a taller scroller) means older turns are still arriving.
        if (c === last && sc.scrollHeight === lastHeight && sc.scrollTop <= 1) still++; else still = 0;
        last = c;
        lastHeight = sc.scrollHeight;
        if (still >= settle) return done(true);
        if (now() - t0 > maxMs || rounds >= maxRounds) return done(false);
        return step();
      });
    }
    return step();
  }

  /* ---------- Upgrade prompt: shown only when a free user picks a Pro feature ---------- */

  var PRICE_YEAR = '$24';
  var PRICE_MONTH = '$3.99';
  var UPSELL_PRICE = t('upsellPrice', [PRICE_YEAR, PRICE_MONTH]);
  function upsellLine(format) {
    var f = /^bulk-/.test(format) ? 'bulk' : format;
    if (f === 'obsidian') return t('upsellObsidian');
    if (f === 'notion') return t('upsellNotion');
    if (f === 'bulk') return t('upsellBulk');
    return t('upsellDefault');
  }

  // Builds the prompt card with DOM calls only (no innerHTML). The caller styles the dg-up-* classes.
  // opts: {format, checkoutUrl, onKey(), onClose()}. "Not now" removes the card and calls onClose.
  function buildUpsell(doc, opts) {
    function el(tag, cls, text) {
      var e = doc.createElement(tag);
      e.className = cls;
      if (text) e.textContent = text;
      return e;
    }
    var card = el('div', 'dg-up');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Tidyleaf Pro');
    card.setAttribute('data-dg-upsell', opts.format || '');
    card.appendChild(el('div', 'dg-up-title', t('upsellTitle')));
    card.appendChild(el('p', 'dg-up-line', upsellLine(opts.format)));
    card.appendChild(el('p', 'dg-up-price', UPSELL_PRICE));
    var row = el('div', 'dg-up-actions');
    var buy = el('a', 'dg-up-buy', t('getPro'));
    buy.href = opts.checkoutUrl;
    buy.target = '_blank';
    buy.rel = 'noopener noreferrer';
    var key = el('button', 'dg-up-key', t('haveKey'));
    key.type = 'button';
    var close = el('button', 'dg-up-close', t('notNow'));
    close.type = 'button';
    row.appendChild(buy);
    row.appendChild(key);
    row.appendChild(close);
    card.appendChild(row);
    key.addEventListener('click', function () { if (opts.onKey) opts.onKey(); });
    function dismiss() {
      card.remove();
      if (opts.onClose) opts.onClose();
    }
    close.addEventListener('click', dismiss);
    // Escape dismisses it like "Not now", as a dialog should.
    card.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); dismiss(); }
    });
    return card;
  }

  return {
    t: t, applyI18n: applyI18n, formatMessage: formatMessage,
    upsellLine: upsellLine, buildUpsell: buildUpsell, UPSELL_PRICE: UPSELL_PRICE, PRICE_YEAR: PRICE_YEAR, PRICE_MONTH: PRICE_MONTH,
    SITES: SITES, siteForHost: siteForHost, toMarkdown: toMarkdown,
    messageFromElement: messageFromElement, parseDom: parseDom,
    parseChatGptApi: parseChatGptApi, parseClaudeApi: parseClaudeApi,
    formatMarkdown: formatMarkdown, formatObsidian: formatObsidian, formatNotion: formatNotion,
    frontmatter: frontmatter, entryName: entryName, formatText: formatText, formatJson: formatJson,
    formatPrintHtml: formatPrintHtml, markdownToHtml: markdownToHtml, markdownToPlain: markdownToPlain,
    fileName: fileName, loadHistory: loadHistory, findScroller: findScroller
  };
});
