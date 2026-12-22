// Turns a paper's annotations into files: Markdown, a .zip (Markdown plus
// figure images) and a Word .docx. No libraries; the zip writer stores files
// uncompressed, which both unzip tools and Word accept.

import { PALETTE } from './store.js';

// ------------------------------------------------------------ shared helpers

export function slugify(text, max = 60) {
  const slug = String(text ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
  return slug || 'paper';
}

export function typeLabel(types, colour) {
  const label = types[colour]?.label?.trim();
  return label || PALETTE.find(p => p.key === colour)?.name || 'Other';
}

/** "Follow up" -> "follow-up": the tag written next to each exported item. */
export function tagOf(label) {
  return slugify(label, 40);
}

/** Reading order: by page, then in the order the user made them. */
export function sortItems(items) {
  return items.slice().sort((a, b) => (a.page - b.page) || a.created.localeCompare(b.created));
}

function today() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function groupsOf(items, types, groupBy) {
  const sorted = sortItems(items);
  if (groupBy === 'page') {
    const pages = [...new Set(sorted.map(a => a.page))];
    return pages.map(page => ({ heading: `Page ${page}`, items: sorted.filter(a => a.page === page) }));
  }
  return PALETTE
    .map(({ key }) => ({ heading: typeLabel(types, key), colour: key, items: sorted.filter(a => a.colour === key) }))
    .filter(g => g.items.length > 0);
}

export function dataUrlBytes(dataUrl) {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const utf8 = text => new TextEncoder().encode(text);

// ------------------------------------------------------------ Markdown

/**
 * @param {object} paper   { title, name, pages }
 * @param {Array} items    annotations to write
 * @param {object} types   colour -> { label }
 * @param {object} options { groupBy: 'type' | 'page', figures: 'files' | 'embed' }
 * @returns {{ text: string, files: Array<{ path: string, dataUrl: string }> }}
 */
export function buildMarkdown(paper, items, types, { groupBy = 'type', figures = 'files' } = {}) {
  const slug = slugify(paper.title);
  const files = [];
  const usedTags = [...new Set(sortItems(items).map(a => tagOf(typeLabel(types, a.colour))))];
  const out = [
    '---',
    `title: ${JSON.stringify(paper.title)}`,
    `source_pdf: ${JSON.stringify(paper.name)}`,
    `pages: ${paper.pages}`,
    `exported: ${today()}`,
    `tags: [${['fraction-collector', ...usedTags].join(', ')}]`,
    '---',
    '',
    `# ${paper.title}`,
    '',
  ];

  const oneLine = text => String(text ?? '').replace(/\s+/g, ' ').trim();
  // A pinned note is its text; on a highlight or figure the text is a comment, marked "Note:".
  const noteLines = a => {
    const lines = String(a.note ?? '').trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length === 0) return [];
    const first = a.type === 'note' ? lines[0] : `Note: ${lines[0]}`;
    return [`  - ${first}`, ...lines.slice(1).map(l => `    ${l}`)];
  };

  for (const group of groupsOf(items, types, groupBy)) {
    out.push(`## ${group.heading}`, '');
    for (const a of group.items) {
      const ref = `(p. ${a.page}) #${tagOf(typeLabel(types, a.colour))} ^${a.id}`;
      if (a.type === 'text') {
        out.push(`- "${oneLine(a.quote)}" ${ref}`);
      } else if (a.type === 'figure') {
        let src = a.image;
        if (figures === 'files') {
          src = `figures/${slug}-${a.id}.png`;
          files.push({ path: src, dataUrl: a.image });
        }
        out.push(`- Figure ${ref}`, `  ![Figure, p. ${a.page}](${src})`);
      } else {
        out.push(`- Note ${ref}`);
      }
      out.push(...noteLines(a));
    }
    out.push('');
  }
  if (items.length === 0) out.push('_No highlights yet._', '');
  return { text: out.join('\n'), files };
}

/** Shortens embedded images so the Markdown can be shown on screen. */
export function previewOf(markdown) {
  return markdown.replace(/\(data:image\/png;base64,[A-Za-z0-9+/=]+\)/g, '(data:image/png;base64,…)');
}

// ------------------------------------------------------------ zip

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** @param {Array<{ name: string, data: Uint8Array }>} entries */
export function makeZip(entries, type = 'application/zip') {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const central = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBytes = utf8(name);
    const crc = crc32(data);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);            // version needed
    local.setUint16(6, 0x0800, true);        // names are UTF-8
    local.setUint16(8, 0, true);             // stored, no compression
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(10, 0, true);
    entry.setUint16(12, time, true);
    entry.setUint16(14, date, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, nameBytes.length, true);
    entry.setUint32(42, offset, true);       // fields 30..41 stay zero
    central.push(new Uint8Array(entry.buffer), nameBytes);

    offset += 30 + nameBytes.length + data.length;
  }

  const centralSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type });
}

