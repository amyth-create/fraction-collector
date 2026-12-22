// M0 spike A: text-selection highlights on top of the stock PDF.js viewer.
//
// The viewer runs unmodified in an iframe (../pdfjs/web/viewer.html). This
// script reads its selection, stores highlights in PDF coordinates, and draws
// them back onto the pages. It runs inside the Android WebView
// (window.AndroidBridge present) and in a desktop browser for testing
// (no bridge; highlights kept in sessionStorage).

const params = new URLSearchParams(location.search);
const fileUrl = params.get('file') || new URL('../sample/sample.pdf', location.href).pathname;
const docKey = params.get('doc') || fileUrl;
const bridge = window.AndroidBridge ?? null;

// Plan section 7.3: each colour has a fixed meaning and adds a tag.
const COLOUR_TAG = { yellow: 'method', green: 'result', red: 'disagree', blue: 'follow-up' };

// Stylesheet for the highlight marks, added to the viewer's document as a
// file because the viewer's Content Security Policy blocks inline CSS.
const LAYER_CSS_URL = new URL('viewer-layer.css', import.meta.url).href;

const frame = document.getElementById('viewerFrame');
const messageEl = document.getElementById('message');

let highlights = [];
let lastSelection = null;       // most recent non-empty selection, with a timestamp
let app = null;                 // the viewer's PDFViewerApplication
let frameWin = null;
let frameDoc = null;

function fail(where, err) {
  const text = `${where}: ${err?.message ?? err}`;
  messageEl.textContent = text;
  console.error(text, err);
  bridge?.onError(text);
}

// ---------------------------------------------------------------- storage

function loadStored() {
  try {
    const raw = bridge ? bridge.getHighlights(docKey) : sessionStorage.getItem('hl:' + docKey);
    return raw ? JSON.parse(raw) : [];
  } catch (err) {
    console.warn('No stored highlights', err);
    return [];
  }
}

function saveLocal() {
  if (bridge) return;             // Kotlin is the store on the device
  try {
    sessionStorage.setItem('hl:' + docKey, JSON.stringify(highlights));
  } catch { /* storage may be unavailable; the page still works */ }
}

function nextId() {
  const max = highlights.reduce((m, h) => Math.max(m, Number(h.id.slice(2)) || 0), 0);
  return 'h-' + String(max + 1).padStart(4, '0');
}

// ---------------------------------------------------------------- selection

function normaliseQuote(text) {
  return text.replace(/\s+/g, ' ').trim();
}

/** Inner box of every page near the screen, in the viewer's client coordinates. */
function pageBoxes() {
  const viewer = app.pdfViewer;
  const boxes = [];
  for (let i = 0; i < viewer.pagesCount; i++) {
    const view = viewer.getPageView(i);
    if (!view?.div || !view.viewport) continue;
    const r = view.div.getBoundingClientRect();
    if (r.bottom < -2000 || r.top > frameWin.innerHeight + 2000) continue;
    boxes.push({
      page: i + 1,
      view,
      left: r.left + view.div.clientLeft,
      top: r.top + view.div.clientTop,
      width: view.div.clientWidth,
      height: view.div.clientHeight,
    });
  }
  return boxes;
}

/** Joins rectangles [page, x1, y1, x2, y2] that sit on one text line and touch or nearly touch. */
function mergeLineRects(rects) {
  const sorted = rects.slice().sort((a, b) => (b[4] - a[4]) || (a[1] - b[1]));
  const out = [];
  for (const r of sorted) {
    const target = out.find(prev => {
      const overlap = Math.min(prev[4], r[4]) - Math.max(prev[2], r[2]);
      const minH = Math.min(prev[4] - prev[2], r[4] - r[2]);
      // Horizontal distance: negative when the two overlap. A column gutter is
      // far wider than 0.6 of a line height, so columns are never joined.
      const gap = Math.max(prev[1], r[1]) - Math.min(prev[3], r[3]);
      return overlap > 0.6 * minH && gap < 0.6 * minH;
    });
    if (target) {
      target[1] = Math.min(target[1], r[1]);
      target[2] = Math.min(target[2], r[2]);
      target[3] = Math.max(target[3], r[3]);
      target[4] = Math.max(target[4], r[4]);
    } else {
      out.push(r.slice());
    }
  }
  return out;
}

