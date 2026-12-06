/* Shared by the TV page and the phone page. */
(function () {
  'use strict';
  var F = window.Game = {};
  var B = window.Spicy;

  // Change these to rename the game everywhere.
  F.TITLE = 'SPICY BINGO';
  F.SUB = 'FOR CONSENTING ADULTS';
  // Shown small on the start screens. Goes up with every change; CHANGELOG.md says what each one was.
  F.VERSION = '1.2.0';

  F.$ = function (sel, root) { return (root || document).querySelector(sel); };
  F.esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  F.plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); };
  F.clock = function (ms) {
    var s = Math.max(0, Math.ceil(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60);
    s = s % 60; m = m % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (s < 10 ? '0' : '') + s;
  };
  F.num = function (n) { return String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); };

  F.store = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) { /* private mode */ } }
  };

  /* ---- live connection with automatic reconnect ---- */
  F.connect = function (opts) {
    var ws = null, timer = null, tries = 0, stopped = false;
    var myBuild = document.documentElement.getAttribute('data-build');
    function freshCheck() {
      if (!myBuild || !window.fetch) return;
      fetch('/version', { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : ''; }).then(function (v) {
        if (!/^[0-9a-f]{12}$/.test(v) || v === myBuild) return;
        var last = Number(F.store.get('sb.reloadAt', 0));
        if (Date.now() - last < 30000) return;
        F.store.set('sb.reloadAt', Date.now());
        try { sessionStorage.setItem('sb.auto', '1'); } catch (e) { /* private mode */ }
        location.reload();
      }).catch(function () { /* offline: try again next time */ });
    }
    function open() {
      timer = null;
      if (stopped) return;
      try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'); } catch (e) { return retry(); }
      var mine = ws;
      mine.onopen = function () {
        tries = 0; freshCheck();
        if (opts.onStatus) opts.onStatus(true);
        var h = opts.hello && opts.hello();
        if (h) mine.send(JSON.stringify(h));
      };
      mine.onmessage = function (e) { var m; try { m = JSON.parse(e.data); } catch (err) { return; } opts.onMessage(m); };
      mine.onclose = function () { if (ws !== mine) return; if (opts.onStatus) opts.onStatus(false); retry(); };
      mine.onerror = function () { try { mine.close(); } catch (e) { /* ignore */ } };
    }
    function retry() { if (stopped || timer) return; timer = setTimeout(open, Math.min(4000, 300 + 500 * tries++)); }
    var api = {
      send: function (m) { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(m)); return true; } return false; },
      stop: function () { stopped = true; if (timer) clearTimeout(timer); try { ws.close(); } catch (e) { /* ignore */ } }
    };
    open();
    setInterval(function () { api.send({ t: 'ping' }); }, 20000);
    setInterval(function () { try { fetch('/health').catch(function () {}); freshCheck(); } catch (e) { /* ignore */ } }, 4 * 60 * 1000);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && !stopped && (!ws || ws.readyState > 1)) { if (timer) { clearTimeout(timer); timer = null; } tries = 0; open(); }
    });
    return api;
  };

  F.stayAwake = function () {
    var lock = null;
    function ask() {
      if (!navigator.wakeLock || document.hidden) return;
      try {
        navigator.wakeLock.request('screen').then(function (l) {
          lock = l;
          // The browser lets go when the tab is hidden or the battery is low: ask again when we can.
          l.addEventListener('release', function () { lock = null; setTimeout(ask, 1000); });
        }).catch(function () {});
      } catch (e) { /* not allowed here */ }
    }
    ask();
    document.addEventListener('visibilitychange', function () { if (!document.hidden && !lock) ask(); });
    ['click', 'touchend', 'keydown'].forEach(function (ev) { document.addEventListener(ev, function () { if (!lock) ask(); }, { passive: true }); });
    setInterval(function () { if (!lock) ask(); }, 30000);
  };

  F.fit = function (el, min) {
    el.style.fontSize = '';
    var size = parseFloat(getComputedStyle(el).fontSize), floor = min || size * 0.45, guard = 0;
    while ((el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) && size > floor && guard++ < 60) {
      size -= Math.max(1, size * 0.05);
      el.style.fontSize = size + 'px';
    }
  };

  var calm = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  F.motionOK = function () { return !(calm && calm.matches); };
  F.anim = function (el, frames, opts) {
    if (!el || !el.animate || !F.motionOK()) return null;
    try { return el.animate(frames, opts); } catch (e) { return null; }
  };
  F.bump = function (el, scale) {
    return F.anim(el, [{ transform: 'scale(1)' }, { transform: 'scale(' + (scale || 1.2) + ')', offset: 0.4 }, { transform: 'scale(1)' }], { duration: 380, easing: 'cubic-bezier(.3, 1.3, .5, 1)' });
  };
  F.shake = function (el) {
    return F.anim(el, [0, -6, 12, -18, 18, -14, 12, -8, 4, 0].map(function (x) { return { transform: 'translateX(' + x + 'px)' }; }), { duration: 480, easing: 'ease-out' });
  };

  /* ---- redraw a block of HTML without throwing away what is already on screen ---- */
  function keyOf(n) { return n.nodeType === 1 ? (n.getAttribute('data-key') || n.id || null) : null; }
  function morphKids(from, to) {
    var want = {}, cur = from.firstChild, next = to.firstChild, n, k, hit, c, clear;
    function id(x) { var kk = keyOf(x); return kk ? x.nodeName + '|' + kk : null; }
    function drop(x) { if (x === cur) cur = cur.nextSibling; from.removeChild(x); }
    for (n = to.firstChild; n; n = n.nextSibling) if (id(n)) want[id(n)] = 1;
    while (next) {
      n = next; next = next.nextSibling;
      while (cur && id(cur) && !want[id(cur)]) drop(cur);
      k = id(n); hit = null;
      for (c = cur; c; c = c.nextSibling) if (k ? id(c) === k : (!id(c) && c.nodeName === n.nodeName)) { hit = c; break; }
      if (hit && hit !== cur) {
        clear = true;
        for (c = cur; c !== hit; c = c.nextSibling) if (id(c) && want[id(c)]) { clear = false; break; }
        if (clear) while (cur !== hit) drop(cur);
      }
      if (hit) { if (hit === cur) cur = cur.nextSibling; else from.insertBefore(hit, cur); morphNode(hit, n); }
      else from.insertBefore(n, cur);
    }
    while (cur) drop(cur);
  }
  function morphNode(a, b) {
    if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
    var i, at, name;
    for (i = a.attributes.length - 1; i >= 0; i--) { name = a.attributes[i].name; if (!b.hasAttribute(name) && name.indexOf('data-fx-') !== 0) a.removeAttribute(name); }
    for (i = 0; i < b.attributes.length; i++) { at = b.attributes[i]; if (a.getAttribute(at.name) !== at.value) a.setAttribute(at.name, at.value); }
    if (a.nodeName === 'INPUT' || a.nodeName === 'TEXTAREA' || a.nodeName === 'SELECT') {
      if (document.activeElement !== a) { var v = b.getAttribute('value') || ''; if (a.value !== v) a.value = v; }
      return;
    }
    if (a.hasAttribute('data-live') || a.hasAttribute('data-static')) return;
    morphKids(a, b);
  }
  F.morph = function (root, html) { var t = document.createElement('template'); t.innerHTML = html; morphKids(root, t.content); };

  F.pressFx = function () {
    var held = null, t0 = 0;
    function release() { var b = held; held = null; if (b) setTimeout(function () { b.removeAttribute('data-fx-press'); }, Math.max(0, 110 - (performance.now() - t0))); }
    document.addEventListener('pointerdown', function (e) {
      var b = e.target.closest ? e.target.closest('button, a.tvbtn, a.link, .tap') : null;
      if (!b || b.disabled) return;
      if (held && held !== b) held.removeAttribute('data-fx-press');
      held = b; t0 = performance.now();
      b.setAttribute('data-fx-press', '');
    }, { passive: true });
    ['pointerup', 'pointercancel', 'blur'].forEach(function (ev) { addEventListener(ev, release, { passive: true }); });
    document.addEventListener('touchstart', function () {}, { passive: true });
  };

  /* ---- dialogs styled like the game ---- */
  F.dialog = function (o) {
    return new Promise(function (resolve) {
      var back = document.createElement('div');
      back.className = 'dlg-back';
      var h = '<div class="dlg" role="dialog">' + (o.title ? '<h2>' + F.esc(o.title) + '</h2>' : '') + (o.text ? '<p>' + F.esc(o.text) + '</p>' : '') + (o.html || '');
      if (o.input) h += '<input class="dlg-in" maxlength="' + (o.input.maxlength || 40) + '" placeholder="' + F.esc(o.input.placeholder || '') + '" value="' + F.esc(o.input.value || '') + '">';
      if (o.textarea) h += '<textarea class="dlg-in dlg-ta" rows="' + (o.textarea.rows || 10) + '" placeholder="' + F.esc(o.textarea.placeholder || '') + '">' + F.esc(o.textarea.value || '') + '</textarea>';
      h += '<div class="dlg-row">' + (o.buttons || [{ label: 'OK', kind: 'pri', value: true }]).map(function (b, i) { return '<button class="dlg-btn ' + (b.kind || '') + '" data-i="' + i + '">' + F.esc(b.label) + '</button>'; }).join('') + '</div></div>';
      back.innerHTML = h;
      document.body.appendChild(back);
      var inp = back.querySelector('.dlg-in'), ta = back.querySelector('.dlg-ta');
      function done(v) { back.classList.add('out'); setTimeout(function () { back.remove(); }, 180); resolve(v); }
      back.addEventListener('click', function (e) {
        var b = e.target.closest('.dlg-btn');
        if (b && o.read) { var bt0 = (o.buttons || [{ value: true }])[Number(b.getAttribute('data-i'))]; done({ value: bt0.value, form: o.read(back) }); }
        else if (b) { var bt = (o.buttons || [{ value: true }])[Number(b.getAttribute('data-i'))]; done(inp ? { value: bt.value, text: ta ? ta.value : inp.value, name: ta && back.querySelector('.dlg-name') ? back.querySelector('.dlg-name').value : undefined } : bt.value); }
        else if (e.target === back && !o.input && !o.textarea && !o.read) done(o.cancel === undefined ? false : o.cancel);
      });
      if (o.read) inp = null;
      if (inp && !ta) { setTimeout(function () { inp.focus(); inp.select(); }, 60); inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { var pri = (o.buttons || []).findIndex(function (b) { return b.kind === 'pri'; }); done({ value: pri >= 0 ? o.buttons[pri].value : true, text: inp.value }); } }); }
      if (ta) setTimeout(function () { ta.focus(); }, 60);
      addEventListener('keydown', function esc(e) { if (e.key === 'Escape' && back.parentNode) { done(o.cancel === undefined ? false : o.cancel); removeEventListener('keydown', esc); } });
    });
  };
  F.confirm = function (title, text, okLabel, danger) {
    return F.dialog({ title: title, text: text, buttons: [{ label: okLabel || 'OK', kind: danger ? 'red' : 'pri', value: true }, { label: 'Cancel', kind: 'ghost', value: false }] });
  };

  /* ---- sound effects, synthesized so there are no audio files to load ---- */
  F.sfx = (function () {
    var ctx = null, muted = false, master = null;
    function ac() {
      if (!ctx) {
        var C = window.AudioContext || window.webkitAudioContext;
        if (C) { ctx = new C(); master = ctx.createGain(); master.gain.value = muted ? 0 : 1; master.connect(ctx.destination); }
      }
      if (ctx && ctx.state === 'suspended') ctx.resume();
      return ctx;
    }
    function tone(o) {
      var c = ac(); if (!c || muted) return;
      var t = c.currentTime + (o.t || 0), d = o.d || 0.3;
      var osc = c.createOscillator(), g = c.createGain();
      osc.type = o.type || 'sine';
      osc.frequency.setValueAtTime(o.f, t);
      if (o.f2) osc.frequency.exponentialRampToValueAtTime(o.f2, t + d);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(o.g || 0.3, t + (o.a || 0.012));
      if (o.hold) g.gain.setValueAtTime(o.g || 0.3, t + d - 0.06);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      osc.connect(g); g.connect(master);
      osc.start(t); osc.stop(t + d + 0.05);
    }
    function noise(t, d, g, freq, q) {
      var c = ac(); if (!c || muted) return;
      var n = Math.floor(c.sampleRate * d), buf = c.createBuffer(1, n, c.sampleRate), data = buf.getChannelData(0);
      for (var i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n);
      var src = c.createBufferSource(), f = c.createBiquadFilter(), gn = c.createGain();
      src.buffer = buf; f.type = 'bandpass'; f.frequency.value = freq || 2500; f.Q.value = q || 1.2;
      gn.gain.value = g;
      src.connect(f); f.connect(gn); gn.connect(master);
      src.start(c.currentTime + (t || 0));
    }
    function bell(f, t, g) { tone({ f: f, t: t, d: 1.0, g: g }); tone({ f: f * 2, t: t, d: 0.6, g: g * 0.35 }); tone({ f: f * 3.01, t: t, d: 0.3, g: g * 0.15 }); }
    return {
      unlock: ac, ctx: ac,
      mute: function (v) { muted = v; if (master) master.gain.setTargetAtTime(v ? 0 : 1, ctx.currentTime, 0.03); },
      isMuted: function () { return muted; },
      tick: function () { tone({ f: 1000, type: 'square', d: 0.04, g: 0.08 }); },
      join: function () { tone({ f: 660, d: 0.09, g: 0.14 }); tone({ f: 990, t: 0.08, d: 0.2, g: 0.14 }); },
      ping: function () { tone({ f: 1760, type: 'sine', d: 0.1, g: 0.14 }); tone({ f: 2349, type: 'sine', t: 0.1, d: 0.25, g: 0.12 }); },
      tap: function () { tone({ f: 880, type: 'triangle', d: 0.06, g: 0.1 }); },
      // A kiss lands on the card: a soft smack.
      kiss: function () { noise(0, 0.05, 0.45, 1400, 1.2); tone({ f: 620, f2: 940, type: 'sine', t: 0.02, d: 0.12, g: 0.12 }); },
      // The bottle spins: a whirr that slows to a stop.
      spin: function () { for (var i = 0; i < 16; i++) noise(i * (0.05 + i * 0.006), 0.04, 0.25, 900 + i * 40, 2); tone({ f: 1320, type: 'sine', t: 1.5, d: 0.3, g: 0.1 }); },
      // A square is called: a low, warm chord.
      call: function () { [220, 277, 330].forEach(function (f, i) { tone({ f: f, type: 'triangle', t: i * 0.04, d: 0.9, g: 0.09 }); }); tone({ f: 880, type: 'sine', t: 0.12, d: 0.5, g: 0.05 }); },
      cool: function () { [1568, 1319, 1047].forEach(function (f, i) { tone({ f: f, type: 'sine', t: i * 0.09, d: 0.4, g: 0.06 }); }); },
      // The cage turns: a rattle of balls.
      rattle: function () { for (var i = 0; i < 9; i++) noise(i * 0.07 + Math.random() * 0.02, 0.05, 0.35, 1800 + Math.random() * 1400, 2); },
      // A ball drops into the tray and the caller reads it.
      ball: function () { noise(0, 0.06, 0.6, 2600, 1.5); tone({ f: 1320, f2: 880, type: 'sine', t: 0.02, d: 0.16, g: 0.14 }); tone({ f: 660, type: 'triangle', t: 0.12, d: 0.22, g: 0.1 }); },
      // A dauber hits the card: a soft wet thump.
      daub: function () { noise(0, 0.05, 0.5, 700, 0.8); tone({ f: 420, f2: 180, type: 'sine', d: 0.09, g: 0.16 }); },
      nope: function () { tone({ f: 220, f2: 160, type: 'square', d: 0.12, g: 0.07 }); },
      // Somebody shouts BINGO: a drum roll builds while the card is checked.
      drumroll: function (secs) { var n = Math.floor((secs || 3) * 14); for (var i = 0; i < n; i++) noise(i / 14, 0.04, 0.35 + 0.4 * i / n, 260 + 60 * (i % 2), 0.9); },
      // The bingo is good: a marquee fanfare.
      bingo: function () {
        [523, 659, 784, 1047, 784, 1047, 1319].forEach(function (f, i) { tone({ f: f, type: 'triangle', t: i * 0.11, d: i === 6 ? 1.4 : 0.14, g: 0.22 }); });
        [262, 330, 392].forEach(function (f) { tone({ f: f, type: 'sawtooth', t: 0.66, d: 1.6, g: 0.05 }); });
        bell(2093, 0.8, 0.12); bell(2637, 1.0, 0.08);
      },
      // The bingo is bad: the hall groans.
      buzzer: function () { tone({ f: 120, type: 'square', d: 0.55, g: 0.16, hold: true }); tone({ f: 113, type: 'square', d: 0.55, g: 0.12, hold: true }); tone({ f: 60, type: 'sawtooth', t: 0.05, d: 0.5, g: 0.1, hold: true }); },
      share: function () { [659, 784, 988].forEach(function (f, i) { tone({ f: f, type: 'triangle', t: i * 0.09, d: 0.3, g: 0.14 }); }); },
      round: function () { [392, 523, 659].forEach(function (f, i) { tone({ f: f, type: 'triangle', t: i * 0.1, d: i === 2 ? 0.6 : 0.14, g: 0.16 }); }); },
      close: function () { tone({ f: 988, type: 'sine', d: 0.08, g: 0.1 }); tone({ f: 1319, type: 'sine', t: 0.09, d: 0.3, g: 0.1 }); },
      champion: function () {
        [523, 659, 784, 1047, 784, 1047, 1319, 1568].forEach(function (f, i) { tone({ f: f, type: 'triangle', t: i * 0.14, d: i === 7 ? 2.0 : 0.2, g: 0.2 }); });
        [262, 330, 392, 523].forEach(function (f) { tone({ f: f, type: 'sawtooth', t: 1.1, d: 2.2, g: 0.05 }); });
        bell(2093, 1.2, 0.12); bell(2637, 1.5, 0.08);
      },
      sad: function () { [392, 370, 349, 311].forEach(function (f, i) { tone({ f: f, type: 'triangle', t: i * 0.22, d: i === 3 ? 1.0 : 0.24, g: 0.1 }); }); },
      intro: function () { [[523, 0], [659, 0.18], [784, 0.36], [1047, 0.54]].forEach(function (n) { tone({ f: n[0], type: 'triangle', t: n[1], d: n[1] === 0.54 ? 1.2 : 0.2, g: 0.14 }); }); bell(2093, 0.7, 0.08); },
      pause: function () { tone({ f: 660, type: 'sine', d: 0.1, g: 0.1 }); tone({ f: 440, type: 'sine', t: 0.12, d: 0.25, g: 0.1 }); }
    };
  })();

  /* ---- the caller's voice (the TV only; needs nothing but the browser) ---- */
  F.voice = (function () {
    var on = true, ready = false, voice = null;
    function pickVoice() {
      if (!window.speechSynthesis) return;
      var vs = speechSynthesis.getVoices();
      if (!vs.length) return;
      var en = vs.filter(function (v) { return /^en/i.test(v.lang); });
      var pref = ['Google US English', 'Samantha', 'Microsoft Aria', 'Microsoft Zira', 'Daniel', 'Karen', 'Moira'];
      for (var i = 0; i < pref.length; i++) { var hit = en.filter(function (v) { return v.name.indexOf(pref[i]) >= 0; })[0]; if (hit) { voice = hit; break; } }
      if (!voice) voice = en[0] || vs[0];
      ready = true;
    }
    if (window.speechSynthesis) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
    return {
      ok: function () { return !!window.speechSynthesis; },
      set: function (v) { on = v; if (!v && window.speechSynthesis) speechSynthesis.cancel(); },
      isOn: function () { return on; },
      say: function (text, rate) {
        if (!on || !window.speechSynthesis) return;
        try {
          if (!ready) pickVoice();
          speechSynthesis.cancel();
          var u = new SpeechSynthesisUtterance(text);
          if (voice) u.voice = voice;
          u.rate = rate || 0.92; u.pitch = 1.0; u.volume = 1;
          speechSynthesis.speak(u);
        } catch (e) { /* no voice here */ }
      }
    };
  })();
  /* ---- pictures ---- */
  F.emo = function (e) { return '<span class="emo">' + F.esc(e || '❓') + '</span>'; };
  // A player as a coloured medallion with their face.
  F.med = function (p, cls) {
    var c = B.PALETTE[(p && p.color) || 0] || B.PALETTE[0];
    return '<span class="med' + (cls ? ' ' + cls : '') + '" style="--c1:' + c.c1 + ';--c2:' + c.c2 + '">' + F.emo(p ? p.face : '🙂') + '</span>';
  };
  F.colorOf = function (p) { return B.PALETTE[(p && p.color) || 0] || B.PALETTE[0]; };
  // A little 5×5 picture of a pattern.
  F.patternPic = function (pattern, cls) {
    var on = {}; (pattern.demo || []).forEach(function (s) { on[s] = 1; });
    var h = '';
    for (var s = 0; s < 25; s++) h += '<i class="' + (on[s] ? 'on' : '') + (s === 12 ? ' free' : '') + '"></i>';
    return '<span class="pat' + (cls ? ' ' + cls : '') + '">' + h + '</span>';
  };

  // The game's mark: a pair of lips on a glossy dauber.
  var logoN = 0;
  F.logo = function () {
    var k = ++logoN;
    return '<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"><defs><radialGradient id="sbg' + k + '" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#ff7a9c"/><stop offset=".55" stop-color="#e0103f"/><stop offset="1" stop-color="#5a0218"/></radialGradient><radialGradient id="sbh' + k + '" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff" stop-opacity=".9"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><circle cx="50" cy="50" r="47" fill="url(#sbg' + k + ')"/><path d="M22 52c8-12 18-16 22-13 3 2 4 2 6 2s3 0 6-2c4-3 14 1 22 13-8 2-14 3-28 3S30 54 22 52z" fill="#fff3f0"/><path d="M22 52c12 3 22 3 28 3s16 0 28-3c-6 13-18 20-28 20S28 65 22 52z" fill="#ffd9de"/><path d="M26 53c10 2 18 2.5 24 2.5S64 55 74 53" stroke="#8a0624" stroke-width="2.4" fill="none" stroke-linecap="round"/><ellipse cx="33" cy="25" rx="15" ry="8" fill="url(#sbh' + k + ')" transform="rotate(-30 33 25)"/></svg>';
  };
  F.LOGO = F.logo();

  F.heatChip = function (h, cls) {
    var H = B.HEATS[h];
    return H ? '<span class="heat h' + h + (cls ? ' ' + cls : '') + '">' + H.emoji + ' ' + F.esc(H.name) + '</span>' : '';
  };
  F.band = function (b) {
    if (!b) return '';
    return b.lo === b.hi ? F.heatChip(b.hi) : F.heatChip(b.lo) + '<span class="to">→</span>' + F.heatChip(b.hi);
  };
  // A card: 5×5 squares, each a confession (I have…) or a thing to do (DO IT), daubed with a kiss.
  F.card = function (g, pid, opts) {
    opts = opts || {};
    var me = g.players[pid];
    if (!me || !me.card.length) return '';
    var way = {}; (opts.way || []).forEach(function (s) { way[s] = 1; });
    var now = g.call ? g.call.sid : null, h = '';
    for (var s = 0; s < 25; s++) {
      var sid = me.card[s];
      if (s === B.FREE) { h += '<div class="sq free on' + (way[s] ? ' way' : '') + '" data-key="s' + s + '"><span class="kiss">💋</span><b>FREE KISS</b></div>'; continue; }
      var q = g.squares[sid] || { card: '?', kind: 'c', heat: 1 };
      var cls = 'sq ' + (q.kind === 'c' ? 'conf' : 'act') + ' h' + q.heat + (me.marks[s] ? ' on' : '') + (me.cooled && me.cooled[s] ? ' cooled' : '') + (sid === now ? ' now' : '') + (way[s] ? ' way' : '');
      h += '<div class="' + cls + '" data-key="s' + s + '"><i>' + (q.kind === 'c' ? 'I HAVE…' : 'DO IT') + '</i><b' + (q.card.length > 38 ? ' class="xl"' : q.card.length > 26 ? ' class="l"' : '') + '>' + F.esc(q.card) + '</b>' + (me.marks[s] ? '<span class="kiss">' + (me.cooled && me.cooled[s] ? '🧊' : '💋') + '</span>' : '') + '</div>';
    }
    return '<div class="scard' + (opts.cls ? ' ' + opts.cls : '') + '">' + h + '</div>';
  };
  // Who a task is for, as words: "ALEX", "ALEX & SAM".
  F.names = function (st, ids) {
    return ids.map(function (id) { var p = st.players.find(function (x) { return x.id === id; }); return p ? p.name : '?'; }).join(' & ');
  };
  F.player = function (st, id) { return st.players.find(function (x) { return x.id === id; }) || null; };
  /* ---- the moment: the called square and what everyone who has it does about it ---- */
  function isLocal(st, id) { var p = F.player(st, id); return !!(p && p.local); }
  F.mayAnswer = function (st, viewer, t) {
    if (viewer === 'screen') return t.pids.concat(t.with ? [t.with] : []).some(function (id) { return isLocal(st, id); });
    if (t.kind === 'c' && t.state === 'ask') return t.pids.indexOf(viewer) >= 0;
    return t.pids.indexOf(viewer) >= 0 || t.with === viewer;
  };
  function who(st, ids) {
    return ids.map(function (id) { var p = F.player(st, id); return F.med(p) + '<span>' + F.esc(p ? p.name : '?') + '</span>'; }).join('<span class="with">&amp;</span>');
  }
  // A task's countdown: one shared clock that every screen shows once someone starts it.
  function timer(st, q, t, key, may) {
    if (!q || !q.secs) return '';
    if (t.timer) {
      var left = t.timer.left, secs = t.timer.secs, gone = secs * 1000 - left;
      return '<div class="tclock" data-key="tc' + key + '-' + (st.game.resumes || 0) + '" data-live data-end="' + (Date.now() + left) + '"><b>' + F.clock(left) + '</b><div class="timer"><i style="animation: drain ' + secs + 's linear forwards; animation-delay: -' + (gone / 1000) + 's"></i></div></div>';
    }
    return may ? '<div class="row"><button class="btn ghost sm" data-ans="timer" data-task="' + t.n + '">⏱ Start the ' + q.secs + ' s timer</button></div>' : '<div class="state">⏱ ' + q.secs + ' S TIMER</div>';
  }
  // Timers tick down on every screen; at zero they chime (if the room wants a chime) and buzz.
  F.chimeOn = true;
  setInterval(function () {
    if (document.body.classList.contains('paused')) return;
    var now = Date.now();
    document.querySelectorAll('[data-end]').forEach(function (el) {
      var left = Number(el.getAttribute('data-end')) - now, b = el.querySelector('b');
      if (left > 0) { if (b) b.textContent = F.clock(left); return; }
      if (el.hasAttribute('data-rang')) return;
      el.setAttribute('data-rang', '');
      if (b) b.textContent = 'TIME!';
      el.classList.add('rang');
      if (F.chimeOn && !F.calm.on) { F.sfx.ping(); setTimeout(F.sfx.ping, 350); F.buzz([120, 80, 120]); }
    });
  }, 250);
  F.buzz = function (p) { if (!F.calm.on && navigator.vibrate) navigator.vibrate(p); };
  F.taskView = function (st, viewer, t) {
    var g = st.game, sq = g.squares[t.sid] || {}, may = F.mayAnswer(st, viewer, t), fin = t.state === 'have' || t.state === 'done' || t.state === 'pass';
    var mine = viewer !== 'screen' && (t.pids.indexOf(viewer) >= 0 || t.with === viewer);
    var key = g.call.n + '-' + t.n;
    var h = '<div class="task' + (mine && !fin ? ' mine' : '') + (fin ? ' fin' : '') + '" data-key="t' + key + '"><div class="who">' + who(st, t.pids);
    if (t.with && t.pids.indexOf(t.with) < 0 && (t.kind === 'a' || t.state === 'dare' || (t.state === 'done' && t.dare))) {
      var w = F.player(st, t.with);
      h += '<span class="with">' + (t.spun ? '<span class="bottle">🍾</span>' : '') + ' with</span>' + F.med(w) + '<span>' + F.esc(w ? w.name : '?') + '</span>';
    }
    h += '</div>';
    if (t.kind === 'c' && t.state === 'ask') {
      h += '<div class="say">“' + F.esc(sq.say) + '…”</div>';
      if (may) h += '<div class="row"><button class="btn gold" data-ans="have" data-task="' + t.n + '">I have 💋</button><button class="btn" data-ans="dare" data-task="' + t.n + '">Never. Dare me</button><button class="btn ghost" data-ans="pass" data-task="' + t.n + '">Pass</button></div>';
      else h += '<div class="state">' + F.esc(F.names(st, t.pids)) + ' IS DECIDING…</div>';
    } else if (t.state === 'dare' || t.state === 'act') {
      var q = t.state === 'dare' ? (g.squares[t.dare] || {}) : sq;
      if (t.state === 'dare') h += '<div class="do"><b>Never? Then a dare: ' + F.esc(q.card) + '.</b> ' + F.esc(q.todo) + '</div>';
      else h += '<div class="do">' + F.esc(q.todo) + '</div>';
      h += timer(st, q, t, key, may);
      if (may) h += '<div class="row"><button class="btn gold" data-ans="done" data-task="' + t.n + '">Done 💋</button><button class="btn ghost" data-ans="pass" data-task="' + t.n + '">Pass</button></div>';
      else h += '<div class="state">IN PROGRESS…</div>';
    } else if (t.state === 'have') h += '<div class="say">“' + F.esc(sq.say) + '.”</div><div class="state ok">OWNED UP 💋 DAUBED</div>';
    else if (t.state === 'done') h += '<div class="state ok">DONE 💋 DAUBED</div>';
    else h += '<div class="state">PASSED, NO QUESTIONS ASKED</div>';
    return h + '</div>';
  };
  F.moment = function (st, viewer) {
    var g = st.game, c = g.call;
    if (!c) return '';
    var sq = g.squares[c.sid] || {};
    var h = '<div class="called" data-key="call' + c.n + '"><div class="kind">' + (sq.kind === 'c' ? 'CONFESSION' : 'DO IT TOGETHER') + '</div><div class="txt">' + F.esc(sq.card) + '</div>' +
      (sq.kind === 'a' ? '<div class="todo">' + F.esc(sq.todo) + '</div>' : '') +
      '<div class="meta">' + F.heatChip(sq.heat) + '<span class="num">SQUARE ' + c.n + ' · ' + g.left + ' LEFT</span></div></div>';
    if (!c.tasks.length) h += '<div class="nobody" data-key="nb' + c.n + '"><b>Nobody has this one.</b> Not on anyone’s card, so it’s a free pass.' + F.clockBar(g, 'Next square coming up') + '</div>';
    else {
      h += '<div class="tasks">' + c.tasks.map(function (t) { return F.taskView(st, viewer, t); }).join('') + '</div>';
      if (c.done && g.clock) h += '<div class="nobody">' + F.clockBar(g, 'Next square coming up') + '</div>';
    }
    return h;
  };
  // A bar that runs down to whatever happens next on its own, with a word on what that is.
  F.clockBar = function (g, label) {
    if (!g || !g.clock) return '';
    var secs = g.clock.left / 1000;
    return '<div class="clock" data-key="clk' + g.clock.what + (g.call ? g.call.n : '') + '-' + g.ri + '" data-live>' + (label ? '<span>' + F.esc(label) + '</span>' : '') + '<div class="clockbar"><i style="animation: drain ' + secs + 's linear forwards"></i></div></div>';
  };
  F.prizeView = function (st, viewer) {
    var g = st.game, b = g.bingo;
    if (!b) return '';
    var h = '';
    b.winners.forEach(function (id) {
      var z = b.prizes[id], p = F.player(st, id), from = F.player(st, z.from);
      var mayPick = viewer === id || (viewer === 'screen' && p && p.local);
      var mayDone = mayPick || viewer === z.from || (viewer === 'screen' && from && from.local);
      h += '<div class="task' + (viewer === id || viewer === z.from ? ' mine' : '') + '" data-key="pz' + id + '"><div class="who">' + F.med(p) + '<span>' + F.esc(p ? p.name : '?') + ' picks a prize</span></div>';
      h += '<div class="prizes">' + z.choices.map(function (c) {
        var on = z.pick && z.pick.id === c.id;
        return '<button class="prize' + (on ? ' picked' : '') + '" ' + (mayPick && !z.pick ? 'data-prize="' + c.id + '" data-pid="' + id + '"' : 'disabled') + '>' + F.esc(c.text) + '</button>';
      }).join('') + '</div>';
      if (z.pick) {
        h += '<div class="do"><b>' + F.esc(from ? from.name : '?') + '</b> delivers.</div>';
        if (z.done) h += '<div class="state ok">DELIVERED 💋</div>';
        else if (mayDone) h += '<div class="row"><button class="btn gold" data-prizedone="' + id + '">Delivered 💋</button></div>';
      } else if (!mayPick) h += '<div class="state">CHOOSING…</div>';
      h += '</div>';
    });
    return h;
  };
  // The buttons above, wired to a send function. Timers run on the device that started them.
  F.wire = function (root, send) {
    root.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b || b.disabled) return;
      if (b.hasAttribute('data-ans')) { send({ t: 'answer', task: Number(b.getAttribute('data-task')), a: b.getAttribute('data-ans') }); F.sfx.tap(); }
      else if (b.hasAttribute('data-prize')) { send({ t: 'prize', pid: b.getAttribute('data-pid'), prize: Number(b.getAttribute('data-prize')) }); F.sfx.tap(); }
      else if (b.hasAttribute('data-prizedone')) { send({ t: 'prizeDone', pid: b.getAttribute('data-prizedone') }); F.sfx.kiss(); }

    });
  };
  F.floatText = function (text) {
    if (!F.motionOK()) return;
    var d = document.createElement('div'); d.className = 'float'; d.textContent = text; document.body.appendChild(d);
    setTimeout(function () { d.remove(); }, 1600);
  };

  /* ---- pause: one layer over everything, on every screen, until anyone carries on ---- */
  F.pauseLayer = function (on, send) {
    document.body.classList.toggle('paused', !!on);
    var el = document.getElementById('pauseLayer');
    if (!on) { if (el) el.remove(); return; }
    if (el) return;
    el = document.createElement('div');
    el.id = 'pauseLayer';
    el.innerHTML = '<div class="pl"><div class="kicker">TAKING A BREATHER</div><div class="pbig">Paused</div><p>The game waits for you: no squares, no clocks. Anyone can carry on.</p><button class="btn gold" id="resumeBtn">Carry on ▶</button></div>';
    el.addEventListener('click', function (e) { if (e.target.closest('#resumeBtn')) { send({ t: 'pause', on: false }); F.sfx.tap(); } });
    document.body.appendChild(el);
  };

  /* ---- calm mode: one tap and the screen looks like something else entirely ---- */
  F.calm = { on: false };
  F.calm.toggle = function (kind) {
    var el = document.getElementById('calmLayer'), meta = document.querySelector('meta[name="theme-color"]');
    if (F.calm.on) {
      F.calm.on = false;
      if (el) el.remove();
      document.title = F.calm.title; if (meta) meta.setAttribute('content', F.calm.theme);
      F.sfx.mute(F.calm.wasMuted);
      document.body.classList.remove('calm');
      return;
    }
    F.calm.on = true;
    F.calm.title = document.title; F.calm.theme = meta ? meta.getAttribute('content') : '';
    F.calm.wasMuted = F.sfx.isMuted(); F.sfx.mute(true);
    document.body.classList.add('calm');
    el = document.createElement('div');
    el.id = 'calmLayer';
    var d = new Date();
    if (kind === 'tv') {
      document.title = 'Home';
      el.className = 'calm-tv';
      el.innerHTML = '<div class="ct-time" data-calmclock></div><div class="ct-date">' + d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) + '</div>';
      var tick = function () { var c = el.querySelector('[data-calmclock]'); if (!c) return; c.textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); setTimeout(tick, 5000); };
      setTimeout(tick, 0);
    } else {
      document.title = 'Notes'; if (meta) meta.setAttribute('content', '#f7f7f5');
      el.className = 'calm-notes';
      el.innerHTML = '<div class="cn-bar"><span>‹ Notes</span><button type="button" id="calmDone">Done</button></div><h1>Weekend</h1><div class="cn-date">' + d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }) + '</div>' +
        '<ul><li>Pick up dry cleaning</li><li>Milk, eggs, coffee</li><li>Call about the car</li><li>Birthday card for Mum</li><li>Water the plants</li><li>Book a table for Saturday</li></ul>';
    }
    el.addEventListener('click', function (e) { if (kind === 'tv' || e.target.closest('#calmDone')) F.calm.toggle(kind); });
    document.body.appendChild(el);
  };

  /* ---- limits and the players' own squares, shared by both pages ---- */
  F.limitChips = function (st, mine) {
    return '<div class="chips lim">' + (st.topics || []).map(function (t) {
      var on = mine.indexOf(t.id) >= 0;
      return '<button class="chip' + (on ? ' on' : '') + '" data-limit="' + t.id + '">' + (on ? '🚫 ' : '') + F.esc(t.name) + '</button>';
    }).join('') + '</div>';
  };
  F.customDialog = function (top) {
    var heats = [1, 2, 3, 4].map(function (n) { return '<button class="chip' + (n === Math.min(top || 1, 2) ? ' on' : '') + '" data-v="' + n + '">' + B.HEATS[n].emoji + ' ' + B.HEATS[n].name + '</button>'; }).join('');
    var html = '<div class="cf" data-kind="c">' +
      '<div class="chips" data-group="kind"><button class="chip on" data-v="c">I have…</button><button class="chip" data-v="a">Do it together</button><button class="chip" data-v="d">A dare</button></div>' +
      '<label class="cf-l">HOW HOT</label><div class="chips" data-group="heat">' + heats + '</div>' +
      '<label class="cf-l cf-cl">ON THE SQUARE</label><input class="dlg-in cf-card" maxlength="60" placeholder="e.g. Made out in a lift">' +
      '<label class="cf-l cf-tl">WHAT TO DO</label><textarea class="dlg-in cf-todo" maxlength="140" rows="3" placeholder="e.g. Kiss your partner against the nearest wall."></textarea>' +
      '<div class="cf-sl"><label class="cf-l">TIMER</label><div class="chips" data-group="secs"><button class="chip on" data-v="0">None</button><button class="chip" data-v="30">30 s</button><button class="chip" data-v="60">60 s</button><button class="chip" data-v="90">90 s</button></div></div>' +
      '<p class="cf-n">Nobody sees who wrote it. Confessions read as “I have…”, so write them as something you’ve done.</p></div>';
    return F.dialog({
      title: 'Add your own', html: html, buttons: [{ label: 'Add it', kind: 'pri', value: true }, { label: 'Cancel', value: false }],
      read: function (back) {
        var cf = back.querySelector('.cf'), on = function (g) { var b = cf.querySelector('[data-group="' + g + '"] .chip.on'); return b ? b.getAttribute('data-v') : null; };
        return { kind: on('kind'), heat: Number(on('heat')), secs: Number(on('secs')), card: cf.querySelector('.cf-card').value, todo: cf.querySelector('.cf-todo').value };
      }
    }).then(function (r) { return r && r.value ? r.form : null; });
  };
  document.addEventListener('click', function (e) {
    var c = e.target.closest('.cf .chips .chip');
    if (!c) return;
    var grp = c.parentNode;
    grp.querySelectorAll('.chip').forEach(function (x) { x.classList.toggle('on', x === c); });
    if (grp.getAttribute('data-group') === 'kind') grp.closest('.cf').setAttribute('data-kind', c.getAttribute('data-v'));
  });
})();