/** Markdown plus its figure files, as one .zip. */
export function buildMarkdownZip(mdName, markdown) {
  return makeZip([
    { name: mdName, data: utf8(markdown.text) },
    ...markdown.files.map(f => ({ name: f.path, data: dataUrlBytes(f.dataUrl) })),
  ]);
}

// ------------------------------------------------------------ Word (.docx)

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC_NS = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const esc = text => String(text ?? '')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A pale version of a palette colour, for shading quoted text. */
function tint(colour) {
  const hex = PALETTE.find(p => p.key === colour)?.hex ?? '#999999';
  return [1, 3, 5]
    .map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.38 + 255 * 0.62).toString(16).padStart(2, '0'))
    .join('').toUpperCase();
}

/** One run of text. props: { bold, italic, grey, shade (hex), size (half-points) } */
function run(text, props = {}) {
  const rPr = [
    props.bold ? '<w:b/>' : '',
    props.italic ? '<w:i/>' : '',
    props.grey ? '<w:color w:val="6B665C"/>' : '',
    props.size ? `<w:sz w:val="${props.size}"/>` : '',
    props.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${props.shade}"/>` : '',
  ].join('');
  const body = String(text ?? '').split(/\r?\n/)
    .map(line => `<w:t xml:space="preserve">${esc(line)}</w:t>`)
    .join('<w:br/>');
  return `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}${body}</w:r>`;
}

