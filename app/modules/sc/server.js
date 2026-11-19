'use strict';

const fs = require('fs');
const { archiveOldSnapshots } = require('../../backup-retention');
const path = require('path');
const crypto = require('crypto');
const { createDocuments } = require('./documents');

const ACTIVE = new Set(['Đang theo dõi', 'Đã cấp bằng', 'Đang duy trì']);
const STATES = [...ACTIVE, 'Đã kết thúc', 'Bị từ chối', 'Không xác định'];
const EXAM_STATES = ['Đã nộp', 'Đã nộp lúc nộp đơn', 'Chưa nộp', 'Không nộp', 'Chưa rõ', 'Không áp dụng'];
const COUNTRIES = ['', 'Việt Nam', 'Campuchia', 'Lào', 'Myanmar', 'Khác'];
const TYPES = ['Sáng chế', 'Giải pháp hữu ích', 'Tra cứu', 'Xử lý xâm phạm', 'Dịch', 'Phản đối', 'Dịch vụ', 'Duy trì'];
const TEXT_FIELDS = [
  'ma', 'ten', 'loai', 'nuoc', 'sodon', 'sodon_gphi', 'sobang', 'ngaynop_iso', 'ngaycap_iso',
  'chudon', 'diachi', 'daidien', 'trangthai', 'yctdnd', 'han_tdnd_iso',
  'han_duytri_iso', 'danopden', 'ghichu', 'nguon', 'mau_nen', 'chu_do', 'tdnd_ngay_nop_text',
];
const DATE_FIELDS = new Set(['ngaynop_iso', 'ngaycap_iso', 'han_tdnd_iso', 'han_duytri_iso']);
const EDITABLE = new Set([...TEXT_FIELDS, 'case_reference', 'stt_goc', 'chudon_ke_thua', 'deadlines', 'events', 'priorities']);
const MAX_BODY = 2 * 1024 * 1024;

function fault(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function isISO(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function dateISO(value) {
  if (isISO(value)) return value;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value || '');
  if (!match) return '';
  const iso = match[3] + '-' + match[2] + '-' + match[1];
  return isISO(iso) ? iso : '';
}

function dmy(value) {
  return isISO(value) ? value.slice(8, 10) + '/' + value.slice(5, 7) + '/' + value.slice(0, 4) : '';
}

function compute(record) {
  const result = { ...record };
  let maintenance = isISO(record.han_duytri_iso) ? record.han_duytri_iso : '';
  if (!maintenance) {
    maintenance = (Array.isArray(record.deadlines) ? record.deadlines : [])
      .filter(deadline => deadline && deadline.loai === 'duytri' && !['Đã xử lý', 'Đã kết thúc'].includes(deadline.trang_thai))
      .map(deadline => dateISO(deadline.ngay_iso) || dateISO(deadline.ngay))
      .filter(Boolean)
      .sort()[0] || '';
  }
  const candidates = [];
  if (ACTIVE.has(record.trangthai)) {
    if (record.yctdnd === 'Chưa nộp' && isISO(record.han_tdnd_iso)) {
      candidates.push({ iso: record.han_tdnd_iso, label: 'Thẩm định nội dung' });
    }
    if (maintenance) candidates.push({ iso: maintenance, label: 'Duy trì hiệu lực' });
  }
  candidates.sort((a, b) => a.iso.localeCompare(b.iso));
  result.han_duytri_iso_raw = record.han_duytri_iso ?? '';
  result.han_duytri_iso = maintenance;
  result.han_duytri = dmy(maintenance);
  result.ngaynop = dmy(record.ngaynop_iso);
  result.ngaycap = dmy(record.ngaycap_iso);
  result.han_tdnd = dmy(record.han_tdnd_iso);
  result.han_gan_iso = candidates[0]?.iso || '';
  result.han_gan = dmy(result.han_gan_iso);
  result.han_gan_nhat = result.han_gan;
  result.loai_han = candidates[0]?.label || '';
  return result;
}

function vietnamToday(now) {
  return new Date(now.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function listReminders(records, now = new Date()) {
  const today = vietnamToday(now);
  const limit = new Date(today + 'T00:00:00Z');
  limit.setUTCDate(limit.getUTCDate() + 120);
  const last = limit.toISOString().slice(0, 10);
  return records.map(compute)
    .filter(record => record.han_gan_iso && record.han_gan_iso <= last)
    .sort((a, b) => a.han_gan_iso.localeCompare(b.han_gan_iso) || a.stt_goc - b.stt_goc);
}

function readJSON(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function writeAtomic(file, contents) {
  const temporary = file + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx');
    fs.writeFileSync(descriptor, contents, 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, file);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let length = 0;
    let oversized = false;
    const chunks = [];
    request.on('data', chunk => {
      length += chunk.length;
      if (length > MAX_BODY) {
        oversized = true;
        chunks.length = 0;
      } else if (!oversized) chunks.push(chunk);
    });
    request.on('end', () => {
      if (oversized) return reject(fault(413, 'Dữ liệu gửi lên vượt quá 2 MB.'));
      try {
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!input || Array.isArray(input) || typeof input !== 'object') {
          return reject(fault(400, 'Dữ liệu hồ sơ phải là một đối tượng JSON.'));
        }
        resolve(input);
      } catch {
        reject(fault(400, 'Nội dung JSON không hợp lệ.'));
      }
    });
    request.on('aborted', () => reject(fault(400, 'Yêu cầu đã bị ngắt.')));
    request.on('error', reject);
  });
}

function cleanRows(value, kind) {
  if (!Array.isArray(value) || value.length > 2000) {
    throw fault(400, kind + ' phải là danh sách có tối đa 2.000 mục.');
  }
  return value.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw fault(400, 'Mục trong danh sách không hợp lệ.');
    const result = { ...row };
    for (const [key, item] of Object.entries(result)) {
      if (typeof item === 'string') result[key] = item.normalize('NFC');
    }
    if (kind === 'priorities') {
      const { sodon = '', ngaynop_iso = '' } = result;
      if (typeof sodon !== 'string' || sodon.length > 512000 || /[\r\n]/.test(sodon)) {
        throw fault(400, 'Số đơn ưu tiên phải là nội dung trên một dòng.');
      }
      if (ngaynop_iso !== '' && !isISO(ngaynop_iso)) {
        throw fault(400, 'Ngày nộp đơn ưu tiên phải hợp lệ và theo dạng YYYY-MM-DD.');
      }
      return { sodon: sodon.trim(), ngaynop_iso };
    }
    if (kind === 'deadlines') {
      if (typeof result.loai !== 'string' || result.loai.length > 100) throw fault(400, 'Loại hạn không hợp lệ.');
      if (result.ngay_iso && !isISO(result.ngay_iso)) throw fault(400, 'Ngày hạn phải theo dạng YYYY-MM-DD.');
      const fromText = dateISO(result.ngay);
      if (result.ngay_iso && fromText && result.ngay_iso !== fromText) {
        throw fault(400, 'Hai trường ngày của cùng một hạn không khớp.');
      }
      const iso = result.ngay_iso || fromText;
      if (iso) {
        result.ngay_iso = iso;
        result.ngay = dmy(iso);
      }
    }
    return result;
  }).filter(row => kind !== 'priorities' || row.sodon || row.ngaynop_iso);
}

