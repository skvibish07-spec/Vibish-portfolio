// The splitter. Real DOM text in, the same text out, cut into lines, words
// and characters that can be moved.
//
//   const s = text.split(element, { by: 'lines,words,chars', onSplit(s) { ... } });
//   s.lines  s.words  s.chars  s.masks      arrays of elements
//   s.revert()                              put the original nodes back
//
// Rules it keeps:
//   - nothing is measured before the fonts are ready (line breaks would be wrong);
//   - only lines get a clipping mask (one wrapper per line, not per letter);
//   - the words stay real text: selectable, searchable, and read as written.
//     When characters are split, screen readers get the whole text once from a
//     visually hidden copy and the pieces are hidden from them (unless the text
//     holds links, which must stay reachable: then the pieces are left alone);
//   - inline elements (a, em, strong ...) survive, cloned per line they span;
//   - when the element's width changes it is split again and `onSplit` runs again.

const STYLE = `
.st-mask{display:block;overflow:hidden;padding:.14em .06em .2em;margin:-.14em -.06em -.2em}
.st-line{display:block;position:relative;white-space:nowrap}
.st-word{display:inline-block;white-space:nowrap}
.st-char{display:inline-block}
.st-sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;-webkit-user-select:none;user-select:none}
`;

let styled = false;
function style() {
  if (styled || typeof document === 'undefined') return;
  styled = true;
  if (document.getElementById('stage-text-style')) return;
  const s = document.createElement('style');
  s.id = 'stage-text-style';
  s.textContent = STYLE;
  document.head.appendChild(s);
}

const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
const letters = (word) => (segmenter ? Array.from(segmenter.segment(word), (s) => s.segment) : Array.from(word));

const active = new WeakMap();

/** Resolves once the page's fonts have loaded (at once where the API is missing). */
export function fontsReady() {
  return typeof document !== 'undefined' && document.fonts && document.fonts.ready ? document.fonts.ready.catch(() => {}) : Promise.resolve();
}

class Split {
  constructor(el, options) {
    this.el = el;
    const by = String(options.by || 'lines,words');
    this.wantChars = /char/.test(by);
    this.wantLines = /line/.test(by) || options.mask !== false;
    this.mask = options.mask !== false;
    this.onSplit = options.onSplit || null;
    this.lines = []; this.words = []; this.chars = []; this.masks = [];
    this.text = '';
    this.done = false;
    this.reverted = false;
    this._original = null;
    this._width = 0;
    this._timer = 0;
    this._observer = null;
    this.ready = fontsReady().then(() => { if (!this.reverted) this._run(); return this; });
  }

  /** Flatten the original nodes into words, spaces and forced breaks, each with its chain of inline parents. */
  _tokens(nodes, chain, out) {
    for (const node of nodes) {
      if (node.nodeType === 3) {
        const parts = node.nodeValue.split(/(\s+)/);
        for (const part of parts) {
          if (!part) continue;
          if (/^\s+$/.test(part)) { if (out.length && out[out.length - 1].type !== 'space' && out[out.length - 1].type !== 'break') out.push({ type: 'space', chain }); }
          else out.push({ type: 'word', text: part, chain, el: null });
        }
      } else if (node.nodeType === 1) {
        if (node.tagName === 'BR') out.push({ type: 'break', chain });
        else this._tokens(node.childNodes, chain.concat(node), out);
      }
    }
    return out;
  }

  /** Append tokens to a container, opening and closing clones of their inline parents as needed. */
  _emit(container, tokens) {
    const open = [];
    const parentFor = (chain) => {
      let keep = 0;
      while (keep < open.length && keep < chain.length && open[keep].src === chain[keep]) keep++;
      open.length = keep;
      for (let i = keep; i < chain.length; i++) {
        const node = chain[i].cloneNode(false);
        node.removeAttribute('id');
        (open.length ? open[open.length - 1].node : container).appendChild(node);
        open.push({ src: chain[i], node });
      }
      return open.length ? open[open.length - 1].node : container;
    };
    for (const t of tokens) {
      if (t.type === 'word') parentFor(t.chain).appendChild(t.el);
      else if (t.type === 'space') (open.length ? open[open.length - 1].node : container).appendChild(document.createTextNode(' '));
      else container.appendChild(document.createElement('br'));
    }
  }

