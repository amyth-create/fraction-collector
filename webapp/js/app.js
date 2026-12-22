// Fraction Collector: the page around the PDF. Owns the current paper, the notes
// panel, the dialogs and the export. The PDF surface is in reader.js, storage
// in store.js, file formats in exporters.js.

import { PALETTE, store, prefs, loadTypes, saveTypes, defaultTypes, persistent } from './store.js';
import { createReader } from './reader.js';
import {
  buildMarkdown, buildMarkdownZip, buildDocx, previewOf, slugify, typeLabel, sortItems,
} from './exporters.js';

const $ = id => document.getElementById(id);
const SAMPLE_URL = 'pdfjs/web/compressed.tracemonkey-pldi-09.pdf';
const KIND = { text: 'Highlight', figure: 'Figure', note: 'Note' };

const state = {
  paper: null,                 // { id, name, title, pages, added, opened, seq, annotations }
  types: loadTypes(),          // colour -> { label, on }
  mode: 'select',
  filter: 'all',
  lastColour: prefs.get('lastColour', 'yellow'),
  selection: null,             // last text selection seen in the PDF
  editing: null,               // { ann, isNew, colour } while the editor is open
  exporting: {
    format: prefs.get('exFormat', 'md'),
    group: prefs.get('exGroup', 'type'),
    figures: prefs.get('exFigures', 'files'),
    include: new Set(),
  },
};

const reader = createReader($('viewerFrame'), {
  annotations: () => state.paper?.annotations ?? [],
  onSelection,
  onPage(page, pages) {
    if (document.activeElement !== $('pageInput')) $('pageInput').value = String(page);
    $('pageInput').max = String(pages);
    $('pageCount').textContent = `/ ${pages}`;
  },
  onScale(scale) {
    $('zoomLabel').textContent = `${Math.round(scale * 100)}%`;
  },
  onTap(id) {
    const ann = state.paper?.annotations.find(a => a.id === id);
    if (ann) openEditor(ann);
  },
  onRegion,
  onPin({ page, point }) {
    openEditor(draft('note', { page, point }), { isNew: true });
  },
  onFind({ current, total, notFound }) {
    $('searchCount').textContent = total ? `${current} of ${total}` : notFound ? 'No results' : '';
  },
  onEscape: () => setMode('select'),
});

// ------------------------------------------------------------ small helpers

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('aria-') || key === 'role') node.setAttribute(key, value);
    else node[key] = value;
  }
  node.append(...children.filter(c => c !== null && c !== undefined && c !== false));
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'ic');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

const label = colour => typeLabel(state.types, colour);
const nowIso = () => new Date().toISOString();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Colours the user has switched on, in palette order. */
function activeColours() {
  const on = PALETTE.map(p => p.key).filter(key => state.types[key]?.on);
  return on.length ? on : ['yellow'];
}

function defaultColour() {
  const on = activeColours();
  return on.includes(state.lastColour) ? state.lastColour : on[0];
}

function rememberColour(colour) {
  state.lastColour = colour;
  prefs.set('lastColour', colour);
}

function chip(colour, props = {}, count) {
  return el('button', { type: 'button', class: `chip c-${colour}`, dataset: { colour }, ...props },
    label(colour), count !== undefined && el('span', { class: 'n' }, String(count)));
}

function countsText(annotations) {
  const n = type => annotations.filter(a => a.type === type).length;
  const parts = [
    n('text') && plural(n('text'), 'highlight'),
    n('figure') && plural(n('figure'), 'figure'),
    n('note') && plural(n('note'), 'note'),
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No notes yet';
}

let toastTimer = 0;
function toast(text, { action, onAction, ms = 3600 } = {}) {
  clearTimeout(toastTimer);
  $('toastText').textContent = text;
  const btn = $('toastAction');
  btn.hidden = !action;
  btn.textContent = action ?? '';
  btn.onclick = action ? () => { $('toast').hidden = true; onAction(); } : null;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, ms);
}

/** Hands a finished file to the user. The Android app will route this to its own save dialog. */
function deliver(name, blob) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 20000);
}

