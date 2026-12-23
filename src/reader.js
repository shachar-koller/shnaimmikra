// The Chumash tab: one reading session shown as Cards, Flow, or Classic.
// Text comes from chumash-text.js and rules from reader-model.js; this file is views and events.
import { complete } from './model.js';
import { hebrewName, heroName, sefarimFor, seferOf, titleName } from './names.js';
import { preferences } from './preferences.js';
import { ALIYAH_COUNT, ALIYAH_NAMES, COMMENTARY_CHOICES, aliyahField } from './readings.js';
import { createTextLoader } from './chumash-text.js';
import {
  READER_MODES, aliyahCompletionPatch, aliyahMarkCount, isMarked, mikraPatch, parshaReadingProgress, partsFor,
  pasukLocation, readingsFor, resolvePosition, shownPart, startPosition, stepPasuk,
} from './reader-model.js';
import { celebrate, haptic, pop, slideIn } from './motion.js';
import { createCardSwipe } from './reader-swipe.js';

const MODE_LABELS = { cards: 'Cards', flow: 'Flow', classic: 'Classic' };
const listed = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const SAVE_FAILED = 'Progress could not be saved. Check browser storage.';
const ERRORS = {
  offline: 'You’re offline, and this parsha isn’t saved on this device yet. Parshiyos you’ve already opened here stay available offline.',
  unavailable: 'The text couldn’t be loaded right now. Your place is saved.',
  invalid: 'The text of this parsha couldn’t be read. Your place is saved.',
};
const ONES = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט'];
const TENS = ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ'];
const hebrewNumber = n => n === 15 ? 'טו' : n === 16 ? 'טז' : `${TENS[Math.floor(n / 10)]}${ONES[n % 10]}`;
const arrow = direction => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${direction === 'left' ? 'm15 5-7 7 7 7' : 'm9 5 7 7-7 7'}"/></svg>`;
const chevron = '<svg class="reader-title-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const tick = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>';