function para(runs, { style, indent, keepNext, after } = {}) {
  const pPr = [
    style ? `<w:pStyle w:val="${style}"/>` : '',
    keepNext ? '<w:keepNext/>' : '',
    after !== undefined ? `<w:spacing w:after="${after}"/>` : '',
    indent ? `<w:ind w:left="${indent}"/>` : '',
  ].join('');
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${[].concat(runs).join('')}</w:p>`;
}

function picture(relId, index, cx, cy) {
  return '<w:r><w:drawing>'
    + '<wp:inline distT="0" distB="0" distL="0" distR="0">'
    + `<wp:extent cx="${cx}" cy="${cy}"/>`
    + `<wp:docPr id="${index}" name="Figure ${index}"/>`
    + `<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="${A_NS}" noChangeAspect="1"/></wp:cNvGraphicFramePr>`
    + `<a:graphic xmlns:a="${A_NS}"><a:graphicData uri="${PIC_NS}">`
    + `<pic:pic xmlns:pic="${PIC_NS}">`
    + `<pic:nvPicPr><pic:cNvPr id="${index}" name="figure${index}.png"/><pic:cNvPicPr/></pic:nvPicPr>`
    + `<pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
    + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`
    + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>'
    + '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
}

const STYLES_XML = XML_HEAD + `<w:styles xmlns:w="${W_NS}">`
  + '<w:docDefaults>'
  + '<w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>'
  + '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>'
  + '</w:docDefaults>'
  + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>'
  + '<w:pPr><w:spacing w:after="60"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>'
  + '<w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style>'
  + '</w:styles>';

/**
 * @param {object} options { groupBy: 'type' | 'page' }
 * @returns {Blob} a .docx file
 */
export function buildDocx(paper, items, types, { groupBy = 'type' } = {}) {
  const EMU_PER_PT = 12700;
  const MAX_W = 5_700_000;      // text width of an A4 page with 1 inch margins
  const MAX_H = 6_800_000;
  const media = [];
  const body = [];

  body.push(para(run(paper.title), { style: 'Title' }));
  body.push(para(run(`Notes from ${paper.name} · exported ${today()}`, { grey: true, size: 18 }), { after: 240 }));

  for (const group of groupsOf(items, types, groupBy)) {
    body.push(para(run(group.heading), { style: 'Heading1' }));
    for (const a of group.items) {
      const meta = `p. ${a.page} · ${typeLabel(types, a.colour)}`;
      const hasNote = !!a.note?.trim();
      if (a.type === 'text') {
        body.push(para(
          [run(`“${a.quote}”`, { shade: tint(a.colour) }), run(`  ${meta}`, { grey: true, size: 18 })],
          { after: hasNote ? 40 : 160 },
        ));
      } else if (a.type === 'figure') {
        const index = media.length + 1;
        const relId = `rId${index + 1}`;             // rId1 is the styles part
        media.push({ name: `word/media/figure${index}.png`, data: dataUrlBytes(a.image), relId, file: `figure${index}.png` });
        let cx = (a.ptWidth || a.width * 0.75) * EMU_PER_PT;
        let cy = (a.ptHeight || a.height * 0.75) * EMU_PER_PT;
        const fit = Math.min(1, MAX_W / cx, MAX_H / cy);
        cx = Math.round(cx * fit);
        cy = Math.round(cy * fit);
        body.push(para(picture(relId, index, cx, cy), { keepNext: true, after: 40 }));
        body.push(para(
          [run('Figure', { bold: true, size: 18 }), run(`  ${meta}`, { grey: true, size: 18 })],
          { after: hasNote ? 40 : 160 },
        ));
      } else {
        body.push(para(
          [run('Note', { bold: true }), run(`  ${meta}`, { grey: true, size: 18 })],
          { after: hasNote ? 40 : 160 },
        ));
      }
      if (hasNote) {
        body.push(para(run(a.type === 'note' ? a.note.trim() : `Note: ${a.note.trim()}`, { italic: a.type !== 'note' }), { indent: 360, after: 160 }));
      }
    }
  }
  if (items.length === 0) body.push(para(run('No highlights yet.', { grey: true })));

  const documentXml = XML_HEAD
    + `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:wp="${WP_NS}"><w:body>`
    + body.join('')
    + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
    + '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>'
    + '</w:sectPr></w:body></w:document>';

  const contentTypes = XML_HEAD
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Default Extension="png" ContentType="image/png"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '</Types>';

  const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const rootRels = XML_HEAD
    + `<Relationships xmlns="${REL}">`
    + `<Relationship Id="rId1" Type="${R_NS}/officeDocument" Target="word/document.xml"/>`
    + '</Relationships>';
  const docRels = XML_HEAD
    + `<Relationships xmlns="${REL}">`
    + `<Relationship Id="rId1" Type="${R_NS}/styles" Target="styles.xml"/>`
    + media.map(m => `<Relationship Id="${m.relId}" Type="${R_NS}/image" Target="media/${m.file}"/>`).join('')
    + '</Relationships>';

  return makeZip([
    { name: '[Content_Types].xml', data: utf8(contentTypes) },
    { name: '_rels/.rels', data: utf8(rootRels) },
    { name: 'word/document.xml', data: utf8(documentXml) },
    { name: 'word/styles.xml', data: utf8(STYLES_XML) },
    { name: 'word/_rels/document.xml.rels', data: utf8(docRels) },
    ...media.map(m => ({ name: m.name, data: m.data })),
  ], 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
}