  _run() {
    style();
    const el = this.el;
    if (!this._original) {
      this._original = [...el.childNodes];
      this.text = el.textContent.replace(/\s+/g, ' ').trim();
      this._label = el.getAttribute('aria-label');
    }
    const tokens = this._tokens(this._original, [], []);
    while (tokens.length && tokens[tokens.length - 1].type === 'space') tokens.pop();
    const hasLink = this._original.some((n) => n.nodeType === 1 && (n.tagName === 'A' || n.querySelector('a, button')));
    this.lines = []; this.words = []; this.chars = []; this.masks = [];

    // 1. Words (and letters) in place, so the browser breaks the lines itself.
    for (const t of tokens) {
      if (t.type !== 'word') continue;
      const w = document.createElement('span');
      w.className = 'st-word';
      if (this.wantChars) {
        for (const ch of letters(t.text)) {
          const c = document.createElement('span');
          c.className = 'st-char';
          c.textContent = ch;
          w.appendChild(c);
          this.chars.push(c);
        }
      } else w.textContent = t.text;
      t.el = w;
      this.words.push(w);
    }
    const flat = document.createDocumentFragment();
    this._emit(flat, tokens);
    el.replaceChildren(flat);

    // 2. Read where the lines broke, then wrap each line.
    let visual = el;
    if (this.wantLines) {
      const rows = [];
      let row = null, last = null, forced = false;
      for (const t of tokens) {
        if (t.type === 'break') { forced = true; continue; }
        if (t.type === 'space') { if (row) row.push(t); continue; }
        const r = t.el.getBoundingClientRect();
        if (!row || forced || Math.abs(r.top - last.top) > Math.max(r.height, last.height) * 0.5) { row = []; rows.push(row); }
        forced = false;
        row.push(t);
        last = r;
      }
      const frag = document.createDocumentFragment();
      for (const r of rows) {
        while (r.length && r[r.length - 1].type === 'space') r.pop();
        const line = document.createElement('span');
        line.className = 'st-line';
        this._emit(line, r);
        if (this.mask) {
          const m = document.createElement('span');
          m.className = 'st-mask';
          m.appendChild(line);
          frag.appendChild(m);
          this.masks.push(m);
        } else frag.appendChild(line);
        this.lines.push(line);
      }
      el.replaceChildren(frag);
    }

    // 3. Screen readers: when letters are split, read the sentence once and skip the pieces.
    if (this.wantChars && !hasLink) {
      const wrap = document.createElement('span');
      wrap.setAttribute('aria-hidden', 'true');
      wrap.style.display = 'contents';
      wrap.append(...el.childNodes);
      const sr = document.createElement('span');
      sr.className = 'st-sr';
      sr.textContent = this.text;
      el.replaceChildren(sr, wrap);
      visual = wrap;
    }
    this.visual = visual;
    this.done = true;
    this._width = el.getBoundingClientRect().width;
    if (!this._observer && typeof ResizeObserver === 'function') {
      this._observer = new ResizeObserver((entries) => {
        const w = entries[0].contentRect.width;
        if (Math.abs(w - this._lastWidth) < 0.5) return;
        const first = this._lastWidth == null;
        this._lastWidth = w;
        if (first) return;
        clearTimeout(this._timer);
        this._timer = setTimeout(() => { if (!this.reverted) this.resplit(); }, 150);
      });
      this._observer.observe(el);
    }
    if (this.onSplit) this.onSplit(this);
  }

  /** Split again from the original nodes (after a resize, or after you changed the layout). */
  resplit() {
    if (this.reverted || !this._original) return this;
    this._run();
    return this;
  }

  /** Put the original nodes back and stop watching. */
  revert() {
    if (this.reverted) return;
    this.reverted = true;
    clearTimeout(this._timer);
    if (this._observer) { this._observer.disconnect(); this._observer = null; }
    if (this._original) this.el.replaceChildren(...this._original);
    this.lines = []; this.words = []; this.chars = []; this.masks = [];
    if (active.get(this.el) === this) active.delete(this.el);
  }
}

/**
 * text.split(element, options)
 *   by       'lines,words'   any of lines, words, chars
 *   mask     true            wrap each line in a clipping mask
 *   onSplit  fn(split)       runs after the first split and after every re-split: build your motion here
 * Splitting waits for the fonts; `split.ready` resolves when it has happened. An element is never
 * split twice: a second call reverts the first.
 */
export function split(element, options = {}) {
  const el = typeof element === 'string' ? document.querySelector(element) : element;
  if (!el) throw new Error(`Stage text: no element for "${element}"`);
  const before = active.get(el);
  if (before) before.revert();
  const s = new Split(el, options);
  active.set(el, s);
  return s;
}
