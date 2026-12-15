/* Quality lab page only. Vanilla JS, no dependencies.
   - marks animated blocks .is-live while they are on screen (CSS pauses them otherwise)
   - turns the static instrument list into an explorer: type filter, picker, stage, gentle auto-advance
   - draws the small "how the test works" illustrations */
(function () {
  'use strict';
  var doc = document, root = doc.documentElement;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- 1. Run animations only while their block is on screen ---------- */
  var blocks = [].slice.call(doc.querySelectorAll('.qx-anim'));
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        e.target.classList.toggle('is-live', e.isIntersecting);
        if (e.isIntersecting) e.target.classList.add('was-seen');
      });
    }, { threshold: 0, rootMargin: '0px 0px -18% 0px' });
    blocks.forEach(function (b) { io.observe(b); });
  } else {
    blocks.forEach(function (b) { b.classList.add('is-live', 'was-seen'); });
  }

  /* ---------- 2. Test illustrations (viewBox 320 x 200, drawn for a dark panel) ---------- */
  var surface = function (y) { /* a coated part seen from the side */
    return '<rect class="d-metal" x="30" y="' + (y + 6) + '" width="260" height="26" rx="2"/><rect class="d-coat" x="30" y="' + y + '" width="260" height="6"/>';
  };
  var beaker = '<path class="d-line" d="M70 48v104a12 12 0 0 0 12 12h76a12 12 0 0 0 12-12V48"/><path class="d-liquid" d="M72 92h96v60a10 10 0 0 1-10 10H82a10 10 0 0 1-10-10z"/>';
  var demos = {
    xrf:
      '<rect class="d-metal" x="36" y="142" width="150" height="32" rx="2"/><rect class="d-coat" x="36" y="134" width="150" height="8"/>' +
      '<path class="d-body" d="M78 26h66v36l-14 16H92L78 62z"/><circle class="d-led" cx="111" cy="44" r="4"/>' +
      '<line class="d-ray x-beam" x1="104" y1="80" x2="108" y2="134"/><line class="d-ray d-flow x-back" x1="116" y1="134" x2="122" y2="80"/>' +
      '<path class="d-line" d="M206 52v110h102"/>' +
      '<rect class="d-fill x-bar x-b1" x="222" y="74" width="20" height="88"/><rect class="d-soft x-bar x-b2" x="270" y="108" width="20" height="54"/>' +
      '<text class="d-text" x="232" y="180" text-anchor="middle">Coating</text><text class="d-text" x="280" y="180" text-anchor="middle">Base</text>',
    probe:
      surface(120) +
      '<g class="p-dots"><circle class="d-fill" cx="80" cy="170" r="6"/><circle class="d-fill" cx="160" cy="170" r="6"/><circle class="d-fill" cx="240" cy="170" r="6"/></g>' +
      '<path class="d-line d-dash" d="M80 152v10M160 152v10M240 152v10"/>' +
      '<g class="p-probe"><path class="d-line" d="M0 -78c0 -24 34 -18 46 -34"/><rect class="d-body" x="-11" y="-78" width="22" height="54" rx="6"/><path class="d-body" d="M-5 -24h10l-2 24h-6z"/></g>',
    salt:
      '<path class="d-line" d="M44 62L140 30l96 32"/><rect class="d-line" x="44" y="62" width="192" height="104" rx="8"/>' +
      '<path class="d-line" d="M66 92h148"/>' +
      '<rect class="d-metal" x="82" y="92" width="14" height="38" rx="2"/><rect class="d-metal" x="116" y="92" width="14" height="38" rx="2"/><rect class="d-metal" x="150" y="92" width="14" height="38" rx="2"/><rect class="d-metal" x="184" y="92" width="14" height="38" rx="2"/>' +
      '<g class="s-fog"><circle cx="70" cy="150" r="5"/><circle cx="100" cy="156" r="4"/><circle cx="130" cy="148" r="6"/><circle cx="160" cy="156" r="4"/><circle cx="190" cy="150" r="5"/><circle cx="216" cy="154" r="4"/><circle cx="86" cy="140" r="3"/><circle cx="146" cy="142" r="3"/><circle cx="204" cy="140" r="3"/></g>' +
      '<circle class="d-line" cx="278" cy="98" r="24"/><path class="d-line d-dash" d="M278 78v4M298 98h-4M278 118v-4M258 98h4"/><line class="d-ray s-hand" x1="278" y1="98" x2="278" y2="80"/><circle class="d-fill" cx="278" cy="98" r="3"/>' +
      '<text class="d-text" x="278" y="146" text-anchor="middle">Hours as</text><text class="d-text" x="278" y="161" text-anchor="middle">per spec</text>',
    adhesion:
      '<rect class="d-metal" x="50" y="36" width="190" height="130" rx="4"/><rect class="d-coatpanel" x="56" y="42" width="178" height="118" rx="2"/>' +
      '<g class="a-grid"><path pathLength="1" d="M105 56v90"/><path pathLength="1" d="M125 56v90"/><path pathLength="1" d="M145 56v90"/><path pathLength="1" d="M165 56v90"/><path pathLength="1" d="M185 56v90"/><path pathLength="1" d="M100 61h90"/><path pathLength="1" d="M100 81h90"/><path pathLength="1" d="M100 101h90"/><path pathLength="1" d="M100 121h90"/><path pathLength="1" d="M100 141h90"/></g>' +
      '<rect class="a-tape" x="76" y="76" width="140" height="50" rx="2"/>' +
      '<g class="a-ok"><circle class="d-line" cx="278" cy="100" r="18"/><path class="d-ray" d="M269 101l6 6 12-13"/></g>',
    bend:
      '<rect class="d-metal" x="44" y="54" width="116" height="8"/><rect class="d-coat" x="44" y="49" width="116" height="5"/>' +
      '<path class="b-arc m" pathLength="1" d="M160 58A22 22 0 0 1 171 99.05"/><path class="b-arc c" pathLength="1" d="M160 51.5A28.5 28.5 0 0 1 174.25 104.68"/>' +
      '<g class="b-right"><rect class="d-metal" x="160" y="54" width="96" height="8"/><rect class="d-coat" x="160" y="49" width="96" height="5"/></g>' +
      '<circle class="d-body" cx="160" cy="80" r="17"/>' +
      '<circle class="d-ray d-dash b-lens" cx="186" cy="74" r="34"/>' +
      '<text class="d-text" x="232" y="150" text-anchor="middle">Bend checked</text><text class="d-text" x="232" y="165" text-anchor="middle">for cracks</text>',
    impact:
      '<path class="d-line" d="M146 16v112M174 16v112"/><path class="d-line d-dash" d="M138 40h8M138 70h8M138 100h8"/>' +
      '<rect class="d-body" x="84" y="158" width="152" height="20" rx="3"/><rect class="d-metal" x="96" y="148" width="128" height="10"/><rect class="d-coat" x="96" y="143" width="128" height="5"/>' +
      '<ellipse class="d-ray i-ring" cx="160" cy="145" rx="34" ry="7"/>' +
      '<g class="i-weight"><rect class="d-fill" x="149" y="0" width="22" height="30" rx="3"/><path class="d-fill" d="M154 30h12l-6 9z"/></g>',
    pencil:
      surface(140) +
      '<path class="d-ray n-trace" pathLength="1" d="M236 139H92"/>' +
      '<g class="n-pencil"><g transform="rotate(42)"><path class="d-fill" d="M0 0l-7 -17h14z"/><rect class="d-body" x="-7" y="-92" width="14" height="75"/><rect class="d-soft" x="-7" y="-104" width="14" height="12" rx="2"/></g></g>' +
      '<text class="d-text" x="40" y="34">Softer</text><text class="d-text" x="280" y="34" text-anchor="end">Harder</text>' +
      '<g class="n-grades"><circle cx="100" cy="30" r="5"/><circle cx="124" cy="30" r="5"/><circle cx="148" cy="30" r="5"/><circle cx="172" cy="30" r="5"/><circle cx="196" cy="30" r="5"/><circle cx="220" cy="30" r="5"/></g>',
    spectro:
      '<rect class="c-swatch" x="42" y="30" width="84" height="74" rx="4"/><rect class="c-swatch" x="194" y="30" width="84" height="74" rx="4"/>' +
      '<text class="d-text" x="84" y="122" text-anchor="middle">Reference</text><text class="d-text" x="236" y="122" text-anchor="middle">Batch</text>' +
      '<circle class="d-ray c-lens" cx="84" cy="67" r="22"/>' +
      '<path class="d-line d-dash" d="M40 164h240"/><circle class="d-line" cx="160" cy="164" r="17"/><circle class="d-soft" cx="160" cy="164" r="5"/><circle class="d-fill c-dot" cx="166" cy="161" r="5"/>',
    gloss:
      surface(150) +
      '<rect class="d-body" x="42" y="40" width="34" height="22" rx="4" transform="rotate(44 59 51)"/><rect class="d-body" x="244" y="40" width="34" height="22" rx="4" transform="rotate(-44 261 51)"/>' +
      '<line class="d-ray d-flow" x1="72" y1="64" x2="160" y2="150"/><line class="d-ray d-flow g-out" x1="160" y1="150" x2="248" y2="64"/>' +
      '<rect class="d-line" x="110" y="18" width="100" height="12" rx="6"/><rect class="d-fill g-meter" x="113" y="21" width="94" height="6" rx="3"/>',
    rough:
      '<path class="d-metal" d="M30 136l10-8 8 12 9-14 10 10 8-6 9 9 10-13 9 11 10-7 8 9 9-12 10 10 9-8 8 11 10-9 9 7 10-10 8 9 9-6 10 8 9-9 8 6 10-5 9 4v38H30z"/>' +
      '<path class="d-ray r-trace" pathLength="1" d="M30 34l10-8 8 12 9-14 10 10 8-6 9 9 10-13 9 11 10-7 8 9 9-12 10 10 9-8 8 11 10-9 9 7 10-10 8 9 9-6 10 8 9-9 8 6 10-5 9 4"/>' +
      '<path class="d-line d-dash" d="M30 52h260"/>' +
      '<g class="r-stylus"><g class="r-bob"><path class="d-fill" d="M0 0l-6 -16h12z"/><path class="d-line" d="M0 -16v-28"/><rect class="d-body" x="-18" y="-68" width="36" height="24" rx="4"/></g></g>',
    ph:
      beaker +
      '<rect class="d-body" x="112" y="16" width="16" height="118" rx="8"/><path class="d-line" d="M120 16c0 -10 30 -6 44 -10"/>' +
      '<g class="h-bubbles"><circle cx="100" cy="140" r="3"/><circle cx="142" cy="146" r="2.5"/><circle cx="92" cy="128" r="2"/></g>' +
      '<path class="d-line" d="M228 34v136"/><path class="d-line d-dash" d="M222 34h12M222 68h12M222 102h12M222 136h12M222 170h12"/>' +
      '<rect class="d-band" x="218" y="84" width="20" height="40" rx="3"/><text class="d-text" x="262" y="108">In range</text>' +
      '<path class="d-fill h-mark" d="M244 104l12 -7v14z"/>',
    cond:
      beaker +
      '<rect class="d-body" x="94" y="30" width="8" height="112" rx="2"/><rect class="d-body" x="138" y="30" width="8" height="112" rx="2"/>' +
      '<path class="d-line" d="M98 30V18h130v36M142 30v-4h70v28"/>' +
      '<g class="k-ions"><circle cx="108" cy="104" r="3.5"/><circle cx="108" cy="118" r="3.5"/><circle cx="108" cy="132" r="3.5"/><circle cx="132" cy="111" r="3.5"/><circle cx="132" cy="125" r="3.5"/></g>' +
      '<rect class="d-line" x="196" y="54" width="100" height="58" rx="6"/>' +
      '<g class="k-bars"><rect x="208" y="88" width="10" height="12"/><rect x="224" y="82" width="10" height="18"/><rect x="240" y="76" width="10" height="24"/><rect x="256" y="70" width="10" height="30"/><rect x="272" y="66" width="10" height="34"/></g>',
    balance:
      '<rect class="d-line w-glass" x="74" y="24" width="172" height="118" rx="4"/>' +
      '<rect class="d-body" x="84" y="142" width="152" height="36" rx="5"/><rect class="d-screen" x="120" y="152" width="80" height="16" rx="3"/><rect class="d-fill w-read" x="124" y="156" width="72" height="8" rx="2"/>' +
      '<g class="w-pan"><path class="d-line" d="M160 142v-22M112 120h96"/><rect class="d-metal" x="112" y="116" width="96" height="6" rx="3"/></g>' +
      '<g class="w-sample"><rect class="d-fill" x="144" y="96" width="32" height="20" rx="3"/></g>',
    oven:
      '<rect class="d-body" x="54" y="24" width="174" height="152" rx="8"/><rect class="d-screen" x="70" y="40" width="142" height="110" rx="3"/>' +
      '<path class="d-line" d="M70 112h142"/><rect class="d-metal" x="92" y="102" width="40" height="10"/><rect class="d-metal" x="150" y="102" width="40" height="10"/>' +
      '<g class="o-heat"><path d="M100 96c-6 -8 6 -12 0 -20c-6 -8 6 -12 0 -20"/><path d="M141 96c-6 -8 6 -12 0 -20c-6 -8 6 -12 0 -20"/><path d="M182 96c-6 -8 6 -12 0 -20c-6 -8 6 -12 0 -20"/></g>' +
      '<circle class="d-led" cx="86" cy="163" r="4"/><path class="d-line" d="M104 163h60"/>' +
      '<rect class="d-line" x="262" y="34" width="14" height="112" rx="7"/><rect class="d-fill o-temp" x="266" y="42" width="6" height="104" rx="3"/><circle class="d-fill" cx="269" cy="156" r="11"/>'
  };

  /* ---------- 3. Instrument explorer ---------- */
  var bench = doc.getElementById('qx-bench'), stage = doc.getElementById('qx-stage');
  if (bench && stage) {
    var panels = [].slice.call(stage.querySelectorAll('.qx-inst'));
    panels.forEach(function (p) {
      var art = p.querySelector('.qx-demo-art'), d = demos[p.dataset.demo];
      if (art && d) art.innerHTML = '<svg viewBox="0 0 320 200" class="qx-d qx-d-' + p.dataset.demo + '" focusable="false">' + d + '</svg>';
    });

    /* picker (tabs) built from the panels, so the page still reads as a plain list without JS */
    var picker = doc.createElement('div');
    picker.className = 'qx-picker';
    picker.setAttribute('role', 'tablist');
    picker.setAttribute('aria-label', 'Instruments');
    var tabs = panels.map(function (p, i) {
      var b = doc.createElement('button'), img = p.querySelector('img');
      b.type = 'button'; b.className = 'qx-tab'; b.id = 'tab-' + p.id;
      b.setAttribute('role', 'tab'); b.setAttribute('aria-controls', p.id);
      b.innerHTML = '<span class="qx-tab-img"><img src="' + img.getAttribute('src') + '" alt="" width="190" height="190"></span>' +
        '<span class="qx-tab-txt"><b>' + p.querySelector('h3').textContent + '</b><small>' + p.dataset.group + '</small></span><i class="qx-prog"></i>';
      p.setAttribute('role', 'tabpanel'); p.setAttribute('aria-labelledby', b.id); p.tabIndex = -1;
      b.addEventListener('click', function () { stopAuto(); select(i, true); });
      picker.appendChild(b);
      return b;
    });
    var ask = doc.createElement('a');
    ask.className = 'qx-tab qx-tab-ask'; ask.href = 'configure.html';
    ask.innerHTML = '<span class="qx-tab-img" aria-hidden="true">+</span><span class="qx-tab-txt"><b>Another test?</b><small>Ask us about it</small></span>';

    var pickWrap = doc.createElement('div');
    pickWrap.className = 'qx-pick';
    pickWrap.appendChild(picker); pickWrap.appendChild(ask);
    bench.insertBefore(pickWrap, stage);

    /* controls */
    var bar = doc.createElement('div');
    bar.className = 'qx-bar';
    bar.innerHTML = '<button type="button" class="qx-nav" data-step="-1" aria-label="Previous instrument"><span aria-hidden="true">←</span></button>' +
      '<button type="button" class="qx-nav" data-step="1" aria-label="Next instrument"><span aria-hidden="true">→</span></button>' +
      '<button type="button" class="qx-pause" aria-pressed="false"><span class="qx-pause-ico" aria-hidden="true"></span><span class="qx-pause-txt">Pause</span></button>' +
      '<span class="qx-bar-note">Showing a selection from the laboratory</span>';
    stage.appendChild(bar);
    var pauseBtn = bar.querySelector('.qx-pause');
    if (reduce) pauseBtn.hidden = true;

    var cur = -1, filter = 'all', auto = !reduce;
    var visible = function () { return tabs.map(function (t, i) { return i; }).filter(function (i) { return !tabs[i].hidden; }); };

    function select(i, byUser) {
      if (i === cur) return;
      cur = i;
      panels.forEach(function (p, k) { p.hidden = k !== i; p.classList.toggle('is-active', k === i); });
      tabs.forEach(function (t, k) {
        t.classList.toggle('is-active', k === i);
        t.setAttribute('aria-selected', k === i ? 'true' : 'false');
        t.tabIndex = k === i ? 0 : -1;
      });
      /* keep the chosen tab in view inside the strip without scrolling the page */
      var t = tabs[i];
      if (picker.scrollWidth > picker.clientWidth + 4) {
        var left = t.offsetLeft - (picker.clientWidth - t.offsetWidth) / 2;
        picker.scrollTo({ left: Math.max(0, left), behavior: reduce || !byUser ? 'auto' : 'smooth' });
      }
    }
    function step(dir) {
      var v = visible(); if (!v.length) return;
      var at = v.indexOf(cur);
      select(v[(at + dir + v.length) % v.length], dir !== 0);
    }
    function setAuto(on) {
      auto = on && !reduce;
      bench.classList.toggle('is-paused', !auto);
      pauseBtn.setAttribute('aria-pressed', auto ? 'false' : 'true');
      pauseBtn.querySelector('.qx-pause-txt').textContent = auto ? 'Pause' : 'Play';
      pauseBtn.setAttribute('aria-label', auto ? 'Pause the automatic tour of instruments' : 'Play the automatic tour of instruments');
    }
    function stopAuto() { if (auto) setAuto(false); }

    /* the progress line on the active tab drives the tour: when it finishes, move on.
       It is a CSS animation, so it pauses by itself off screen, on hover and with reduced motion. */
    picker.addEventListener('animationend', function (e) {
      if (e.animationName === 'qx-prog' && auto) step(1);
    });
    bar.addEventListener('click', function (e) {
      var n = e.target.closest('.qx-nav');
      if (n) { stopAuto(); step(Number(n.dataset.step)); return; }
      if (e.target.closest('.qx-pause')) setAuto(!auto);
    });
    picker.addEventListener('keydown', function (e) {
      var k = e.key, dir = (k === 'ArrowRight' || k === 'ArrowDown') ? 1 : (k === 'ArrowLeft' || k === 'ArrowUp') ? -1 : 0;
      var v = visible();
      if (k === 'Home') { stopAuto(); select(v[0], true); }
      else if (k === 'End') { stopAuto(); select(v[v.length - 1], true); }
      else if (dir) { stopAuto(); step(dir); }
      else return;
      e.preventDefault(); tabs[cur].focus();
    });
    ['mouseenter', 'focusin'].forEach(function (ev) { bench.addEventListener(ev, function () { bench.classList.add('is-hold'); }); });
    ['mouseleave', 'focusout'].forEach(function (ev) { bench.addEventListener(ev, function () { if (!bench.matches(':hover') && !bench.contains(doc.activeElement)) bench.classList.remove('is-hold'); }); });
    bench.addEventListener('touchstart', stopAuto, { passive: true });

    /* type filter */
    var chips = [].slice.call(doc.querySelectorAll('.qx-chip')), question = doc.getElementById('qx-question');
    chips.forEach(function (c) {
      c.addEventListener('click', function () {
        filter = c.dataset.filter;
        chips.forEach(function (o) { o.setAttribute('aria-pressed', o === c ? 'true' : 'false'); });
        if (question) question.textContent = c.dataset.q;
        tabs.forEach(function (t, i) { t.hidden = !(filter === 'all' || panels[i].dataset.type === filter); });
        bench.classList.toggle('is-filtered', filter !== 'all');
        var v = visible();
        picker.scrollLeft = 0;
        if (v.indexOf(cur) < 0) select(v[0], false);
        else { var keep = cur; cur = -1; select(keep, false); }
      });
    });

    root.classList.add('qx-ready');
    setAuto(auto);
    select(0, false);
  }
})();

/* "Pause animations" in the hero: pauses every animation on the page and the instrument tour. */
(function () {
  var btn = document.querySelector('.qx-motion');
  if (!btn) return;
  btn.addEventListener('click', function () {
    var paused = document.body.classList.toggle('motion-paused');
    btn.setAttribute('aria-pressed', paused ? 'true' : 'false');
    btn.innerHTML = paused ? '<span aria-hidden="true">▶</span> Play animations' : '<span aria-hidden="true">❚❚</span> Pause animations';
    var tour = document.querySelector('.qx-pause');
    if (tour && (tour.getAttribute('aria-pressed') === 'true') !== paused) tour.click();
  });
})();
