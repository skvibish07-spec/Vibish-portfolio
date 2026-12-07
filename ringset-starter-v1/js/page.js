// Ringset demo: everything on the page that is not the WebGL film. Download labels, travel links,
// copy buttons, tabs, the ring counter, the chapter list and their pacing, then the start.
import { stage, joins, setRackSelection, pressDrives } from './world.js';

const TITLE = document.title;
// Page behaviour that is not the film: download labels, travel links, tabs, copy buttons.
const root = document.documentElement;
const ua = (navigator.userAgentData && navigator.userAgentData.platform || navigator.platform || navigator.userAgent || '').toLowerCase();
const uaFull = navigator.userAgent.toLowerCase();
const osKey = /android|iphone|ipad/.test(uaFull) ? 'mobile' : /mac/.test(ua) ? 'mac' : /win/.test(ua) ? 'windows' : /linux/.test(ua) ? 'linux' : 'other';
const osName = { mac: 'macOS', windows: 'Windows', linux: 'Linux' }[osKey];
document.querySelectorAll('[data-download]').forEach((a) => { if (osName) a.textContent = `Download for ${osName}`; });

document.addEventListener('click', (e) => {
  const link = e.target.closest('[data-travel-to]');
  if (!link) return;
  const id = link.getAttribute('data-travel-to');
  if (!stage.chapters.get(id)) return;
  e.preventDefault();
  stage.goTo(id, { duration: 1.2 });
});

const live = document.querySelector('[data-live]');
function say(words) { if (live) live.textContent = words; }

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-copy]');
  if (!btn) return;
  const code = btn.parentElement.querySelector('code');
  const words = code ? code.textContent : '';
  const reset = btn.textContent;
  try {
    await navigator.clipboard.writeText(words);
    btn.textContent = 'Copied';
    say('Copied to clipboard.');
  } catch (err) {
    const range = document.createRange();
    range.selectNodeContents(code);
    const sel = window.getSelection();
    sel.removeAllRanges(); sel.addRange(range);
    btn.textContent = 'Select and copy';
    say('Copy was refused. The command is selected, press copy on your keyboard.');
  }
  setTimeout(() => { btn.textContent = reset === 'Copied' || reset === 'Select and copy' ? 'Copy' : reset; }, 2000);
});

// One tablist script for the cutter rack and the install list.
const tabListeners = [];
function tabs(list, onChange) {
  const tabEls = [...list.querySelectorAll('[role=tab]')];
  const choose = (tab, focus) => {
    tabEls.forEach((t) => {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute('aria-controls'));
      if (panel) panel.hidden = !on;
    });
    if (focus) tab.focus();
    onChange && onChange(tabEls.indexOf(tab), tab);
  };
  list.addEventListener('click', (e) => { const t = e.target.closest('[role=tab]'); if (t) choose(t); });
  list.addEventListener('keydown', (e) => {
    const i = tabEls.indexOf(document.activeElement);
    if (i < 0) return;
    let n = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') n = (i + 1) % tabEls.length;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') n = (i - 1 + tabEls.length) % tabEls.length;
    if (e.key === 'Home') n = 0;
    if (e.key === 'End') n = tabEls.length - 1;
    if (n !== null) { e.preventDefault(); choose(tabEls[n], true); }
  });
  return { choose: (i) => choose(tabEls[i]) };
}

const ringCount = document.querySelector('[data-ring-count]');
stage.onFrame(() => {
  if (!ringCount) return;
  const n = String(Math.floor(stage.scroll.y / 95)).padStart(4, '0');
  if (ringCount.textContent !== n) ringCount.textContent = n;
}, { rate: 10 });

document.addEventListener('visibilitychange', () => {
  document.title = document.hidden ? 'Your torch is still on' : TITLE;
});



// the-rock-face
stage.chapter('the-rock-face', { room: 'face', length: 1.6, pin: true, still: 0.4 });


// the-cutterhead
stage.chapter('the-cutterhead', { room: 'face', length: 2.2, still: 0.45 });


// one-stroke-one-ring
stage.chapter('one-stroke-one-ring', { room: 'bore', length: 2.2, still: 0.9 });


// picture-in-the-wall
stage.chapter('picture-in-the-wall', { room: 'bore', length: 1.6, still: 0.5 });


// the-tariff-board
stage.chapter('the-tariff-board', { room: null, still: 0.5 });
joins.dom(stage);


// cutter-change
stage.chapter('cutter-change', { room: 'bore', length: 1.6, still: 0.5 });
tabs(document.querySelector('.cc-tabs'), (i) => setRackSelection(i));


// sprayed-on-the-wall
stage.chapter('sprayed-on-the-wall', { room: 'bore', length: 2, still: 0.3 });


// six-drives
stage.chapter('six-drives', { room: 'drives', length: 2, still: 0.25 });


// one-button
stage.chapter('one-button', { room: 'drives', length: 1.4, still: 0.85 });
const prBtn = document.querySelector('[data-demo-pr]');
prBtn?.addEventListener('click', () => {
  prBtn.textContent = 'This one is only for show.';
  prBtn.style.fontSize = 'clamp(16px, 2.3vh, 22px)';
  say('This button is a demonstration and does nothing.');
  pressDrives();
});


// the-empty-cab
stage.chapter('the-empty-cab', { room: 'cab', length: 2, still: 0.5 });


// breakthrough
stage.chapter('breakthrough', { room: 'portal', length: 3.5, pin: true, still: 0.55 });


// every-way-out
stage.chapter('every-way-out', { room: 'portal', still: 0.7 });
const osTabs = tabs(document.querySelector('.ew-tabs'));
if (osKey === 'mac') osTabs.choose(1);
else if (osKey === 'linux') osTabs.choose(2);
else if (osKey === 'other' || osKey === 'mobile') osTabs.choose(3);


// builders-plate
stage.chapter('builders-plate', { room: 'portal', length: 1.3, still: 0.8 });


stage.start();
