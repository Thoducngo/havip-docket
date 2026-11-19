'use strict';
const { createHash, randomBytes } = require('node:crypto');
const { gzipSync } = require('node:zlib');
const JSZip = require('./modules/sc/public/documents/vendor/jszip.min.js');

const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const xmlHeader = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const mainNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packNs = 'http://schemas.openxmlformats.org/package/2006/relationships';
const part = (tag, ns, value) => xmlHeader + `<${tag} xmlns="${ns}">${value}</${tag}>`;
const maxInput = 32 * 1024 * 1024;
const columnCounts = { sc: 12, kdcn: 11 };
const labels = { sc: ['Bang_SangChe', 'Sáng chế - GPHI'], kdcn: ['Bang_KDCN', 'Kiểu dáng công nghiệp'] };
const pendingDownloads = new Map();
const downloadLifetime = 60_000;
const xmlEscapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const xml = value => String(value).replace(/[_]x[\da-f]{4}_|[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gi, token =>
  token.length > 1 ? '_x005F_' + token.slice(1) : '_x' + token.charCodeAt(0).toString(16).padStart(4, '0') + '_')
  .replace(/[&<>"']/g, character => xmlEscapes[character]);
const color = value => typeof value === 'string' && /^[0-9A-F]{6}$/.test(value);
const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const columnLetter = index => String.fromCharCode(65 + index);

function catalog(defaults) {
  const values = defaults.slice();
  const ids = new Map(values.map((value, index) => [JSON.stringify(value), index]));
  return { values, id(value) {
    const key = JSON.stringify(value);
    if (!ids.has(key)) { ids.set(key, values.length); values.push(value); }
    return ids.get(key);
  } };
}

function normalizeFont(font) {
  if (!Array.isArray(font) || font.length !== 5 || typeof font[0] !== 'string' || !font[0].trim() ||
    font[0].length > 64 || !Number.isFinite(font[1]) || font[1] < 4 || font[1] > 48 || !color(font[2]) ||
    typeof font[3] !== 'boolean' || typeof font[4] !== 'boolean') throw bad('Phông chữ xuất Excel không hợp lệ.');
  return font;
}

function fontXml(font, isRun = false) {
  const [family, size, rgb, bold, italic] = font;
  const name = isRun ? 'rFont' : 'name';
  return `<${name} val="${xml(family)}"/>` + (bold ? '<b/>' : '') + (italic ? '<i/>' : '') + `<color rgb="FF${rgb}"/><sz val="${size}"/>`;
}

function buildWorkbook(module, payload, expectedIds) {
  const { headings, rows } = payload;
  const columns = columnCounts[module];
  if (!Array.isArray(headings) || headings.length !== columns || !Array.isArray(rows) ||
    rows.length !== expectedIds.size || rows.length > 20000) throw bad('Số cột hoặc số hồ sơ xuất Excel không khớp bảng.');
  const fonts = catalog([['Inter', 9.75, '222222', false, false]]);
  const fills = catalog([null, 'gray125']);
  const borders = catalog([[null, null]]);
  const formats = catalog([[0, 0, 'left', 0]]);
  function cellEntry(cell, column, row) {
    if (!cell || !Array.isArray(cell.runs) || !cell.runs.length || cell.runs.length > 48 ||
      !['left', 'center', 'right'].includes(cell.align) ||
      [cell.fill, cell.bottom, cell.right].some(value => value != null && !color(value))) throw bad('Ô xuất Excel không hợp lệ.');
    const runs = cell.runs.map(run => {
      if (!Array.isArray(run) || run.length !== 2 || typeof run[0] !== 'string') throw bad('Nội dung ô xuất Excel không hợp lệ.');
      return [run[0], normalizeFont(run[1])];
    });
    const length = runs.reduce((sum, run) => sum + run[0].length, 0);
    if (length > 32767) throw bad('Ô ' + columnLetter(column) + row + ' vượt 32.767 ký tự Excel cho phép.');
    const idx = formats.id([fonts.id(runs[0][1]), cell.fill == null ? 0 : fills.id(cell.fill), cell.align,
      borders.id([cell.bottom ?? null, cell.right ?? null])]);
    const content = runs.length === 1 ? `<t xml:space="preserve">${xml(runs[0][0])}</t>` :
      runs.map(([text, font]) => `<r><rPr>${fontXml(font, true)}</rPr><t xml:space="preserve">${xml(text)}</t></r>`).join('');
    return `<c r="${columnLetter(column)}${row}" s="${idx}" t="inlineStr"><is>${content}</is></c>`;
  }
  const widths = headings.map((entry, i) => {
    if (!entry || !Number.isFinite(entry.width) || entry.width < 1 || entry.width > 4096) throw bad('Độ rộng cột xuất Excel không hợp lệ.');
    const width = Math.min(255, Math.round(entry.width / 7 * 100) / 100);
    return `<col min="${i+1}" max="${i+1}" width="${width}" customWidth="1"/>`;
  });
  const headerCells = headings.map((entry, i) => cellEntry(entry, i, 1));
  if (!Number.isFinite(payload.headingHeight) || payload.headingHeight < 1 || payload.headingHeight > 500) throw bad('Chiều cao tiêu đề xuất Excel không hợp lệ.');
  const headerHeight = Math.round(payload.headingHeight * 0.75 * 4) / 4;
  const seen = new Set();
  const dataRows = rows.map((entry, i) => {
    if (!entry || !expectedIds.has(entry.id) || seen.has(entry.id) || !Array.isArray(entry.cells) ||
      entry.cells.length !== columns || !Number.isFinite(entry.height) || entry.height < 1 || entry.height > 5000) throw bad('Hồ sơ xuất Excel không khớp dữ kiện hiện tại.');
    seen.add(entry.id);
    const number = i + 2;
    const height = Math.min(409, Math.round(entry.height * 0.75 * 4) / 4);
    return `<row r="${number}" ht="${height}" customHeight="1">${entry.cells.map((cell, col) => cellEntry(cell, col, number)).join('')}</row>`;
  });
  const zip = new JSZip();
  zip.file('[Content_Types].xml', part('Types', 'http://schemas.openxmlformats.org/package/2006/content-types',
    '<Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'));
  const relationship = (id, kind, target) => `<Relationship Id="rId${id}" Type="${relNs}/${kind}" Target="${target}"/>`;
  zip.file('_rels/.rels', part('Relationships', packNs, relationship(1, 'officeDocument', 'xl/workbook.xml')));
  zip.file('xl/_rels/workbook.xml.rels', part('Relationships', packNs,
    relationship(1, 'worksheet', 'worksheets/sheet1.xml') + relationship(2, 'styles', 'styles.xml')));
  zip.file('xl/workbook.xml', xmlHeader + `<workbook xmlns="${mainNs}" xmlns:r="${relNs}"><sheets><sheet name="${xml(labels[module][1])}" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  const fontList = fonts.values.map(f => '<font>' + fontXml(f) + '</font>');
  const fillList = fills.values.map((fill, i) => i <= 1 ?
    `<fill><patternFill patternType="${i === 0 ? 'none' : 'gray125'}"/></fill>` :
    `<fill><patternFill patternType="solid"><fgColor rgb="FF${fill}"/><bgColor indexed="64"/></patternFill></fill>`);
  const side = (name, rgb) => rgb ? `<${name} style="thin"><color rgb="FF${rgb}"/></${name}>` : `<${name}/>`;
  const borderList = borders.values.map(([bottom, right]) => '<border><left/>' + side('right', right) + '<top/>' + side('bottom', bottom) + '<diagonal/></border>');
  const formatList = formats.values.map(([font, fill, align, border]) =>
    `<xf numFmtId="49" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${align}" vertical="center" wrapText="1"/></xf>`);
  const list = (tag, values) => `<${tag} count="${values.length}">${values.join('')}</${tag}>`;
  zip.file('xl/styles.xml', part('styleSheet', mainNs, list('fonts', fontList) + list('fills', fillList) +
    list('borders', borderList) +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    list('cellXfs', formatList) + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'));
  zip.file('xl/worksheets/sheet1.xml', part('worksheet', mainNs,
    `<dimension ref="A1:${columnLetter(columns-1)}${rows.length+1}"/><sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${widths.join('')}</cols><sheetData><row r="1" ht="${headerHeight}" customHeight="1">${headerCells.join('')}</row>${dataRows.join('')}</sheetData>`));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 5 } });
}

async function readInput(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw bad('Nội dung xuất Excel phải là JSON.', 415);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes <= maxInput) chunks.push(chunk);
  }
  if (bytes > maxInput) throw bad('Bảng xuất Excel vượt giới hạn 32 MiB.', 413);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw bad('Nội dung xuất Excel không hợp lệ.'); }
}