export function createReader(app) {
  const store = app.places;
  const loader = createTextLoader();
  loader.cleanup();
  const esc = app.escapeHtml;

  let location = null;      // { key, owner, year, id, position }
  let mode = null;
  let opening = true;
  let text = { status: 'loading' }; // status: loading | ready | error
  let loadToken = 0, pendingScroll = false, dirty = false, saveTimer = null;
  let ownScroll = null, pageHeight = 0, frame = null, width = innerWidth;
  let saveNote = '', retrying = false, fontRequested = false, parshaRows = [];
  const cardSwipe = createCardSwipe({
    canStep: direction => ready() && stepPasuk(parsha(), location.position, direction) !== location.position,
    onSwipe: direction => stepCard(direction, { focusControls: false }),
    onDirection: direction => {
      const peek = document.querySelector('.reader-card-peek');
      if (peek) peek.innerHTML = cardPeek(direction);
    },
  });

  const ready = () => text.status === 'ready';
  const progress = () => app.progress(location.id);
  const parsha = () => text.parsha;
  const choice = () => app.choiceOf(location.id);
  const partLabel = part => part === 'targum' ? 'Targum Onkelos'
    : app.readingLabel({ first: 'mikra1', rashi: 'rashi', second: 'mikra2' }[part]);
  const name = () => titleName([location.id], app.data().naming);
  const aliyahName = (index = location.position.aliyah) => ALIYAH_NAMES[index];

  function flush() {
    clearTimeout(saveTimer);
    if (!dirty || !location) return;
    dirty = false;
    store.savePosition(location.owner, location.year, location.id, location.position);
    app.placeSaved();
  }
  function setPosition(position, { later = false } = {}) {
    location.position = position;
    dirty = true;
    if (later) {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(flush, 250);
    } else flush();
  }

  function applyText(result) {
    text = { status: 'ready', parsha: result.parsha, saved: result.saved };
    location.position = resolvePosition(result.parsha, location.position);
  }
  function loadText(id) {
    const token = ++loadToken;
    const known = loader.peek(id);
    if (known) { applyText(known); return; }
    text = { status: 'loading' };
    loader.load(id).then(result => {
      // Only the newest request may change the page; a late one just stays in the loader.
      if (token !== loadToken) return;
      applyText(result);
    }, error => {
      if (token !== loadToken) return;
      text = { status: 'error', kind: error?.kind in ERRORS ? error.kind : 'unavailable' };
    }).then(() => {
      if (token !== loadToken || app.tab() !== 'chumash') return;
      const wasRetrying = retrying;
      retrying = false;
      app.refresh();
      if (wasRetrying && document.activeElement === document.body) {
        document.querySelector('#reader-retry, .aliyah-step[aria-current]')?.focus({ preventScroll: true });
      }
    });
  }

  // Selecting a parsha (here or in the tracker) lands here on the next render.
  function sync(item) {
    const owner = app.owner(), year = app.year();
    const key = `${owner || 'guest'}:${year}:${item.id}`;
    if (opening || location?.owner !== owner || !mode) {
      const preferred = preferences(app.data()).defaultReaderMode;
      mode = preferred === 'last-used' ? store.mode(owner) : preferred;
      if (preferred !== 'last-used') store.saveMode(owner, mode);
      opening = false;
      pendingScroll = true;
    }
    if (location?.key === key) return;
    cardSwipe.cancel();
    flush();
    location = { key, owner, year, id: item.id, position: store.position(owner, year, item.id) };
    saveNote = ''; retrying = false;
    pendingScroll = true;
    loadText(item.id);
  }

  /* ---------- Markup ---------- */

  const inline = parts => parts.map(part => typeof part === 'string' ? esc(part)
    : part.break ? ' ' : `<span class="tx-${part.format}">${esc(part.text)}</span>`).join('');

  function pasukReference(verse) {
    const { naming } = app.data();
    const sefer = sefarimFor(naming)[seferOf(location.id)].en;
    return naming === 'hebrew'
      ? `<span lang="he" dir="rtl">${sefer} ${hebrewNumber(verse.chapter)}:${hebrewNumber(verse.verse)}</span>`
      : `${sefer} ${verse.chapter}:${verse.verse}`;
  }

  function pasukPart(part, label, verse, parts, lang, missing, preview = false) {
    const css = preview ? 'peek-pasuk' : 'pasuk';
    return `<div class="${css}-part ${css}-part-${part}"${preview ? '' : ` data-part="${part}" data-ref="${verse.ref}"`}>
      <span class="${css}-label">${label}</span>
      ${parts ? `<p class="${css}-text" lang="${lang}" dir="rtl">${inline(parts)}</p>` : `<p class="${css}-missing">${missing}</p>`}
    </div>`;
  }

  // Always in full: a comment folded away is one that isn't learned.
  function rashiPart(verse, preview) {
    const css = preview ? 'peek-pasuk' : 'pasuk';
    const comments = app.hasRashi() ? verse.rashi : null;
    const none = app.hasRashi() ? 'No Rashi on this pasuk.' : `${esc(app.readingLabel('rashi'))}: use your own sefer.`;
    return `<div class="${css}-part ${css}-part-rashi"${preview ? '' : ` data-part="rashi" data-ref="${verse.ref}"`}>
      ${comments ? `<span class="${css}-label">Rashi</span>${comments.map(comment => `<p class="${css}-text" lang="he" dir="rtl">${inline(comment)}</p>`).join('')}`
        : `<p class="${css}-none">${none}</p>`}
    </div>`;
  }

  // Torah, then the commentary, then Torah again: the order itself is the practice.
  function pasukGroup(verse, preview = false) {
    const noTorah = 'This pasuk’s text is not available.';
    const css = preview ? 'peek-pasuk' : 'pasuk';
    return `<article class="${css}"${preview ? '' : ` data-key="pasuk-${verse.ref}"`} aria-label="${esc(`Pasuk ${verse.chapter}:${verse.verse}`)}">
      <p class="${css}-ref">${pasukReference(verse)}</p>
      ${partsFor(choice()).map(part => part === 'rashi' ? rashiPart(verse, preview)
        : part === 'targum' ? pasukPart(part, partLabel(part), verse, verse.onkelos, 'arc', 'Targum Onkelos is not available for this pasuk.', preview)
          : pasukPart(part, partLabel(part), verse, verse.torah, 'he', noTorah, preview)).join('')}
    </article>`;
  }

  function classicText(verses) {
    const paragraphs = [[]];
    verses.forEach((verse, index) => {
      const perek = verse.verse === 1 || index === 0;
      let chunk = [`${perek ? `<span class="perek-mark">פרק ${hebrewNumber(verse.chapter)}</span> ` : ''}<sup class="verse-mark">${hebrewNumber(verse.verse)}</sup>`];
      const close = () => {
        if (chunk.length) paragraphs.at(-1).push(`<span class="classic-verse" data-verse="${verse.ref}">${chunk.join('')}</span>`);
        chunk = [];
      };
      if (!verse.torah) chunk.push('<span class="pasuk-missing" lang="en" dir="ltr">Text not available</span>');
      for (const part of verse.torah || []) {
        if (part.break === 'pe') { close(); paragraphs.push([]); }
        else if (part.break === 'samekh') chunk.push('<span class="setumah"></span>');
        else chunk.push(inline([part]));
      }
      close();
    });
    return `<div class="classic-text" lang="he" dir="rtl">${paragraphs.filter(paragraph => paragraph.length)
      .map(paragraph => `<p>${paragraph.join(' ')}</p>`).join('')}</div>`;
  }

  function completionActions() {
    const index = location.position.aliyah;
    const saved = progress();
    if (mode === 'classic') {
      const mikraButton = reading => {
        const done = saved[aliyahField(reading, index)] === true;
        const label = app.readingLabel(reading);
        return `<button type="button" id="reader-mark-${reading}" class="reader-mark${done ? ' done' : ''}" data-mark="${reading}">${done ? tick : ''}<span>${done ? `${label} marked` : `Mark ${label}`}</span></button>`;
      };
      return `<div class="reader-marks" role="group" aria-label="${esc(`Mark a reading of ${aliyahName(index)}`)}">${mikraButton('mikra1')}${mikraButton('mikra2')}</div>
        <p class="reader-note">Each marks one reading of this aliyah. Tap a marked one to uncheck it.</p>`;
    }
    const readings = readingsFor(choice());
    const done = isMarked(saved, aliyahCompletionPatch(index, choice()));
    const marks = readings.map(reading => {
      const on = saved[aliyahField(reading, index)] === true;
      return `<li class="${on ? 'on' : ''}"><button type="button" id="reader-check-${reading}" data-check="${reading}" role="checkbox" aria-checked="${on}">${on ? tick : '<i aria-hidden="true"></i>'}<span>${esc(app.readingLabel(reading))}</span></button></li>`;
    }).join('');
    return `<ul class="reader-status" aria-label="${esc(`Saved for ${aliyahName(index)}`)}">${marks}</ul>
      <button type="button" id="reader-complete" class="reader-mark reader-mark-wide${done ? ' done' : ''}" aria-disabled="${done}">${done ? tick : ''}<span>${done ? 'Aliyah complete' : 'Mark aliyah complete'}</span></button>
      <p class="reader-note">Marks ${esc(listed(readings.map(app.readingLabel)))} for this aliyah only. Tap one above to check or uncheck it alone.</p>`;
  }

  // Once this aliyah's marks are in, moving on is the obvious next step.
  function marksDone(index) {
    const patch = mode === 'classic'
      ? { ...mikraPatch('mikra1', index), ...mikraPatch('mikra2', index) }
      : aliyahCompletionPatch(index, choice());
    return isMarked(progress(), patch);
  }

  function nextParsha() {
    const index = parshaRows.findIndex(row => row.id === location.id);
    return index >= 0 ? parshaRows[index + 1] : undefined;
  }

  function endActions() {
    const index = location.position.aliyah;
    const last = index === ALIYAH_COUNT - 1;
    const lead = marksDone(index) ? ' reader-continue-lead' : '';
    const following = last && nextParsha();
    const continuation = last
      ? `${following ? `<button type="button" id="reader-next-parsha" class="reader-continue${lead}">Continue to ${esc(titleName(following.names, app.data().naming))}</button>` : ''}
        <button type="button" id="reader-choose-parsha" class="reader-continue">Choose another parsha</button>`
      : `<button type="button" id="reader-continue" class="reader-continue${lead}">Continue to next aliyah<span class="reader-continue-name">${aliyahName(index + 1)}</span></button>`;
    return `<section class="reader-end" aria-labelledby="reader-end-title">
      <h2 id="reader-end-title" tabindex="-1">${last ? `End of ${esc(name())}` : `End of ${aliyahName(index)}`}</h2>
      ${completionActions()}
      <p class="reader-note reader-warning" id="reader-save-note" role="status">${esc(saveNote)}</p>
      ${continuation}
    </section>`;
  }

  function cardPeek(direction) {
    const next = stepPasuk(parsha(), location.position, direction);
    if (next === location.position) return '';
    if (next.end) return `<p class="card-peek-end">End of ${aliyahName(next.aliyah)}</p>`;
    return pasukGroup(parsha().aliyot[next.aliyah].verses.find(verse => verse.ref === next.ref), true);
  }

  function cardsView(verses) {
    const { position } = location;
    const verse = verses.find(candidate => candidate.ref === position.ref);
    const atStart = position.aliyah === 0 && !position.end && verses[0].ref === position.ref;
    const atLast = !position.end && verses.at(-1).ref === position.ref;
    return `<div class="reader-card-deck">
        <div class="reader-card-peek" aria-hidden="true" inert>${cardPeek(1)}</div>
        <div class="reader-card" id="reader-card">${position.end ? endActions() : pasukGroup(verse)}</div>
      </div>
      <nav class="card-nav" dir="rtl" aria-label="Pasuk">
        <button type="button" id="reader-previous" class="card-step" dir="ltr" ${atStart ? 'disabled' : ''}><span>Previous pasuk</span>${arrow('right')}</button>
        <button type="button" id="reader-next" class="card-step card-step-next" dir="ltr" ${position.end ? 'disabled' : ''}>${arrow('left')}<span>${atLast ? 'End of aliyah' : 'Next pasuk'}</span></button>
      </nav>`;
  }

  function bodyMarkup() {
    if (text.status === 'loading' && !retrying) {
      return `<div class="reader-state" id="reader-loading" role="status"><p>Loading ${esc(name())}…</p></div>`;
    }
    if (text.status !== 'ready') {
      return `<div class="reader-state" id="reader-error"><p role="status">${retrying ? 'Trying again…' : ERRORS[text.kind]}</p>
        <button type="button" id="reader-retry" class="reader-continue" ${retrying ? 'disabled' : ''}>Try again</button></div>`;
    }
    const verses = parsha().aliyot[location.position.aliyah].verses;
    const content = mode === 'cards' ? cardsView(verses)
      : mode === 'flow' ? `<div class="flow">${verses.map(verse => pasukGroup(verse)).join('')}</div>${endActions()}`
        : `${classicText(verses)}${endActions()}`;
    return `<div class="reader-body" id="reader-body-${mode}" data-key="body-${mode}">${content}</div>`;
  }

  // On a phone the strip above already says which aliyah, so only the last piece shows.
  function locationPieces() {
    const { position } = location;
    const aliyah = `Aliyah ${position.aliyah + 1}`;
    if (!ready()) return ['', aliyah];
    if (position.end && mode === 'cards') return [`${aliyah} · `, 'End'];
    const { number, total } = pasukLocation(parsha(), position);
    return [`${aliyah} · Pasuk `, `${number} of ${total}`];
  }
  const locationText = () => locationPieces().join('');
  const locationMarkup = () => {
    const [context, place] = locationPieces();
    return `<span class="reader-location-context">${context}</span>${place}`;
  };

  function readingProgressState() {
    const { value, total } = parshaReadingProgress(parsha(), location.position, mode, choice());
    const part = mode === 'classic' ? 'Mikra'
      : partLabel(shownPart(location.position.part, choice()));
    const description = `${value} of ${total} readings in ${name()} · ${location.position.end ? `End of ${aliyahName()}` : part}`;
    return { value, total, description };
  }

  function readingProgress() {
    if (!ready()) return '';
    const { value, total, description } = readingProgressState();
    return `<progress class="reader-progress" id="reader-progress" max="${total}" value="${value}" aria-label="Reading position in this parsha" aria-valuetext="${esc(description)}" title="${esc(description)}"></progress>`;
  }

  function parshaOptions(rows) {
    const { naming } = app.data();
    return sefarimFor(naming).map((sefer, index) => `<optgroup label="${esc(sefer.en)}">${rows.filter(row => seferOf(row.id) === index)
      .map(row => `<option value="${esc(row.id)}">${esc(titleName(row.names, naming))}</option>`).join('')}</optgroup>`).join('');
  }

  // Seven steps replace a menu: where you are, what's marked, and one tap to get anywhere.
  function aliyahStep(label, index) {
    const count = aliyahMarkCount(progress(), index, app.commentaryOf(location.id));
    const state = count === 3 ? 'done' : count ? 'partial' : '';
    const current = index === location.position.aliyah;
    const description = `Aliyah ${index + 1}, ${label}, ${state === 'done' ? 'complete' : `${count} of 3 marked`}`;
    return `<button type="button" id="reader-aliyah-${index}" class="aliyah-step${state ? ` ${state}` : ''}" data-aliyah="${index}" aria-label="${esc(description)}" title="${esc(description)}"${current ? ' aria-current="true"' : ''}>
      ${state === 'done' ? tick : ''}<span>${current ? label : index + 1}</span>
    </button>`;
  }

  function panel(rows, item) {
    // Asked for now, so it usually arrives before the text and nothing has to reflow.
    if (!fontRequested) {
      fontRequested = true;
      // The bold one too, or choosing Rashi would move the text once it came.
      for (const face of ['1rem "Reader Hebrew"', '700 1rem "Reader Hebrew"']) document.fonts?.load(face, 'א').catch(() => {});
    }
    sync(item);
    parshaRows = rows;
    const { naming } = app.data();
    return `<header class="titlerow" data-key="reader-title">
        <div class="reader-title-pick">
          <h1${naming === 'hebrew' ? ' lang="he" dir="rtl"' : ''}>${heroName(item.names, naming)}</h1>
          ${chevron}
          <select id="reader-parsha" aria-label="Choose parsha"${naming === 'hebrew' ? ' lang="he"' : ''}>${parshaOptions(rows)}</select>
        </div>
        ${naming === 'hebrew' ? '' : `<span class="he" lang="he" dir="rtl">${hebrewName(item.names)}</span>`}
      </header>
      <nav class="aliyah-strip" data-key="reader-aliyos" aria-label="Aliyah">${ALIYAH_NAMES.map(aliyahStep).join('')}</nav>
      <div class="reader-bar" data-key="reader-bar">
        <div class="reader-modes" role="group" aria-label="Reading mode">
          ${READER_MODES.map(option => `<button type="button" id="reader-mode-${option}" class="reader-mode" data-mode="${option}" aria-pressed="${option === mode}">${MODE_LABELS[option]}</button>`).join('')}
        </div>
        ${mode === 'classic' ? '' : `<div class="reader-commentary">
          <span aria-hidden="true">${esc(app.choiceLabel(choice()))}</span>${chevron}
          <select id="reader-commentary" aria-label="After Mikra">${COMMENTARY_CHOICES.map(option => `<option value="${option}">${esc(app.choiceLabel(option))}</option>`).join('')}</select>
        </div>`}
        <p class="reader-location" id="reader-location">${locationMarkup()}</p>
        ${readingProgress()}
      </div>
      ${bodyMarkup()}
      <p class="reader-credit" data-key="reader-credit">
        Torah: <a href="https://en.wikisource.org/wiki/User:Dovi/Miqra_according_to_the_Masorah" target="_blank" rel="noopener">Miqra according to the Masorah</a>, <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener">CC BY-SA 4.0</a>. Targum Onkelos: Torat Emet, public domain. Rashi: Rosenbaum and Silbermann, 1929–34, public domain. All via <a href="https://www.sefaria.org" target="_blank" rel="noopener">Sefaria</a>, with layout adapted.
        ${ready() && text.saved ? ' This parsha is saved on this device for offline reading.' : ''}
      </p>`;
  }

  /* ---------- Position on screen ---------- */

  function stickyOffset() {
    const bar = document.querySelector('.reader-bar');
    return bar ? bar.offsetHeight + (parseFloat(getComputedStyle(bar).top) || 0) + 8 : 0;
  }
  const quietScrollTo = top => {
    window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
    // Near the end of a page the browser stops short of the target. Staying at this
    // spot is not the reader moving, or a restored last pasuk would slip back a verse.
    ownScroll = window.scrollY;
    pageHeight = document.documentElement.scrollHeight;
  };
  const pageTop = element => element.getBoundingClientRect().top + window.scrollY - stickyOffset();

  function scrollToPosition() {
    const { position } = location;
    const verses = parsha().aliyot[position.aliyah].verses;
    const opening = !position.end && position.part === 'first' && position.ref === verses[0].ref;
    if (mode === 'cards' && (position.end || shownPart(position.part, choice()) === 'first')) {
      const card = document.querySelector('#reader-card');
      // Only ever moves up: a card already fully in view stays still under the finger.
      if (card) quietScrollTo(Math.min(window.scrollY, pageTop(card)));
      return;
    }
    if (opening) { quietScrollTo(0); return; }
    const target = position.end ? document.querySelector('.reader-end')
      : mode === 'classic' ? document.querySelector(`[data-verse="${position.ref}"]`)
        : document.querySelector(`[data-ref="${position.ref}"][data-part="${shownPart(position.part, choice())}"]`);
    if (target) quietScrollTo(pageTop(target));
  }

  function applyScroll() {
    if (!pendingScroll || !ready() || !location) return;
    pendingScroll = false;
    scrollToPosition();
  }

  // The last marker at or above the sticky bar's lower edge is what they are reading.
  function trackScroll() {
    frame = null;
    if (app.tab() !== 'chumash' || !ready() || !location || cardSwipe.active()) return;
    // A page that changed height moved under them (a font arriving, say); they didn't scroll.
    const height = document.documentElement.scrollHeight;
    if (height !== pageHeight) {
      pageHeight = height;
      ownScroll = window.scrollY;
      return;
    }
    if (ownScroll !== null && Math.abs(window.scrollY - ownScroll) < 2) return;
    ownScroll = null;
    const markers = document.querySelectorAll(mode === 'classic' ? '.reader-body [data-verse]' : '.reader-body [data-part]');
    if (!markers.length) return;
    const line = stickyOffset() + 4;
    let low = 0, high = markers.length - 1, found = 0;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (markers[middle].getBoundingClientRect().top <= line) { found = middle; low = middle + 1; }
      else high = middle - 1;
    }
    const marker = markers[found];
    const ref = marker.dataset.verse || marker.dataset.ref;
    const { position } = location;
    const end = mode !== 'cards' && (document.querySelector('.reader-end')?.getBoundingClientRect().top ?? Infinity) <= line;
    // Classic has no parts. A new verse there starts its sequence over.
    const part = mode === 'classic' ? (ref === position.ref ? position.part : 'first') : marker.dataset.part;
    if (ref === position.ref && part === position.part && end === position.end) return;
    setPosition({ aliyah: position.aliyah, ref, part, end }, { later: true });
    document.querySelector('#reader-location').innerHTML = locationMarkup();
    const meter = document.querySelector('#reader-progress');
    const { value, description } = readingProgressState();
    meter.value = value;
    meter.setAttribute('aria-valuetext', description);
    meter.title = description;
  }

  window.addEventListener('scroll', () => { frame ??= requestAnimationFrame(trackScroll); }, { passive: true });
  window.addEventListener('resize', () => {
    // Mobile toolbars resize only the height. A new width reflows text, so keep the place.
    if (innerWidth === width) return;
    width = innerWidth;
    if (app.tab() === 'chumash' && ready()) { pendingScroll = true; applyScroll(); }
  });
  // New line lengths move everything, so go back to the pasuk they were on.
  document.fonts?.addEventListener('loadingdone', () => {
    if (app.tab() === 'chumash' && ready()) { pendingScroll = true; applyScroll(); }
  });
  // The left key moves forward, matching the Next button's side and the Hebrew page turn.
  document.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (app.tab() !== 'chumash' || mode !== 'cards' || !ready() || !location) return;
    if (event.target.closest?.('select, input, textarea') || document.querySelector('.dialog')) return;
    event.preventDefault();
    stepCard(event.key === 'ArrowLeft' ? 1 : -1);
  });
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

  /* ---------- Actions ---------- */

  function showAt(position, { direction = 0, announcement = '', focus = null } = {}) {
    cardSwipe.cancel();
    saveNote = '';
    setPosition(position);
    pendingScroll = true;
    app.render();
    if (focus) document.querySelector(focus)?.focus({ preventScroll: true });
    if (direction) slideIn([document.querySelector(mode === 'cards' ? '#reader-card' : '.reader-body')], -direction);
    if (announcement) app.announce(announcement);
  }

  function goToAliyah(index, { focus = null } = {}) {
    if (index < 0 || index >= ALIYAH_COUNT) return;
    const position = location.position;
    const direction = Math.sign(index - position.aliyah);
    const next = ready() ? resolvePosition(parsha(), startPosition(index)) : startPosition(index);
    showAt(next, { direction, focus, announcement: `${aliyahName(index)}${ready() ? `, pasuk 1 of ${parsha().aliyot[index].verses.length}` : ''}` });
    quietScrollTo(0);
  }

  function stepCard(direction, { focusControls = true } = {}) {
    // A repeated button/key press completes the pending turn before starting another.
    cardSwipe.finish();
    const next = stepPasuk(parsha(), location.position, direction);
    if (next === location.position) return;
    let focus = null;
    if (focusControls) {
      const atFirst = next.aliyah === 0 && !next.end && parsha().aliyot[0].verses[0].ref === next.ref;
      focus = next.end ? '#reader-end-title' : atFirst ? '#reader-next' : null;
    }
    const verse = !next.end && parsha().aliyot[next.aliyah].verses.find(candidate => candidate.ref === next.ref);
    const { number, total } = pasukLocation(parsha(), next);
    cardSwipe.dismiss(direction, () => showAt(next, {
      focus,
      announcement: next.end ? `End of ${aliyahName(next.aliyah)}` : `Pasuk ${number} of ${total}, ${verse.chapter}:${verse.verse}`,
    }));
  }

  function chooseMode(next) {
    if (next === mode) return;
    cardSwipe.finish();
    cardSwipe.cancel();
    mode = next;
    store.saveMode(location.owner, mode);
    pendingScroll = true;
    app.render();
    document.querySelector(`#reader-mode-${mode}`)?.focus({ preventScroll: true });
    app.announce(`${MODE_LABELS[mode]} view, ${locationText()}`);
  }

  function chooseCommentary(next) {
    if (next === choice()) return;
    cardSwipe.finish();
    cardSwipe.cancel();
    flush();
    app.pickCommentary(location.id, next);
    saveNote = '';
    pendingScroll = true;
    app.render();
    document.querySelector('#reader-commentary')?.focus({ preventScroll: true });
    app.announce(`Showing ${listed(readingsFor(next).slice(2).map(app.readingLabel))}`);
  }

  function chooseParsha(id) {
    app.select(id);
    app.render();
    document.querySelector('#reader-parsha').focus({ preventScroll: true });
    app.announce(`${name()} selected`);
  }

  function mark(patch, focusSelector, success, undoMessage = '') {
    if (isMarked(progress(), patch)) return; // Repeating changes nothing, including sync state.
    const before = progress();
    const wasComplete = complete(before);
    const saved = app.save(location.id, patch);
    saveNote = saved ? '' : SAVE_FAILED;
    const undoHint = !saved || !undoMessage ? '' : app.offerUndo(location.id, before, patch, undoMessage, focusSelector);
    app.render();
    const control = document.querySelector(focusSelector);
    control?.focus({ preventScroll: true });
    app.announce(saved ? `${success}${undoHint}` : SAVE_FAILED);
    if (!saved) return;
    pop(control);
    const prefs = preferences(app.data());
    if (!wasComplete && complete(progress())) {
      if (prefs.confetti) celebrate(control);
      if (prefs.vibration) haptic([12, 50, 24]);
      app.announce(`${success} ${name()} complete.${undoHint}`);
    } else if (prefs.vibration) haptic(6);
  }

  function unmark(reading, focusSelector) {
    const index = location.position.aliyah;
    const saved = app.save(location.id, { [aliyahField(reading, index)]: false });
    saveNote = saved ? '' : SAVE_FAILED;
    app.render();
    document.querySelector(focusSelector)?.focus({ preventScroll: true });
    app.announce(saved ? `${app.readingLabel(reading)} unchecked for ${aliyahName(index)}.` : SAVE_FAILED);
  }

  function wireEnd() {
    const index = location.position.aliyah;
    const on = (selector, handler) => {
      const control = document.querySelector(selector);
      if (control) control.onclick = handler;
    };
    on('#reader-complete', () => mark(aliyahCompletionPatch(index, choice()), '#reader-complete',
      `${aliyahName(index)} marked complete: ${listed(readingsFor(choice()).map(app.readingLabel))}.`,
      `${aliyahName(index)} marked complete`));
    document.querySelectorAll('[data-mark], [data-check]').forEach(button => button.onclick = event => {
      const reading = button.dataset.mark || button.dataset.check;
      const patch = { [aliyahField(reading, index)]: true };
      if (!isMarked(progress(), patch)) mark(patch, `#${button.id}`, `${app.readingLabel(reading)} marked for ${aliyahName(index)}.`);
      // The second half of a double tap isn't a wish to uncheck.
      else if (event.detail < 2) unmark(reading, `#${button.id}`);
    });
    on('#reader-continue', () => goToAliyah(index + 1, { focus: `#reader-aliyah-${index + 1}` }));
    on('#reader-next-parsha', () => chooseParsha(nextParsha().id));
    on('#reader-choose-parsha', () => {
      quietScrollTo(0);
      const select = document.querySelector('#reader-parsha');
      select.focus({ preventScroll: true });
      // Focus alone shows nothing on a phone. Older browsers without showPicker still get focus.
      try { select.showPicker?.(); } catch { /* Needs a user gesture, which some browsers read narrowly. */ }
    });
  }

  function wire() {
    if (!location) return;
    store.remember(location.owner, location.year, location.id);
    const parshaSelect = document.querySelector('#reader-parsha');
    if (parshaSelect.value !== location.id) parshaSelect.value = location.id;
    parshaSelect.onchange = () => chooseParsha(parshaSelect.value);
    const commentarySelect = document.querySelector('#reader-commentary');
    if (commentarySelect) {
      if (commentarySelect.value !== choice()) commentarySelect.value = choice();
      commentarySelect.onchange = () => chooseCommentary(commentarySelect.value);
    }
    document.querySelectorAll('[data-aliyah]').forEach(button => button.onclick = () => {
      const index = Number(button.dataset.aliyah);
      if (index !== location.position.aliyah) goToAliyah(index, { focus: `#reader-aliyah-${index}` });
    });
    document.querySelectorAll('[data-mode]').forEach(button => button.onclick = () => chooseMode(button.dataset.mode));
    const retry = document.querySelector('#reader-retry');
    if (retry) retry.onclick = () => {
      if (retry.disabled) return;
      retrying = true;
      pendingScroll = true;
      text = { status: 'error', kind: text.kind };
      app.render();
      loadText(location.id);
    };
    if (ready()) {
      wireEnd();
      if (mode === 'cards') {
        cardSwipe.bind(document.querySelector('#reader-card'));
        document.querySelector('#reader-previous').onclick = () => stepCard(-1);
        document.querySelector('#reader-next').onclick = () => stepCard(1);
      }
    }
    applyScroll();
  }

  let preloaded = null;
  return {
    /** Fetches a parsha while nothing else is happening, so opening the reader has it ready. */
    preload(id) {
      if (preloaded === id) return;
      preloaded = id;
      const idle = globalThis.requestIdleCallback ?? (work => setTimeout(work, 1000));
      idle(() => { if (preloaded === id) loader.load(id).catch(() => { preloaded = null; }); });
    },
    panel,
    wire,
    /** Runs after the tab bar's own scroll reset, so the reader's place wins. */
    entered() {
      pendingScroll = true;
      applyScroll();
    },
    left() {
      cardSwipe.finish();
      cardSwipe.cancel();
      flush();
      opening = true;
      store.forget();
    },
    /** Nothing from the previous account stays in memory. Its bookmarks stay under its own keys. */
    reset() {
      cardSwipe.cancel();
      flush();
      clearTimeout(saveTimer);
      loadToken += 1;
      location = null; mode = null; text = { status: 'loading' };
      opening = true;
      pendingScroll = false; saveNote = ''; retrying = false;
      store.clearMemory();
    },
    /** Another device read further on. Follow it, unless they are moving here right now. */
    placesMoved(moved) {
      if (!location || dirty || !moved.some(({ year, id }) => year === location.year && id === location.id)) return;
      cardSwipe.cancel();
      const position = store.position(location.owner, location.year, location.id);
      const before = locationText();
      location.position = ready() ? resolvePosition(parsha(), position) : position;
      pendingScroll = true;
      if (app.tab() !== 'chumash') return;
      app.refresh();
      // It may only have been the choice of commentary.
      if (locationText() !== before) app.announce(`Moved to where you last read. ${locationText()}.`);
    },
    /** Saves text for offline reading before it is needed. Rejects if any of it couldn't be saved. */
    async prefetch(ids) {
      for (const id of ids) await loader.save(id);
    },
    resume: owner => store.resume(owner),
    forget: () => store.forget(),
  };
}
