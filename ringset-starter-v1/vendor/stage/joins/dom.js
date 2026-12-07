// DOM joins: how one DOM chapter becomes the next.
//
// A WebGL join divides the canvas between two rooms. A DOM join shapes the way
// a section of the page arrives over what is already on screen: over the fixed
// canvas (which the stage puts in its quiet state behind a DOM chapter) or over
// the section before it. Use from HTML, with dom.css linked:
//
//   <section data-chapter="notes" data-join="sheet"> ... </section>
//   <script type="module"> ... joins.dom(stage); stage.start(); </script>
//
// data-join            sheet | curve | band | pixels | inset | wedge | blinds | frame
// data-join-length     screens of scroll the join takes (default 1; the three wipes always take 1)
// data-join-from       wedge: left | right | centre.  inset: bottom | centre
// data-join-colours    band: up to four colours, the first nearest the content ("accent, ink")
// data-join-cells      pixels: "25x6" (columns x rows)
// data-join-slats      blinds: 12
// data-join-body       put on the one child that holds the section's content: it drifts on
//                      sheets and is held still by the wipes (added for you on wipes if missing)
// data-join-media      frame: the picture inside the frame, which pulls back as the frame opens
//
// CSS variables an author may set on the element: --join-ground (the section's
// colour), --join-radius, --join-drift, --join-curve, --join-band, --join-inset,
// --join-inset-x, --join-slant, --join-zoom, --join-colour (accent cells).
//
// Every join is driven by the same number the chapters use: 0 when the
// section's top edge is at the bottom of the screen, 1 when it reaches the top
// (for a chapter with joinLength 1 this is exactly the --enter the stage
// publishes). The engine writes it as --join, with --join-arc = sin(pi * join),
// and sets data-join-state to before | during | after. Only transform,
// clip-path, mask and opacity change, so nothing in the page moves: no layout
// shift. Scrolling back replays every join in reverse.
//
// Sheets (sheet, curve, band, pixels) arrive by the page's own scroll and only
// shape their leading edge. Wipes (inset, wedge, blinds) hold the section's
// content still while an edge passes over it, so the section before it scrolls
// away against a picture that does not move.
//
// Fallbacks: reduced motion and film or virtual scroll rest every join open.
// On touch screens the wipes become sheets (a finger scrolls the page on
// another thread, and a held picture would shake). With no WebGL the stage is
// off and the sections are a plain page: dom.css still gives them their ground.

const KINDS = ['sheet', 'curve', 'band', 'pixels', 'inset', 'wedge', 'blinds', 'frame'];
const WIPES = new Set(['inset', 'wedge', 'blinds']);
const LEADS = new Set(['curve', 'band', 'pixels']);
const PALETTE = { accent: 'var(--stage-accent)', paper: 'var(--stage-paper)', ink: 'var(--stage-ink)' };

/** What each DOM join looks like, for tools and docs. */
export const DOM_JOINS = {
  sheet: 'a panel slides up over the fixed canvas; rounded corners flatten as it arrives and its content drifts into place',
  curve: 'a sheet whose top edge is an arc that flattens as it arrives',
  band: 'stripes of colour rise ahead of the content, then fold away',
  pixels: 'the top edge breaks into a band of cells that fill from the bottom row up',
  inset: 'the content is held still and uncovered through a rounded window that widens to the full width',
  wedge: 'the content is held still and uncovered by a slanted or pointed edge',
  blinds: 'the content is held still and uncovered through slats that open one after another',
  frame: 'a picture frame opens from an inset to full size while the picture inside pulls back',
};

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const colourOf = (name) => PALETTE[name] || name;