/**
 * Reads the current text selection in the viewer.
 * Returns { quote, page, rects } where each rect is [page, x1, y1, x2, y2]
 * in PDF points (origin bottom-left), so it does not depend on zoom.
 */
function captureSelection() {
  if (!app?.pdfViewer || !frameDoc) return null;
  const sel = frameDoc.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!app.pdfViewer.viewer.contains(range.commonAncestorContainer)) return null;
  const quote = normaliseQuote(sel.toString());
  if (!quote) return null;

  const boxes = pageBoxes();
  const byPage = new Map();
  for (const r of range.getClientRects()) {
    if (r.width < 1 || r.height < 1) continue;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const box = boxes.find(b => cx >= b.left && cx <= b.left + b.width && cy >= b.top && cy <= b.top + b.height);
    if (!box) continue;
    if (r.height > box.height * 0.2) continue;   // filler elements, not a text line
    const vp = box.view.viewport;
    const [ax, ay] = vp.convertToPdfPoint(r.left - box.left, r.top - box.top);
    const [bx, by] = vp.convertToPdfPoint(r.right - box.left, r.bottom - box.top);
    const rect = [box.page, Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
    if (!byPage.has(box.page)) byPage.set(box.page, []);
    byPage.get(box.page).push(rect);
  }
  if (byPage.size === 0) return null;

  const pages = [...byPage.keys()].sort((a, b) => a - b);
  const rects = pages.flatMap(p => mergeLineRects(byPage.get(p)))
    .map(r => [r[0], ...r.slice(1).map(v => Math.round(v * 100) / 100)]);
  return { quote, page: pages[0], rects };
}

let selectionTimer = 0;
function onSelectionChange() {
  clearTimeout(selectionTimer);
  selectionTimer = setTimeout(() => {
    const captured = captureSelection();
    if (captured) lastSelection = { ...captured, at: Date.now() };
  }, 120);
}

// ---------------------------------------------------------------- highlights

function drawPage(pageNumber) {
  const view = app?.pdfViewer?.getPageView(pageNumber - 1);
  if (!view?.div || !view.viewport) return;
  let layer = view.div.querySelector(':scope > .hlLayer');
  if (!layer) {
    layer = frameDoc.createElement('div');
    layer.className = 'hlLayer';
    view.div.append(layer);
  }
  layer.replaceChildren();
  const { width, height } = view.viewport;
  for (const h of highlights) {
    for (const [page, x1, y1, x2, y2] of h.rects) {
      if (page !== pageNumber) continue;
      // Two point conversions: PDF.js 6 no longer has convertToViewportRectangle.
      const [a, b] = view.viewport.convertToViewportPoint(x1, y1);
      const [c, d] = view.viewport.convertToViewportPoint(x2, y2);
      const mark = frameDoc.createElement('div');
      mark.className = h.colour;
      mark.dataset.id = h.id;
      mark.style.left = (Math.min(a, c) / width * 100) + '%';
      mark.style.top = (Math.min(b, d) / height * 100) + '%';
      mark.style.width = (Math.abs(c - a) / width * 100) + '%';
      mark.style.height = (Math.abs(d - b) / height * 100) + '%';
      layer.append(mark);
    }
  }
}

function drawAll() {
  for (let p = 1; p <= (app?.pdfViewer?.pagesCount ?? 0); p++) drawPage(p);
}

function renderPanel() {
  document.getElementById('hlCount').textContent = String(highlights.length);
  const list = document.getElementById('hlList');
  list.replaceChildren();
  for (const h of highlights) {
    const li = document.createElement('li');
    const code = document.createElement('code');
    code.textContent = `^${h.id} p.${h.page} #${h.tags[0]} ${h.rects.length} rects `;
    li.append(code, document.createTextNode(`"${h.quote.length > 140 ? h.quote.slice(0, 140) + '...' : h.quote}"`));
    list.append(li);
  }
}

