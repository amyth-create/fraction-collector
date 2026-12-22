// The PDF surface. Runs the stock PDF.js viewer in an iframe with its toolbar
// hidden, and adds: text-selection capture, drawing of saved marks, a drag box
// for figures, tap-to-pin notes, and cropping a region of a page to an image.
//
// All positions are stored in PDF points (origin bottom-left), so they do not
// depend on zoom or screen size.

const LAYER_CSS_URL = new URL('../css/viewer-layer.css', import.meta.url).href;
const VIEWER_URL = new URL('../pdfjs/web/viewer.html', import.meta.url).href;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round2 = v => Math.round(v * 100) / 100;

const LIGATURES = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st' };

/**
 * Selected PDF text as one clean line: a word hyphenated across a line break
 * is joined ("com-\npile" -> "compile"), ligatures become plain letters, and
 * runs of white space collapse. The user can still edit the quote afterwards.
 */
function cleanQuote(text) {
  return text
    .replace(/(\p{Ll})-\s*\n\s*(\p{Ll})/gu, '$1$2')
    .replace(/[ﬀ-ﬆ]/g, ch => LIGATURES[ch] ?? ch)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {HTMLIFrameElement} frame
 * @param {object} host callbacks:
 *   annotations() -> array            current paper's annotations
 *   onSelection(sel | null)           text selection changed
 *   onPage(page, pages), onScale(scale)
 *   onTap(id)                         an existing mark was tapped
 *   onRegion({ page, rect })          a figure box was drawn
 *   onPin({ page, point })            the page was tapped with the Note tool
 *   onFind({ current, total, notFound })
 *   onEscape()
 */
export function createReader(frame, host) {
  let app = null;        // the viewer's PDFViewerApplication
  let win = null;
  let doc = null;
  let mode = 'select';   // 'select' | 'figure' | 'note'
  let blobUrl = null;
  let band = null;       // figure box being drawn
  let selectionTimer = 0;

  // ---------------------------------------------------------------- start

  document.addEventListener('webviewerloaded', event => {
    // The viewer announces itself to its parent page before it reads its options.
    const options = event.detail?.source?.PDFViewerApplicationOptions;
    if (!options) return;
    const wanted = {
      defaultUrl: '',                 // open nothing until the user picks a paper
      disablePreferences: true,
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
  });

  const ready = new Promise((resolve, reject) => {
    frame.addEventListener('load', () => start().then(resolve, reject), { once: true });
  });
  frame.classList.add('loading');
  frame.src = VIEWER_URL + '?file=';

  async function start() {
    win = frame.contentWindow;
    doc = frame.contentDocument;
    app = win.PDFViewerApplication;
    if (!app) throw new Error('PDFViewerApplication not found in the viewer frame');
    await app.initializedPromise;

    await new Promise(resolve => {
      const link = doc.createElement('link');
      link.rel = 'stylesheet';
      link.href = LAYER_CSS_URL;
      link.onload = link.onerror = resolve;
      doc.head.append(link);
    });
    frame.classList.remove('loading');

    const bus = app.eventBus;
    bus.on('pagerendered', evt => drawPage(evt.pageNumber));
    bus.on('textlayerrendered', evt => drawPage(evt.pageNumber));
    bus.on('pagesinit', () => {
      drawAll();
      host.onPage?.(app.page, app.pagesCount);
      host.onScale?.(app.pdfViewer.currentScale);
    });
    bus.on('pagechanging', evt => host.onPage?.(evt.pageNumber, app.pagesCount));
    bus.on('scalechanging', evt => host.onScale?.(evt.scale));
    bus.on('updatefindmatchescount', evt => host.onFind?.({ ...evt.matchesCount, notFound: false }));
    bus.on('updatefindcontrolstate', evt => host.onFind?.({ ...evt.matchesCount, notFound: evt.state === 1 }));

    doc.addEventListener('selectionchange', onSelectionChange);
    doc.addEventListener('click', onClick);
    doc.addEventListener('pointerdown', onPointerDown);
    doc.addEventListener('pointermove', onPointerMove);
    doc.addEventListener('pointerup', onPointerUp);
    doc.addEventListener('pointercancel', cancelBand);
    doc.addEventListener('keydown', e => { if (e.key === 'Escape') host.onEscape?.(); });
  }

  // ---------------------------------------------------------------- documents

  /** Opens a PDF. Returns its stable id (the PDF fingerprint), page count and embedded title. */
  async function open(blob, name) {
    await ready;
    const previous = blobUrl;
    blobUrl = URL.createObjectURL(blob);
    await app.open({ url: blobUrl, originalUrl: encodeURIComponent(name || 'paper.pdf') });
    if (previous) URL.revokeObjectURL(previous);
    const pdf = app.pdfDocument;
    let title = '';
    try {
      const meta = await pdf.getMetadata();
      title = String(meta?.info?.Title ?? '').trim();
    } catch { /* no metadata; the file name is used instead */ }
    return { id: pdf.fingerprints[0], pages: pdf.numPages, title };
  }

  // ---------------------------------------------------------------- geometry

  const pageView = n => app?.pdfViewer?.getPageView(n - 1);

  function layerOf(n) {
    const view = pageView(n);
    if (!view?.div) return null;
    let layer = view.div.querySelector(':scope > .prLayer');
    if (!layer) {
      layer = doc.createElement('div');
      layer.className = 'prLayer';
      layer.dataset.page = String(n);
      view.div.append(layer);
    }
    return layer;
  }

  /** A point on screen (client coordinates of the viewer frame) -> PDF point on page n. */
  function toPdfPoint(n, clientX, clientY) {
    const layer = layerOf(n);
    const vp = pageView(n)?.viewport;
    if (!layer || !vp) return null;
    const box = layer.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return null;
    const [x, y] = vp.convertToPdfPoint(
      (clientX - box.left) / box.width * vp.width,
      (clientY - box.top) / box.height * vp.height,
    );
    return [round2(x), round2(y)];
  }

  // ---------------------------------------------------------------- text selection

  /** Inner box of every page near the screen, in the viewer's client coordinates. */
  function pageBoxes() {
    const viewer = app.pdfViewer;
    const boxes = [];
    for (let i = 0; i < viewer.pagesCount; i++) {
      const view = viewer.getPageView(i);
      if (!view?.div || !view.viewport) continue;
      const r = view.div.getBoundingClientRect();
      if (r.bottom < -2000 || r.top > win.innerHeight + 2000) continue;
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

  /** Reads the current text selection. Returns { quote, page, rects } or null. */
  function captureSelection() {
    if (!app?.pdfViewer || !doc) return null;
    const sel = doc.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!app.pdfViewer.viewer.contains(range.commonAncestorContainer)) return null;
    const quote = cleanQuote(sel.toString());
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
      .map(r => [r[0], ...r.slice(1).map(round2)]);
    return { quote, page: pages[0], rects };
  }

  function onSelectionChange() {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => {
      host.onSelection?.(mode === 'select' ? captureSelection() : null);
    }, 140);
  }

  function clearSelection() {
    doc?.getSelection()?.removeAllRanges();
  }

  // ---------------------------------------------------------------- drawing saved marks

  function drawPage(n) {
    const view = pageView(n);
    if (!view?.div || !view.viewport) return;
    const layer = layerOf(n);
    const vp = view.viewport;
    const keep = band?.layer === layer ? band.el : null;
    layer.replaceChildren();

    const add = (cls, a) => {
      const el = doc.createElement('div');
      el.className = `${cls} c-${a.colour}`;
      el.dataset.id = a.id;
      layer.append(el);
      return el;
    };
    const pct = (x, y) => {
      const [vx, vy] = vp.convertToViewportPoint(x, y);
      return [vx / vp.width * 100, vy / vp.height * 100];
    };
    const box = (el, x1, y1, x2, y2) => {
      const [a, b] = pct(x1, y1);
      const [c, d] = pct(x2, y2);
      el.style.left = Math.min(a, c) + '%';
      el.style.top = Math.min(b, d) + '%';
      el.style.width = Math.abs(c - a) + '%';
      el.style.height = Math.abs(d - b) + '%';
    };
    const at = (el, x, y) => {
      const [a, b] = pct(x, y);
      el.style.left = a + '%';
      el.style.top = b + '%';
    };

    for (const a of host.annotations()) {
      if (a.type === 'text') {
        for (const [page, x1, y1, x2, y2] of a.rects) {
          if (page === n) box(add('prMark', a), x1, y1, x2, y2);
        }
        const last = a.rects[a.rects.length - 1];
        if (a.note && last?.[0] === n) at(add('prDot', a), last[3], last[4]);
      } else if (a.type === 'figure' && a.page === n) {
        box(add('prRegion', a), ...a.rect);
      } else if (a.type === 'note' && a.page === n) {
        at(add('prPin', a), ...a.point);
      }
    }
    if (keep) layer.append(keep);
  }

  function drawAll() {
    for (let n = 1; n <= (app?.pdfViewer?.pagesCount ?? 0); n++) drawPage(n);
  }

  function redraw(pages) {
    if (!pages) return drawAll();
    for (const n of new Set(pages)) drawPage(n);
  }

  /** Which saved mark is under a PDF point? The smallest one wins, so text inside a figure box stays reachable. */
  function hitTest(n, x, y) {
    const slack = 2;
    let best = null;
    let bestArea = Infinity;
    for (const a of host.annotations()) {
      const rects = a.type === 'text' ? a.rects.filter(r => r[0] === n).map(r => r.slice(1))
        : a.type === 'figure' && a.page === n ? [a.rect]
        : [];
      for (const [x1, y1, x2, y2] of rects) {
        if (x < x1 - slack || x > x2 + slack || y < y1 - slack || y > y2 + slack) continue;
        const area = (x2 - x1) * (y2 - y1);
        if (area < bestArea) {
          best = a;
          bestArea = area;
        }
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- pointer: tap, pin, figure box

  function onClick(e) {
    const target = e.target instanceof win.Element ? e.target : null;
    if (!target) return;

    if (mode === 'note') {
      const layer = target.closest('.prLayer');
      if (!layer) return;
      const page = Number(layer.dataset.page);
      const point = toPdfPoint(page, e.clientX, e.clientY);
      if (point) host.onPin?.({ page, point });
      return;
    }
    if (mode !== 'select') return;

    const pin = target.closest('.prPin');
    if (pin) {
      host.onTap?.(pin.dataset.id);
      return;
    }
    const sel = doc.getSelection();
    if (sel && !sel.isCollapsed) return;            // the user is selecting text, not tapping
    const pageDiv = target.closest('.page');
    if (!pageDiv) return;
    const page = Number(pageDiv.dataset.pageNumber);
    const point = toPdfPoint(page, e.clientX, e.clientY);
    const hit = point && hitTest(page, point[0], point[1]);
    if (hit) host.onTap?.(hit.id);
  }

  function placeBand() {
    const { el, box, x0, y0, x1, y1 } = band;
    el.style.left = (Math.min(x0, x1) - box.left) / box.width * 100 + '%';
    el.style.top = (Math.min(y0, y1) - box.top) / box.height * 100 + '%';
    el.style.width = Math.abs(x1 - x0) / box.width * 100 + '%';
    el.style.height = Math.abs(y1 - y0) / box.height * 100 + '%';
  }

  function onPointerDown(e) {
    if (mode !== 'figure' || !e.isPrimary || e.button > 0) return;
    const layer = e.target instanceof win.Element ? e.target.closest('.prLayer') : null;
    if (!layer) return;
    e.preventDefault();
    cancelBand();
    const el = doc.createElement('div');
    el.className = 'prBand';
    layer.append(el);
    band = {
      el, layer,
      page: Number(layer.dataset.page),
      box: layer.getBoundingClientRect(),
      x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY,
      pointer: e.pointerId,
      done: false,
    };
    try {
      layer.setPointerCapture(e.pointerId);
    } catch { /* capture is a convenience; the drag still works on the document */ }
    placeBand();
  }

  function onPointerMove(e) {
    if (!band || band.done || e.pointerId !== band.pointer) return;
    band.x1 = clamp(e.clientX, band.box.left, band.box.right);
    band.y1 = clamp(e.clientY, band.box.top, band.box.bottom);
    placeBand();
  }

  function onPointerUp(e) {
    if (!band || band.done || e.pointerId !== band.pointer) return;
    const { page, x0, y0, x1, y1 } = band;
    if (Math.abs(x1 - x0) < 14 || Math.abs(y1 - y0) < 14) {
      cancelBand();                                  // a tap or a slip, not a box
      return;
    }
    const a = toPdfPoint(page, x0, y0);
    const b = toPdfPoint(page, x1, y1);
    if (!a || !b) {
      cancelBand();
      return;
    }
    band.done = true;                                // stays on screen until the app calls clearBand()
    const rect = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
    host.onRegion?.({ page, rect });
  }

  function cancelBand() {
    band?.el.remove();
    band = null;
  }

  function setMode(next) {
    mode = next;
    cancelBand();
    doc?.body.classList.toggle('prDraw', mode !== 'select');
    if (mode !== 'select') {
      clearSelection();
      host.onSelection?.(null);
    }
  }

  // ---------------------------------------------------------------- figure image

  /**
   * Renders one region of a page to a PNG, sharper than the screen copy.
   * rect is [x1, y1, x2, y2] in PDF points. Returns { dataUrl, width, height, ptWidth, ptHeight }.
   */
  async function renderRegion(n, rect) {
    const view = pageView(n);
    const rotation = view?.viewport?.rotation ?? 0;
    const page = await app.pdfDocument.getPage(n);
    const base = page.getViewport({ scale: 1, rotation });
    const [ax, ay] = base.convertToViewportPoint(rect[0], rect[1]);
    const [bx, by] = base.convertToViewportPoint(rect[2], rect[3]);
    const left = Math.min(ax, bx);
    const top = Math.min(ay, by);
    const ptWidth = Math.abs(bx - ax);
    const ptHeight = Math.abs(by - ay);

    // Aim for about 1600 px on the long side: enough for a slide or a printed page.
    const scale = clamp(1600 / Math.max(ptWidth, ptHeight), 1.5, 4);
    // The canvas belongs to the viewer's document: PDF.js loads the paper's
    // fonts there, and a canvas made in the parent page would draw empty boxes.
    const canvas = doc.createElement('canvas');
    canvas.width = Math.max(1, Math.round(ptWidth * scale));
    canvas.height = Math.max(1, Math.round(ptHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    try {
      const viewport = page.getViewport({ scale, rotation, offsetX: -left * scale, offsetY: -top * scale });
      await page.render({ canvasContext: ctx, viewport }).promise;
    } catch (err) {
      // Fall back to the pixels already on screen.
      console.warn('Region render failed, copying from the page canvas', err);
      const shown = view?.canvas ?? view?.div.querySelector('canvas');
      if (!shown) throw err;
      const k = shown.width / base.width;
      ctx.drawImage(shown, left * k, top * k, ptWidth * k, ptHeight * k, 0, 0, canvas.width, canvas.height);
    }
    return {
      dataUrl: canvas.toDataURL('image/png'),
      width: canvas.width,
      height: canvas.height,
      ptWidth: round2(ptWidth),
      ptHeight: round2(ptHeight),
    };
  }

  // ---------------------------------------------------------------- navigation

  /** Scrolls a saved mark into view and flashes it. */
  function goTo(a) {
    const anchor = a.type === 'text' ? [a.rects[0][1], a.rects[0][4]]
      : a.type === 'figure' ? [a.rect[0], a.rect[3]]
      : a.point;
    const page = a.type === 'text' ? a.rects[0][0] : a.page;
    app.pdfViewer.scrollPageIntoView({
      pageNumber: page,
      destArray: [null, { name: 'XYZ' }, Math.max(0, anchor[0] - 36), anchor[1] + 72, null],
      ignoreDestinationZoom: true,
    });
    setTimeout(() => flash(a.id), 250);
  }

  function flash(id) {
    const marks = doc.querySelectorAll(`.prLayer > [data-id="${CSS.escape(id)}"]`);
    for (const el of marks) {
      el.classList.remove('prFlash');
      void el.offsetWidth;                           // restart the animation
      el.classList.add('prFlash');
    }
  }

  const api = {
    ready,
    open,
    setMode,
    captureSelection,
    clearSelection,
    redraw,
    renderRegion,
    clearBand: cancelBand,
    goTo,
    get page() { return app?.page ?? 1; },
    get pages() { return app?.pagesCount ?? 0; },
    setPage(n) {
      if (app?.pdfViewer && Number.isFinite(n)) app.pdfViewer.currentPageNumber = clamp(Math.round(n), 1, app.pagesCount);
    },
    zoomIn: () => app?.zoomIn(),
    zoomOut: () => app?.zoomOut(),
    fitWidth() {
      if (app?.pdfViewer) app.pdfViewer.currentScaleValue = 'page-width';
    },
    find(query, { again = false, previous = false } = {}) {
      app?.eventBus.dispatch('find', {
        source: api,
        type: again ? 'again' : '',
        query,
        caseSensitive: false,
        entireWord: false,
        highlightAll: true,
        findPrevious: previous,
        matchDiacritics: false,
      });
    },
    findClose: () => app?.eventBus.dispatch('findbarclose', { source: api }),
    /** For tests and for the Android bridge. */
    get viewerApp() { return app; },
  };
  return api;
}