function seeded(seed) {
  let s = (seed * 0x9e3779b1 + 0x2545f491) >>> 0;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

/** Document top of an element from its offset chain (transforms are ignored, so a held body does not disturb it). */
function documentTop(el) {
  let y = 0;
  for (let node = el; node; node = node.offsetParent) y += node.offsetTop;
  return y;
}

function buildLead(item, index) {
  const el = item.el;
  let lead = el.querySelector(':scope > .stage-join-lead');
  if (lead) lead.remove();
  lead = document.createElement('div');
  lead.className = 'stage-join-lead';
  lead.setAttribute('aria-hidden', 'true');
  if (item.kind === 'band') {
    const names = (el.getAttribute('data-join-colours') || 'accent, ink').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 4);
    // The first colour is nearest the content and on top; each one behind it is one band taller.
    names.forEach((name, i) => {
      const stripe = document.createElement('i');
      stripe.style.background = colourOf(name);
      stripe.style.setProperty('--n', String(i + 1));
      stripe.style.zIndex = String(names.length - i);
      lead.appendChild(stripe);
    });
  } else if (item.kind === 'pixels') {
    const m = /^(\d+)\s*x\s*(\d+)$/i.exec(el.getAttribute('data-join-cells') || '');
    const cols = m ? Math.min(Math.max(+m[1], 4), 60) : 25, rows = m ? Math.min(Math.max(+m[2], 2), 12) : 6;
    lead.style.setProperty('--cols', String(cols));
    lead.style.setProperty('--rows', String(rows));
    const rnd = seeded(index + 1);
    // Chance that a cell ever fills, top row to bottom row: sparse at the top, solid at the bottom.
    const chance = (r) => { const t = rows > 1 ? r / (rows - 1) : 1; return t >= 0.8 ? 1 : [0.1, 0.2, 0.5, 0.7][Math.min(Math.floor(t / 0.8 * 4), 3)]; };
    const cells = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = document.createElement('i');
        const on = rnd() < chance(r);
        if (on) {
          // Lower rows fill first; chance spreads each row out.
          const depth = rows > 1 ? (rows - 1 - r) / (rows - 1) : 0;
          cell.style.setProperty('--t', (0.08 + depth * 0.5 + rnd() * 0.34).toFixed(3));
          if (r < rows - 2) cells.push(cell);
        } else {
          cell.className = 'is-off';
        }
        lead.appendChild(cell);
      }
    }
    // Six cells in the accent colour, never in the two bottom rows.
    for (let n = 0; n < 6 && cells.length; n++) cells.splice(Math.floor(rnd() * cells.length), 1)[0].className = 'is-accent';
  }
  el.insertBefore(lead, el.firstChild);
  item.lead = lead;
}

/** The mask for blinds: one layer per slat, each opening from its own centre line, the lowest first. */
function blindsMask(body, slats) {
  const image = [], size = [], position = [];
  const stagger = 0.6;
  for (let k = 0; k < slats; k++) {
    const delay = slats > 1 ? (stagger * k) / (slats - 1) : 0;
    const open = `clamp(0px, (var(--join) * ${(1 + stagger).toFixed(2)} - ${delay.toFixed(3)}) * (var(--join-vh) / ${slats} + 1px), var(--join-vh) / ${slats} + 1px)`;
    image.push('linear-gradient(#000, #000)');
    size.push(`100% ${open}`);
    // Centre line of slat k, counted from the bottom of the screen.
    position.push(`0 calc(var(--join-vh) - (${k} + 0.5) * var(--join-vh) / ${slats} - (${open}) / 2)`);
  }
  // Everything below the first screen is always shown.
  image.push('linear-gradient(#000, #000)');
  size.push('100% max(0px, 100% - var(--join-vh))');
  position.push('0 var(--join-vh)');
  body.style.setProperty('--join-mask', image.join(', '));
  body.style.setProperty('--join-mask-size', size.join(', '));
  body.style.setProperty('--join-mask-position', position.join(', '));
}

/**
 * joins.dom(stage, { root: document, selector: '[data-join]' })
 * Finds the elements, builds what they need and drives them from the stage's
 * clock. Call it once, before or after stage.start(). Returns
 * { items, refresh(), dispose() }: refresh() after adding or removing sections.
 */