// ------------------------------------------------------------ saving

let saveTimer = 0;
function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (!state.paper) return Promise.resolve();
  return store.putPaper(state.paper).catch(err => {
    console.error('Save failed', err);
    toast('Could not save to this device. Export your notes to keep them.');
  });
}

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 250);
}

function changed(pages) {
  reader.redraw(pages);
  renderPanel();
  saveSoon();
}

function nextId(prefix) {
  state.paper.seq += 1;
  return `${prefix}-${String(state.paper.seq).padStart(4, '0')}`;
}

// ------------------------------------------------------------ library

function showLibrary(show) {
  document.body.classList.toggle('show-library', show || !state.paper);
  const inLibrary = document.body.classList.contains('show-library');
  $('docTitle').textContent = inLibrary || !state.paper ? 'Fraction Collector' : state.paper.title;
  $('btnLibrary').setAttribute('aria-pressed', String(inLibrary && !!state.paper));
  if (inLibrary) {
    setMode('select');
    closeSearch();
    renderLibrary();
  }
}

let confirmDelete = null;
async function renderLibrary() {
  const papers = await store.listPapers();
  const list = $('paperList');
  list.replaceChildren();
  for (const p of papers) {
    const when = new Date(p.opened).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    const open = el('button', { type: 'button', class: 'paper-open' },
      el('span', { class: 'paper-name' }, p.title || p.name),
      el('span', { class: 'paper-meta' }, `${plural(p.pages, 'page')} · ${countsText(p.annotations)} · opened ${when}`));
    open.addEventListener('click', () => (p.id === state.paper?.id ? showLibrary(false) : openStored(p.id)));

    const asking = confirmDelete === p.id;
    const remove = asking
      ? el('button', { type: 'button', class: 'danger' }, 'Delete paper and notes')
      : el('button', { type: 'button', class: 'icon-btn', title: 'Delete', 'aria-label': `Delete ${p.title || p.name}` }, icon('trash'));
    remove.addEventListener('click', async () => {
      if (!asking) {
        confirmDelete = p.id;
        renderLibrary();
        return;
      }
      confirmDelete = null;
      await store.deletePaper(p.id);
      if (state.paper?.id === p.id) {
        state.paper = null;
        prefs.set('last', null);
        document.body.classList.add('no-doc');
        showLibrary(true);
      } else {
        renderLibrary();
      }
    });
    list.append(el('li', { class: 'paper' }, open, remove));
  }
  $('storageNote').textContent = persistent
    ? 'Papers and notes are stored on this device only.'
    : 'Storage is unavailable in this browser, so notes last only until the page is closed. Export before you leave.';
}

function cleanTitle(metaTitle, fileName) {
  const fromFile = fileName.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim() || 'Untitled paper';
  const t = (metaTitle ?? '').trim();
  if (t.length < 4 || /\.(docx?|tex|dvi|pdf|indd)$/i.test(t) || /^untitled/i.test(t)) return fromFile;
  return t;
}

async function openPaper(blob, name) {
  await saveNow();
  state.paper = null;                 // nothing is drawn on the new pages until its notes are loaded
  let info;
  try {
    info = await reader.open(blob, name);
  } catch (err) {
    console.error('Open failed', err);
    toast('That file could not be opened as a PDF.');
    showLibrary(true);
    return;
  }

  let paper = await store.getPaper(info.id);
  const now = nowIso();
  if (!paper) {
    paper = {
      id: info.id, name, title: cleanTitle(info.title, name), pages: info.pages,
      added: now, opened: now, seq: 0, annotations: [],
    };
  } else {
    paper.opened = now;
    paper.pages = info.pages;
  }
  try {
    if (!(await store.getFile(info.id))) await store.putFile(info.id, blob);
  } catch (err) {
    console.warn('The PDF itself could not be stored; notes still are', err);
  }

  state.paper = paper;
  state.filter = 'all';
  prefs.set('last', paper.id);
  await saveNow();

  document.body.classList.remove('no-doc');
  showLibrary(false);
  setMode('select');
  reader.redraw();
  renderPanel();
}