function highlightSelection(colour) {
  if (!COLOUR_TAG[colour]) return null;
  const fresh = captureSelection();
  // On Android the selection can collapse just before this runs, so fall back
  // to the last selection seen in the past 30 seconds.
  const picked = fresh ?? (lastSelection && Date.now() - lastSelection.at < 30000 ? lastSelection : null);
  if (!picked) {
    messageEl.textContent = 'Select some text first.';
    return null;
  }
  messageEl.textContent = '';
  const now = new Date().toISOString();
  const h = {
    id: nextId(),
    page: picked.page,
    quote: picked.quote,
    rects: picked.rects,
    colour,
    tags: [COLOUR_TAG[colour]],
    note: '',
    created: now,
    modified: now,
  };
  highlights.push(h);
  lastSelection = null;
  frameDoc.getSelection()?.removeAllRanges();
  for (const p of new Set(h.rects.map(r => r[0]))) drawPage(p);
  renderPanel();
  saveLocal();
  bridge?.onHighlight(docKey, JSON.stringify(h));
  return h;
}

function clearAll() {
  highlights = [];
  drawAll();
  renderPanel();
  saveLocal();
  bridge?.clearHighlights(docKey);
}

// ---------------------------------------------------------------- start

function wireToolbar() {
  for (const btn of document.querySelectorAll('#toolbar .hl')) {
    // Keep the text selected while the button is pressed.
    btn.addEventListener('pointerdown', e => e.preventDefault());
    btn.addEventListener('click', () => highlightSelection(btn.dataset.colour));
  }
  document.getElementById('clearAll').addEventListener('click', clearAll);
}

/** The viewer announces itself to its parent page before it reads its options. */
function configureViewer(event) {
  const options = event.detail?.source?.PDFViewerApplicationOptions;
  if (!options) return;
  const wanted = {
    disablePreferences: true,       // do not restore zoom and position from a previous session
    disableHistory: true,
    defaultZoomValue: 'page-width',
    sidebarViewOnLoad: 0,
    annotationEditorMode: -1,       // the viewer's own drawing and highlight tools stay off
    enableScripting: false,
    externalLinkTarget: 2,
  };
  for (const [name, value] of Object.entries(wanted)) {
    try {
      options.set(name, value);
    } catch (err) {
      console.warn(`viewer option ${name} not accepted`, err);
    }
  }
}

async function onFrameLoaded() {
  frameWin = frame.contentWindow;
  frameDoc = frame.contentDocument;
  app = frameWin.PDFViewerApplication;
  if (!app) throw new Error('PDFViewerApplication not found in the viewer frame');
  await app.initializedPromise;

  const link = frameDoc.createElement('link');
  link.rel = 'stylesheet';
  link.href = LAYER_CSS_URL;
  frameDoc.head.append(link);

  const started = performance.now();
  app.eventBus.on('pagerendered', evt => drawPage(evt.pageNumber));
  app.eventBus.on('textlayerrendered', evt => drawPage(evt.pageNumber));
  frameDoc.addEventListener('selectionchange', onSelectionChange);

  const ready = () => {
    drawAll();
    const info = {
      pdfjs: frameWin.pdfjsLib?.version ?? 'unknown',
      pages: app.pagesCount,
      loadMs: Math.round(performance.now() - started),
      storedHighlights: highlights.length,
    };
    console.log('viewer ready', JSON.stringify(info));
    bridge?.onReady(JSON.stringify(info));
  };
  if (app.pdfDocument && app.pdfViewer.pagesCount > 0) ready();
  else app.eventBus.on('pagesinit', ready, { once: true });
}

// Called by Kotlin from the native selection toolbar, and handy for tests.
window.readerApi = {
  highlightSelection,
  captureSelection,
  clearAll,
  getHighlights: () => highlights,
  getApp: () => app,
};

wireToolbar();
highlights = loadStored();
renderPanel();
document.addEventListener('webviewerloaded', configureViewer);
frame.addEventListener('load', () => onFrameLoaded().catch(err => fail('Viewer failed to start', err)));
frame.src = '../pdfjs/web/viewer.html?file=' + encodeURIComponent(fileUrl);