export function domJoins(stage, options = {}) {
  const root = options.root || document;
  const selector = options.selector || '[data-join]';
  const items = [];
  const made = [];              // nodes this module added, to remove on dispose
  let lastY = NaN, dirty = true, live = true;

  const mode = () => (stage.scroll ? stage.scroll.mode : 'page');
  const resting = () => stage.isStatic || stage.quality.reduced || mode() !== 'page';

  function scan() {
    release();
    const touch = stage.quality.touch;
    [...root.querySelectorAll(selector)].forEach((el, index) => {
      const kind = el.getAttribute('data-join');
      if (!KINDS.includes(kind)) return;
      // On touch screens a held picture would shake: the wipes arrive as sheets.
      const as = WIPES.has(kind) && touch ? 'sheet' : kind;
      const item = { el, kind: as, asked: kind, index, top: 0, height: 0, span: 1, body: null, lead: null, chapter: null, p: -1, state: '' };
      const id = el.getAttribute('data-chapter');
      item.chapter = id ? stage.chapters.get(id) : null;
      item.length = WIPES.has(as) ? 1 : Math.max(parseFloat(el.getAttribute('data-join-length')) || 1, 0.05);
      item.body = el.querySelector(':scope > [data-join-body]');
      if (WIPES.has(as) && !item.body) {
        // The wipes hold one child still, so the content needs one wrapper.
        const body = document.createElement('div');
        body.setAttribute('data-join-body', '');
        while (el.firstChild) body.appendChild(el.firstChild);
        el.appendChild(body);
        item.body = body;
        made.push({ wrap: body, in: el });
      }
      if (LEADS.has(as)) { buildLead(item, index); made.push({ node: item.lead }); }
      if (as === 'blinds') blindsMask(item.body, Math.min(Math.max(parseInt(el.getAttribute('data-join-slats'), 10) || 12, 2), 40));
      el.setAttribute('data-join-live', as);
      items.push(item);
    });
    measure();
  }

  function measure() {
    const vh = stage.chapters.vh || window.innerHeight;
    const view = window.innerHeight;
    for (const item of items) {
      const el = item.el;
      // A chapter's own numbers when it is one; the element's place in the document otherwise.
      item.top = item.chapter && item.chapter.el === el && item.chapter.top ? item.chapter.top : documentTop(el);
      item.height = el.offsetHeight;
      if (item.kind === 'frame') {
        // A frame is fully open when it is centred, or when its top reaches the top of the screen if it is taller.
        const rest = Math.max((view - item.height) / 2, 0);
        item.span = Math.max(view - rest, 1);
      } else {
        item.span = Math.max(item.length * vh, 1);
      }
      el.style.setProperty('--join-vh', view + 'px');
    }
    dirty = true;
  }

  function update() {
    if (!live) return;
    const scroll = stage.scroll;
    const y = scroll.dom != null ? scroll.dom : scroll.y;
    if (y === lastY && !dirty) return;
    lastY = y; dirty = false;
    const rest = resting();
    const view = window.innerHeight;
    for (const item of items) {
      // 0: the top edge is at the bottom of the screen. 1: it has travelled `span`.
      const p = rest ? 1 : clamp01((y + view - item.top) / item.span);
      const state = p <= 0 ? 'before' : p >= 1 ? 'after' : 'during';
      if (p !== item.p) {
        item.p = p;
        item.el.style.setProperty('--join', p.toFixed(4));
        item.el.style.setProperty('--join-arc', Math.sin(Math.PI * p).toFixed(4));
      }
      if (state === 'during' && item.body && WIPES.has(item.kind)) {
        // Hold the content where it will come to rest: at the top of the screen.
        item.body.style.setProperty('--join-shift', (y - item.top).toFixed(2) + 'px');
      }
      if (state !== item.state) { item.state = state; item.el.setAttribute('data-join-state', state); }
    }
  }

  function release() {
    for (const item of items) {
      const el = item.el;
      for (const name of ['data-join-live', 'data-join-state']) el.removeAttribute(name);
      for (const name of ['--join', '--join-arc', '--join-vh']) el.style.removeProperty(name);
      if (item.body) for (const name of ['--join-shift', '--join-mask', '--join-mask-size', '--join-mask-position']) item.body.style.removeProperty(name);
    }
    for (const m of made) {
      if (m.node) m.node.remove();
      else if (m.wrap && m.wrap.parentNode === m.in) { while (m.wrap.firstChild) m.in.insertBefore(m.wrap.firstChild, m.wrap); m.wrap.remove(); }
    }
    items.length = 0;
    made.length = 0;
  }

  const off = [
    stage.on('resize', measure),
    stage.on('fail', () => { live = false; release(); }),
    // After the stage's own work (order -100), before the draw (order 100).
    stage.onFrame(update, { order: 10 }),
  ];
  scan();

  return {
    items,
    refresh() { scan(); },
    dispose() { live = false; for (const fn of off) fn(); release(); },
  };
}