async function openStored(id) {
  const [record, blob] = await Promise.all([store.getPaper(id), store.getFile(id)]);
  if (!record || !blob) {
    toast('The PDF for that paper is no longer stored. Open the file again to see its notes.');
    return;
  }
  await openPaper(blob, record.name);
}

async function openSample() {
  try {
    const response = await fetch(SAMPLE_URL);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await openPaper(await response.blob(), 'sample-paper.pdf');
  } catch (err) {
    console.error('Sample failed', err);
    toast('The sample paper could not be loaded.');
  }
}

// ------------------------------------------------------------ tools and selection

const HINTS = {
  figure: 'Drag a box around a figure',
  note: 'Tap the page where the note belongs',
};

function setMode(mode) {
  state.mode = mode;
  for (const btn of $('tools').children) btn.setAttribute('aria-checked', String(btn.dataset.tool === mode));
  reader.setMode(mode);
  $('hint').hidden = mode === 'select';
  $('hintText').textContent = HINTS[mode] ?? '';
  if (mode !== 'select') hideSelBar();
}

let selHideTimer = 0;
function onSelection(sel) {
  clearTimeout(selHideTimer);
  if (sel && state.mode === 'select') {
    state.selection = sel;
    $('toast').hidden = true;
    $('selBar').hidden = false;
  } else {
    // A touch on a colour chip can collapse the selection just before the tap
    // arrives, so the bar and the last selection stay for a moment.
    selHideTimer = setTimeout(hideSelBar, 400);
  }
}

function hideSelBar() {
  clearTimeout(selHideTimer);
  state.selection = null;
  $('selBar').hidden = true;
}

function renderSelChips() {
  const box = $('selChips');
  box.replaceChildren();
  for (const colour of activeColours()) {
    const btn = chip(colour);
    btn.addEventListener('pointerdown', e => e.preventDefault());   // keep the text selected
    btn.addEventListener('click', () => addHighlight(colour));
    box.append(btn);
  }
}

function addHighlight(colour) {
  if (!state.paper) return;
  const sel = reader.captureSelection() ?? state.selection;
  if (!sel) return;
  const now = nowIso();
  const ann = {
    id: nextId('h'), type: 'text', page: sel.page, quote: sel.quote, rects: sel.rects,
    colour, note: '', created: now, modified: now,
  };
  state.paper.annotations.push(ann);
  rememberColour(colour);
  reader.clearSelection();
  hideSelBar();
  changed(ann.rects.map(r => r[0]));
  toast(`Highlighted as ${label(colour)}`, { action: 'Add note', onAction: () => openEditor(ann) });
}

function draft(type, fields) {
  const now = nowIso();
  return { id: null, type, colour: defaultColour(), note: '', created: now, modified: now, ...fields };
}

async function onRegion({ page, rect }) {
  try {
    const image = await reader.renderRegion(page, rect);
    openEditor(draft('figure', {
      page, rect, image: image.dataUrl,
      width: image.width, height: image.height, ptWidth: image.ptWidth, ptHeight: image.ptHeight,
    }), { isNew: true });
  } catch (err) {
    console.error('Figure capture failed', err);
    reader.clearBand();
    toast('That figure could not be captured. Try again.');
  }
}

// ------------------------------------------------------------ editor dialog

function openEditor(ann, { isNew = false } = {}) {
  state.editing = { ann, isNew, colour: ann.colour };
  $('editorTitle').textContent = isNew ? `New ${KIND[ann.type].toLowerCase()}` : KIND[ann.type];
  $('editorPage').textContent = `Page ${ann.page}`;

  $('editorImage').hidden = ann.type !== 'figure';
  if (ann.type === 'figure') $('editorImage').src = ann.image;
  $('editorQuoteField').hidden = ann.type !== 'text';
  $('editorQuote').value = ann.quote ?? '';
  $('editorNote').value = ann.note ?? '';
  $('editorNote').required = ann.type === 'note';
  $('editorNote').placeholder = ann.type === 'note' ? 'Write your note' : 'Add a short note (optional)';
  $('editorDelete').hidden = isNew;
  renderEditorChips();

  $('toast').hidden = true;
  $('editor').showModal();
  if (isNew || ann.type === 'note') $('editorNote').focus();
  else $('editorSave').focus();
}