function cleanCase(input, old) {
  const result = { ...old };
  for (const [key, value] of Object.entries(input)) {
    if (!EDITABLE.has(key)) throw fault(400, 'Trường không được sửa ' + key + '.');
    if (key === 'stt_goc') {
      if (value === null || value === '' || !Number.isFinite(Number(value))) throw fault(400, 'Thứ tự gốc phải là số.');
      result[key] = Number(value);
    } else if (key === 'chudon_ke_thua') {
      if (typeof value !== 'boolean') throw fault(400, 'Dấu kế thừa người nộp đơn phải là true hoặc false.');
      result[key] = value;
    } else if (key === 'deadlines' || key === 'events' || key === 'priorities') {
      result[key] = cleanRows(value, key);
    } else if (key === 'case_reference' && value === null) {
      delete result[key];
    } else {
      if (value !== null && typeof value !== 'string') throw fault(400, 'Giá trị trường ' + key + ' phải là chuỗi.');
      let text = (value ?? '').normalize('NFC');
      if (key === 'case_reference') text = text.trim();
      if (key === 'sodon_gphi') {
        text = text.trim();
        if (text.length > 60 || /[\r\n]/.test(text)) {
          throw fault(400, 'Số đơn GPHI phải nằm trên một dòng, tối đa 60 ký tự.');
        }
      }
      if (text.length > 512000) throw fault(400, 'Nội dung trường ' + key + ' quá dài.');
      if (DATE_FIELDS.has(key) && text && !isISO(text)) throw fault(400, 'Ngày phải hợp lệ và theo dạng YYYY-MM-DD.');
      result[key] = text;
    }
  }
  const enums = { nuoc: COUNTRIES, trangthai: STATES, yctdnd: EXAM_STATES, loai: TYPES, mau_nen: ['', 'vang'], chu_do: ['', '1'] };
  for (const [key, values] of Object.entries(enums)) {
    if (Object.hasOwn(input, key) && !values.includes(result[key]) && result[key] !== old[key]) {
      throw fault(400, 'Giá trị trường ' + key + ' nằm ngoài danh mục.');
    }
  }
  return result;
}