async function tableExport(module, source, today, req, res, route) {
  try {
    if (route.endsWith('.xlsx') && req.method === 'GET') {
      const ticket = new URL(req.url, 'http://localhost').searchParams.get('ticket');
      const download = pendingDownloads.get(ticket);
      if (!download || download.module !== module || download.expires <= Date.now()) {
        throw bad('Tệp tải xuống đã hết hạn. Bấm Xuất Excel để tạo lại.', 404);
      }
      pendingDownloads.delete(ticket);
      res.writeHead(200, { 'Content-Type': mime, 'Content-Length': download.buffer.length,
        'Content-Disposition': `attachment; filename="${download.filename}"` });
      return res.end(download.buffer);
    }
    if (!((route === '/api/export/table-snapshot' && req.method === 'GET') ||
          (route === '/api/export/table.xlsx' && req.method === 'POST'))) throw bad('Phương thức xuất Excel không hợp lệ.', 405);
    const input = route.endsWith('.xlsx') ? await readInput(req) : null;
    const records = (await source.readCases()).map(({ history, ...record }) => record);
    const stamp = createHash('sha256').update(today).update(JSON.stringify(records)).digest('hex');
    if (route.endsWith('table-snapshot')) {
      const body = JSON.stringify({ today, stamp, records });
      const gzip = /(?:^|,)\s*gzip\s*(?:;\s*q\s*=\s*(?!0(?:\.0*)?(?:,|\s|$))[\d.]+)?\s*(?=,|$)/i.test(req.headers['accept-encoding'] || '');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Vary': 'Accept-Encoding',
        ...(gzip ? { 'Content-Encoding': 'gzip' } : {}) });
      return res.end(gzip ? gzipSync(body, { level: 1 }) : body);
    }
    if (!input || input.stamp !== stamp) throw bad('Dữ kiện vừa cập nhật trong lúc xuất. Bấm Xuất Excel để thử lại.', 409);
    const buffer = await buildWorkbook(module, input, new Set(records.map(record => record.id)));
    const now = Date.now();
    for (const [key, entry] of pendingDownloads) if (entry.expires <= now) pendingDownloads.delete(key);
    if (pendingDownloads.size >= 8) pendingDownloads.delete(pendingDownloads.keys().next().value);
    const ticket = randomBytes(24).toString('hex');
    pendingDownloads.set(ticket, { module, expires: now + downloadLifetime, buffer,
      filename: `${labels[module][0]}_${today}.xlsx` });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ticket }));
  } catch (error) {
    if (res.headersSent) return res.destroy();
    if (!error.status) console.error('Không xuất được bảng Excel.', error.code || error.name);
    res.writeHead(error.status || 500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: error.status ? error.message : 'Không tạo được tệp Excel.' }));
  }
}

module.exports = { tableExport, buildWorkbook };