function renderEditorChips() {
  const { ann, colour } = state.editing;
  const colours = activeColours();
  if (!colours.includes(ann.colour)) colours.push(ann.colour);   // a type that was switched off later
  const box = $('editorChips');
  box.replaceChildren();
  for (const c of colours) {
    const btn = chip(c, { role: 'radio', 'aria-checked': String(c === colour) });
    btn.addEventListener('click', () => {
      state.editing.colour = c;
      renderEditorChips();
    });
    box.append(btn);
  }
}

/**
 * Closes the editor and clears its state straight away. The dialog's own
 * 'close' event can arrive a frame late, after the next editor has opened,
 * so nothing depends on it.
 */
function closeEditor() {
  if ($('editor').open) $('editor').close();
  reader.clearBand();
  state.editing = null;
}

function pagesOf(ann) {
  return ann.type === 'text' ? ann.rects.map(r => r[0]) : [ann.page];
}

function saveEditor() {
  const { ann, isNew, colour } = state.editing;
  ann.colour = colour;
  ann.note = $('editorNote').value.trim();
  if (ann.type === 'text') ann.quote = $('editorQuote').value.replace(/\s+/g, ' ').trim() || ann.quote;
  ann.modified = nowIso();
  if (isNew) {
    ann.id = nextId(ann.type === 'figure' ? 'f' : 'n');
    state.paper.annotations.push(ann);
  }
  rememberColour(colour);
  closeEditor();
  changed(pagesOf(ann));
  if (isNew) {
    setMode('select');
    toast(`${KIND[ann.type]} saved as ${label(colour)}`);
  }
}

function deleteEditing() {
  const { ann } = state.editing;
  const list = state.paper.annotations;
  const index = list.indexOf(ann);
  if (index < 0) return;
  list.splice(index, 1);
  closeEditor();
  changed(pagesOf(ann));
  toast(`${KIND[ann.type]} deleted`, {
    action: 'Undo',
    ms: 6000,
    onAction() {
      list.splice(Math.min(index, list.length), 0, ann);
      changed(pagesOf(ann));
    },
  });
}

// ------------------------------------------------------------ notes panel

function setPanel(open) {
  $('panel').hidden = !open;
  $('btnNotes').setAttribute('aria-pressed', String(open));
  prefs.set('panelOpen', open);
}

function renderPanel() {
  const all = state.paper?.annotations ?? [];
  $('panelCount').textContent = String(all.length);
  $('noteCount').textContent = String(all.length);
  $('noteCount').hidden = all.length === 0;

  // Filters: All, then each colour in use.
  const used = PALETTE.map(p => p.key).filter(key => all.some(a => a.colour === key));
  if (state.filter !== 'all' && !used.includes(state.filter)) state.filter = 'all';
  const filters = $('filters');
  filters.replaceChildren();
  filters.hidden = used.length < 2;
  const allBtn = el('button', { type: 'button', class: 'chip plain', 'aria-pressed': String(state.filter === 'all') }, 'All');
  allBtn.addEventListener('click', () => { state.filter = 'all'; renderPanel(); });
  filters.append(allBtn);
  for (const colour of used) {
    const btn = chip(colour, { 'aria-pressed': String(state.filter === colour) }, all.filter(a => a.colour === colour).length);
    btn.addEventListener('click', () => { state.filter = state.filter === colour ? 'all' : colour; renderPanel(); });
    filters.append(btn);
  }

  const list = $('list');
  list.replaceChildren();
  if (all.length === 0) {
    list.append(el('div', { class: 'empty' },
      el('b', {}, 'Nothing saved yet'),
      'Select text and pick a colour to highlight it. Use Figure to box a figure, or Note to pin a comment to the page.'));
    return;
  }

  const shown = sortItems(all.filter(a => state.filter === 'all' || a.colour === state.filter));
  let page = 0;
  for (const a of shown) {
    if (a.page !== page) {
      page = a.page;
      list.append(el('div', { class: 'page-head' }, `Page ${page}`));
    }
    const kind = a.type === 'text' ? label(a.colour) : `${label(a.colour)} · ${KIND[a.type]}`;
    const edit = el('button', { type: 'button', class: 'icon-btn', title: 'Edit', 'aria-label': 'Edit' }, icon('edit'));
    edit.addEventListener('click', e => { e.stopPropagation(); openEditor(a); });
    const card = el('div', { class: `card c-${a.colour}`, dataset: { id: a.id } },
      el('div', { class: 'card-kind' }, kind),
      a.type === 'text' && el('div', { class: 'card-quote' }, a.quote),
      a.type === 'figure' && el('img', { src: a.image, alt: `Figure on page ${a.page}`, loading: 'lazy' }),
      a.note && el('div', { class: a.type === 'note' ? 'card-note only' : 'card-note' }, a.note),
      edit);
    card.addEventListener('click', () => {
      reader.goTo(a);
      if (window.matchMedia('(max-width: 900px)').matches) setPanel(false);
    });
    list.append(card);
  }
}