function positionFor(input, records) {
  const sorted = [...records].sort((a, b) => (Number(a.stt_goc) || 0) - (Number(b.stt_goc) || 0));
  const codeNumber = record => Number(/^\d+/.exec(record.ma || '')?.[0]);
  const code = codeNumber(input);
  let insertAt = sorted.length;
  if (Number.isSafeInteger(code)) {
    // Source rows can be out of numeric order. Anchor to the closest code
    // while keeping the existing row order intact.
    let closestDistance = Infinity;
    for (const [index, row] of sorted.entries()) {
      const number = codeNumber(row);
      if (!Number.isSafeInteger(number)) continue;
      const distance = Math.abs(number - code);
      if (distance < closestDistance || (distance === closestDistance && number <= code)) {
        closestDistance = distance;
        insertAt = number <= code ? index + 1 : index;
      }
    }
  }
  if (insertAt === sorted.length) return (Number(sorted.at(-1)?.stt_goc) || 0) + 1;
  const after = Number(sorted[insertAt].stt_goc) || 0;
  const before = insertAt ? Number(sorted[insertAt - 1].stt_goc) || 0 : after - 2;
  return (before + after) / 2;
}

function createModule(dataDir, { backupArchive } = {}) {
  const casesFile = path.join(dataDir, 'cases.json');
  const exceptionsFile = path.join(dataDir, 'exceptions.json');
  const sequenceFile = path.join(dataDir, 'sequence.json');
  const backupsDir = path.join(dataDir, 'backups');
  const now = () => new Date();
  fs.mkdirSync(dataDir, { recursive: true });
  for (const name of ['cases.json', 'exceptions.json']) {
    const destination = path.join(dataDir, name);
    if (!fs.existsSync(destination)) writeAtomic(destination, fs.readFileSync(path.join(__dirname, 'seed', name), 'utf8'));
  }
  let lastBackupStamp = 0;

  function loadState() {
    const original = fs.readFileSync(casesFile, 'utf8');
    const records = JSON.parse(original.replace(/^\uFEFF/, ''));
    if (!Array.isArray(records)) throw new Error('cases.json phải chứa một danh sách.');
    return { records, original };
  }

  function saveState(records, original) {
    fs.mkdirSync(backupsDir, { recursive: true });
    lastBackupStamp = Math.max(Date.now() * 1000, lastBackupStamp + 1);
    const backup = path.join(backupsDir, 'cases-' + String(lastBackupStamp).padStart(19, '0') + '.json');
    writeAtomic(backup, original);
    writeAtomic(casesFile, JSON.stringify(records, null, 2) + '\n');
    archiveOldSnapshots(backupsDir, 'sc', backupArchive);
  }

  function nextId(records) {
    const floor = Math.max(0, ...records.map(row => /^c\d+$/.test(row.id || '') ? Number(row.id.slice(1)) : 0)) + 1;
    const stored = fs.existsSync(sequenceFile) ? readJSON(sequenceFile).next_id : floor;
    if (!Number.isSafeInteger(stored) || stored < 1) throw new Error('sequence.json không hợp lệ.');
    const sequence = Math.max(floor, stored);
    if (!Number.isSafeInteger(sequence + 1)) throw new Error('Dãy số hồ sơ đã vượt giới hạn.');
    writeAtomic(sequenceFile, JSON.stringify({ next_id: sequence + 1 }) + '\n');
    return 'c' + sequence;
  }

  function json(response, data, status = 200) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(data));
  }

  const documents = createDocuments({ dataDir, loadCases: () => loadState().records, readJSON, writeAtomic, fault, json });

  const handle = async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const url = new URL(request.url, 'http://localhost');
      if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const document = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return response.end(document);
      }
      if (url.pathname.startsWith('/api/cases/') && url.pathname.includes('/documents')) {
        return await documents(request, response, url.pathname);
      }
      if (request.method === 'GET' && url.pathname.startsWith('/documents/')) {
        let relative;try { relative = decodeURIComponent(url.pathname.slice('/documents/'.length)); } catch { throw fault(400, 'Địa chỉ tệp không hợp lệ.'); }
        const root = path.join(__dirname, 'public', 'documents');
        const file = path.resolve(root, relative), rel = path.relative(root, file);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw fault(404, 'Không tìm thấy tệp.');
        const type = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm' }[path.extname(file)] || 'application/octet-stream';
        response.writeHead(200, { 'Content-Type': type });
        return fs.createReadStream(file).on('error', () => response.destroy()).pipe(response);
      }
      if (request.method === 'GET' && url.pathname === '/favicon.ico') {
        response.writeHead(204);
        return response.end();
      }
      if (request.method === 'GET' && url.pathname === '/api/cases') {
        return json(response, loadState().records.map(compute).sort((a, b) => (Number(a.stt_goc) || 0) - (Number(b.stt_goc) || 0)));
      }
      if (request.method === 'GET' && url.pathname === '/api/exceptions') {
        const exceptions = readJSON(exceptionsFile);
        if (!Array.isArray(exceptions)) throw new Error('exceptions.json phải chứa một danh sách.');
        return json(response, exceptions);
      }
      if (request.method === 'GET' && url.pathname === '/api/reminders') {
        return json(response, listReminders(loadState().records, now()));
      }
      if (request.method === 'GET' && url.pathname === '/api/export.csv') {
        const columns = [
          ['ten', 'Tên sáng chế'], ['ma', 'Mã Havip'], ['loai', 'Loại'], ['nuoc', 'Nước'], ['sodon', 'Số đơn'],
          ['ngaynop', 'Ngày nộp đơn'], ['chudon', 'Người nộp đơn'], ['diachi', 'Địa chỉ người nộp đơn'],
          ['daidien', 'Mã đại diện'], ['trangthai', 'Trạng thái hồ sơ'], ['yctdnd', 'Yêu cầu TĐND'],
          ['han_tdnd', 'Hạn TĐND'], ['sobang', 'Số bằng'], ['ngaycap', 'Ngày cấp bằng'],
          ['danopden', 'Thời gian duy trì'], ['han_duytri', 'Hạn duy trì tiếp theo'],
          ['han_gan', 'Hạn gần nhất'], ['loai_han', 'Loại hạn'], ['ghichu', 'Ghi chú'], ['nguon', 'Nguồn dữ liệu'],
        ];
        const escape = value => {
          let text = String(value ?? '');
          if (/^[\s\u0000-\u001f]*[=+@-]/.test(text)) text = "'" + text;
          return '"' + text.replace(/"/g, '""') + '"';
        };
        const records = loadState().records.map(compute).sort((a, b) => (Number(a.stt_goc) || 0) - (Number(b.stt_goc) || 0));
        const rows = [columns.map(column => escape(column[1])).join(','),
          ...records.map(record => columns.map(column => escape(record[column[0]])).join(','))];
        response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="Havip-Docketing.csv"' });
        return response.end('\uFEFF' + rows.join('\r\n') + '\r\n');
      }
      const item = /^\/api\/cases\/([^/]+)$/.exec(url.pathname);
      const isCreate = url.pathname === '/api/cases' && request.method === 'POST';
      const isItemWrite = item && ['PUT', 'DELETE'].includes(request.method);
      if (!isCreate && !isItemWrite) return json(response, { error: 'Không tìm thấy địa chỉ yêu cầu.' }, 404);
      const origin = request.headers.origin;
      if (origin && origin !== 'http://' + request.headers.host && origin !== 'https://' + request.headers.host) {
        throw fault(403, 'Yêu cầu phải xuất phát từ trang ứng dụng.');
      }
      let input;
      if (request.method !== 'DELETE') {
        if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers['content-type'] || '')) {
          throw fault(415, 'Nội dung gửi lên phải là application/json.');
        }
        input = await readBody(request);
      }
      // The read and write below run synchronously after the complete body arrives.
      const { records, original } = loadState();
      if (isCreate) {
        const defaults = Object.fromEntries(TEXT_FIELDS.map(key => [key, '']));
        Object.assign(defaults, { stt_goc: positionFor(input, records), loai: 'Sáng chế',
          nuoc: 'Việt Nam', trangthai: 'Đang theo dõi', yctdnd: 'Chưa rõ',
          chudon_ke_thua: false, deadlines: [], events: [], priorities: [] });
        const record = cleanCase(input, defaults);
        if (!record.ten.trim()) throw fault(400, 'Nhập tên hồ sơ trước khi lưu.');
        record.id = nextId(records);
        records.push(record);
        saveState(records, original);
        return json(response, compute(record), 201);
      }
      let id;
      try { id = decodeURIComponent(item[1]); }
      catch { throw fault(400, 'Mã định danh trong địa chỉ không hợp lệ.'); }
      const index = records.findIndex(record => record.id === id);
      if (index < 0) return json(response, { error: 'Hồ sơ đã bị xóa hoặc không tồn tại.' }, 404);
      if (request.method === 'DELETE') {
        records.splice(index, 1);
        saveState(records, original);
        return json(response, { ok: true });
      }
      records[index] = cleanCase(input, records[index]);
      saveState(records, original);
      return json(response, compute(records[index]));
    } catch (error) {
      if (!error.status) console.error('Lỗi máy chủ', error.message);
      if (!response.headersSent) json(response, { error: error.status ? error.message : 'Không đọc hoặc lưu được dữ liệu. Kiểm tra thư mục data và cửa sổ máy chủ.' }, error.status || 500);
      else response.end();
    }
  };
  return { handle, readExportRecords: () => loadState().records, readCases: () => loadState().records.map(compute) };
}

module.exports = { createModule };