// ------------------------------------------------------------ colours dialog

function renderColourRows() {
  const rows = $('colourRows');
  rows.replaceChildren();
  for (const { key, name } of PALETTE) {
    const type = state.types[key];
    const text = el('input', { type: 'text', value: type.label, maxLength: 28, placeholder: name, 'aria-label': `${name} means` });
    const toggle = el('input', { type: 'checkbox', checked: type.on, 'aria-label': `Use ${name}` });
    const row = el('div', { class: `colour-row c-${key}${type.on ? '' : ' off'}` },
      el('span', { class: 'swatch' }), text, el('label', { class: 'switch' }, toggle, el('i')));
    text.addEventListener('input', () => {
      type.label = text.value;
      saveTypes(state.types);
    });
    toggle.addEventListener('change', () => {
      if (!toggle.checked && activeColours().length === 1 && type.on) {
        toggle.checked = true;                       // one colour must stay available
        return;
      }
      type.on = toggle.checked;
      row.classList.toggle('off', !type.on);
      saveTypes(state.types);
    });
    rows.append(row);
  }
}

function typesChanged() {
  renderSelChips();
  renderPanel();
}

// ------------------------------------------------------------ export dialog

function setSeg(group, value) {
  for (const btn of group.children) btn.setAttribute('aria-checked', String(btn.dataset.v === value));
}

function openExport() {
  if (!state.paper) return;
  const ex = state.exporting;
  ex.include = new Set(state.paper.annotations.map(a => a.colour));
  $('exTitle').value = state.paper.title;
  refreshExport();
  $('exporter').showModal();
  $('exDownload').focus();
}

/** Builds the file for the current export choices. */
function exportFile() {
  const ex = state.exporting;
  const paper = state.paper;
  const items = paper.annotations.filter(a => ex.include.has(a.colour));
  const base = `${slugify(paper.title)}-notes`;
  const markdown = buildMarkdown(paper, items, state.types, { groupBy: ex.group, figures: ex.figures });

  if (ex.format === 'docx') {
    return { name: `${base}.docx`, blob: buildDocx(paper, items, state.types, { groupBy: ex.group }), markdown, items, what: 'Word file' };
  }
  if (markdown.files.length > 0) {
    return {
      name: `${base}.zip`, blob: buildMarkdownZip(`${base}.md`, markdown), markdown, items,
      what: `zip with ${base}.md and ${plural(markdown.files.length, 'image')}`,
    };
  }
  return {
    name: `${base}.md`, blob: new Blob([markdown.text], { type: 'text/markdown' }), markdown, items,
    what: 'Markdown file',
  };
}

function refreshExport() {
  const ex = state.exporting;
  const all = state.paper.annotations;
  setSeg($('exFormat'), ex.format);
  setSeg($('exGroup'), ex.group);
  setSeg($('exFigures'), ex.figures);
  $('exFiguresField').hidden = ex.format !== 'md' || !all.some(a => a.type === 'figure');
  $('exCopy').hidden = ex.format !== 'md';

  const box = $('exTypes');
  box.replaceChildren();
  for (const colour of PALETTE.map(p => p.key).filter(key => all.some(a => a.colour === key))) {
    const btn = chip(colour, { 'aria-pressed': String(ex.include.has(colour)) }, all.filter(a => a.colour === colour).length);
    btn.addEventListener('click', () => {
      if (ex.include.has(colour)) ex.include.delete(colour);
      else ex.include.add(colour);
      refreshExport();
    });
    box.append(btn);
  }
  if (all.length === 0) box.append(el('span', { class: 'muted' }, 'Nothing saved yet'));

  const file = exportFile();
  const preview = previewOf(file.markdown.text);
  $('exPreviewLabel').textContent = ex.format === 'md' ? 'Preview' : 'Content (shown as Markdown)';
  $('exPreview').textContent = preview.length > 8000 ? preview.slice(0, 8000) + '\n…' : preview;
  $('exSummary').textContent = `${countsText(file.items)} → ${file.name}${file.what.startsWith('zip') ? ` (${file.what})` : ''}`;
  $('exDownload').disabled = file.items.length === 0;
  $('exShare').disabled = file.items.length === 0;
}

function wireExport() {
  const ex = state.exporting;
  const seg = (id, key, pref) => $(id).addEventListener('click', e => {
    const btn = e.target.closest('button[data-v]');
    if (!btn) return;
    ex[key] = btn.dataset.v;
    prefs.set(pref, ex[key]);
    refreshExport();
  });
  seg('exFormat', 'format', 'exFormat');
  seg('exGroup', 'group', 'exGroup');
  seg('exFigures', 'figures', 'exFigures');

  $('exTitle').addEventListener('input', () => {
    state.paper.title = $('exTitle').value.trim() || cleanTitle('', state.paper.name);
    $('docTitle').textContent = state.paper.title;
    saveSoon();
    refreshExport();
  });

  const flashLabel = (btn, text) => {
    const original = btn.textContent;
    btn.textContent = text;
    setTimeout(() => { btn.textContent = original; }, 1600);
  };

  $('exCopy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(exportFile().markdown.text);
      flashLabel($('exCopy'), 'Copied');
    } catch {
      flashLabel($('exCopy'), 'Copy failed');
    }
  });

  $('exDownload').addEventListener('click', () => {
    const file = exportFile();
    deliver(file.name, file.blob);
    flashLabel($('exDownload'), 'Saved');
  });

  // Android's share sheet sends the file straight to Drive, Obsidian, a Git client and so on.
  const probe = new File(['x'], 'probe.md', { type: 'text/markdown' });
  $('exShare').hidden = !navigator.canShare?.({ files: [probe] });
  $('exShare').addEventListener('click', async () => {
    const file = exportFile();
    try {
      await navigator.share({ files: [new File([file.blob], file.name, { type: file.blob.type })], title: state.paper.title });
    } catch (err) {
      if (err?.name !== 'AbortError') flashLabel($('exShare'), 'Share failed');
    }
  });

  $('exCancel').addEventListener('click', () => $('exporter').close());
}

// ------------------------------------------------------------ search

let findTimer = 0;
function closeSearch() {
  if ($('searchBar').hidden) return;
  $('searchBar').hidden = true;
  $('searchCount').textContent = '';
  reader.findClose();
}

function wireSearch() {
  const input = $('searchInput');
  $('btnSearch').addEventListener('click', () => {
    if (!$('searchBar').hidden) return closeSearch();
    $('searchBar').hidden = false;
    input.focus();
    input.select();
    if (input.value) reader.find(input.value);
  });
  input.addEventListener('input', () => {
    clearTimeout(findTimer);
    findTimer = setTimeout(() => reader.find(input.value), 250);
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      reader.find(input.value, { again: true, previous: e.shiftKey });
    } else if (e.key === 'Escape') {
      closeSearch();
    }
  });
  $('searchNext').addEventListener('click', () => reader.find(input.value, { again: true }));
  $('searchPrev').addEventListener('click', () => reader.find(input.value, { again: true, previous: true }));
  $('searchClose').addEventListener('click', closeSearch);
}

// ------------------------------------------------------------ wiring

function wire() {
  // Library
  $('btnLibrary').addEventListener('click', () => showLibrary(!document.body.classList.contains('show-library')));
  $('btnOpen').addEventListener('click', () => $('filePicker').click());
  $('btnSample').addEventListener('click', openSample);
  $('filePicker').addEventListener('change', () => {
    const file = $('filePicker').files?.[0];
    $('filePicker').value = '';
    if (file) openPaper(file, file.name);
  });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => {
    e.preventDefault();
    const file = [...(e.dataTransfer?.files ?? [])].find(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
    if (file) openPaper(file, file.name);
  });

  // Tools
  $('tools').addEventListener('click', e => {
    const btn = e.target.closest('button[data-tool]');
    if (btn) setMode(btn.dataset.tool === state.mode ? 'select' : btn.dataset.tool);
  });
  $('hintCancel').addEventListener('click', () => setMode('select'));
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && state.mode !== 'select' && !document.querySelector('dialog[open]')) setMode('select');
  });

  // Page and zoom
  $('pageInput').addEventListener('change', () => reader.setPage(Number($('pageInput').value)));
  $('pageInput').addEventListener('focus', () => $('pageInput').select());
  $('zoomIn').addEventListener('click', () => reader.zoomIn());
  $('zoomOut').addEventListener('click', () => reader.zoomOut());
  $('zoomLabel').addEventListener('click', () => reader.fitWidth());

  // Notes panel
  $('btnNotes').addEventListener('click', () => setPanel($('panel').hidden));
  $('panelClose').addEventListener('click', () => setPanel(false));

  // Editor
  $('editorForm').addEventListener('submit', e => {
    e.preventDefault();
    saveEditor();
  });
  $('editorCancel').addEventListener('click', closeEditor);
  $('editorDelete').addEventListener('click', deleteEditing);
  // Reached when the dialog is dismissed with Escape or the Back key.
  $('editor').addEventListener('close', () => { if (!$('editor').open && state.editing) closeEditor(); });

  // Colours
  $('btnColours').addEventListener('click', () => {
    renderColourRows();
    $('colours').showModal();
    $('coloursDone').focus();
  });
  $('coloursReset').addEventListener('click', () => {
    state.types = defaultTypes();
    saveTypes(state.types);
    renderColourRows();
  });
  $('colours').addEventListener('close', typesChanged);
  $('coloursDone').addEventListener('click', typesChanged);   // the close event can arrive a frame late

  // Export
  $('btnExport').addEventListener('click', openExport);
  wireExport();
  wireSearch();

  // A tap on the dimmed area closes the two dialogs that hold no unsaved typing.
  for (const id of ['colours', 'exporter']) {
    $(id).addEventListener('click', e => { if (e.target === $(id)) $(id).close(); });
  }

  document.addEventListener('visibilitychange', () => { if (document.hidden && saveTimer) saveNow(); });
  window.addEventListener('pagehide', () => { if (saveTimer) saveNow(); });
}

async function start() {
  document.body.classList.add('no-doc', 'show-library');
  wire();
  renderSelChips();
  renderPanel();
  setPanel(prefs.get('panelOpen', window.innerWidth > 900));
  renderLibrary();

  try {
    await reader.ready;
  } catch (err) {
    console.error('Viewer failed to start', err);
    toast('The PDF viewer failed to start. Reload the page.');
    return;
  }
  const last = prefs.get('last', null);
  if (last) {
    const [record, blob] = await Promise.all([store.getPaper(last), store.getFile(last)]);
    if (record && blob) await openPaper(blob, record.name);
  }
  store.requestPersistence();
}

// For tests in the browser console, and later for the Android bridge.
window.fractionCollector = { state, reader, store, openPaper, openSample, addHighlight, exportFile, setMode };

start();
