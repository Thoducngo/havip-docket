'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { gzipSync } = require('node:zlib');
const CountryRules = require('./public/ui/countries');
const RenewalRules = require('./public/ui/renewals');
const GrantNumbers = require('./public/ui/grants');
const { createAttachments } = require('./attachments');
const {
  createStore
} = require('./store');
const {
  APP_ID,
  VERSION,
  CASE_MARKS,
  GROUPS,
  STATES,
  DEADLINE_STATES,
  FIELDS,
  compute,
  cleanRecord,
  csv,
  fault,
  todayVN,
  validateState
} = require('./core');
const ROOT = __dirname;
const CASE_HISTORY = /^\/api\/cases\/([a-zA-Z0-9-]{1,100})\/history$/;
const MAX_BODY = 64 * 1024 * 1024;
const PDF_ASSET_TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
  '.traineddata': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.pfb': 'application/octet-stream'
};

function body(req) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks = [];
    let oversized = false;
    req.on('data', b => {
      n += b.length;
      if (n > MAX_BODY) {
        oversized = true;
        chunks.length = 0;
      } else if (!oversized) chunks.push(b);
    });
    req.on('end', () => {
      if (oversized) return reject(fault(413, 'Dữ liệu vượt 64 MB.'));
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error();
        resolve(v);
      } catch {
        reject(fault(400, 'Nội dung JSON không hợp lệ.'));
      }
    });
    req.on('error', reject);
    req.on('aborted', () => reject(fault(400, 'Yêu cầu bị ngắt.')));
  });
}

function createModule(dataDir, { backupArchive } = {}) {
  const seedDir = path.join(ROOT, 'seed');
  const store = createStore(dataDir, seedDir, { migrateCountries: false, backupArchive });
  const token = crypto.randomBytes(32).toString('hex');
  const instance = crypto.createHash('sha256').update(dataDir.toLowerCase()).digest('hex');
  const json = (res, data, status = 200) => {
    const text = JSON.stringify(data);
    const headers = { 'Content-Type': 'application/json; charset=utf-8' };
    let payload = text;
    if (Buffer.byteLength(text) >= 1024) {
      headers.Vary = 'Accept-Encoding';
      const encodings = String(res.req.headers['accept-encoding'] || '').toLowerCase().split(',');
      const quality = name => {
        const match = encodings.find(entry => entry.split(';')[0].trim() === name);
        if (!match) return undefined;
        const parameter = match.split(';').slice(1).map(value => value.trim()).find(value => /^q\s*=/.test(value));
        return parameter ? Number(parameter.split('=')[1]) : 1;
      };
      if ((quality('gzip') ?? quality('*') ?? 0) > 0) {
        headers['Content-Encoding'] = 'gzip';
        payload = gzipSync(text, { level: 1 });
      }
    }
    res.writeHead(status, headers);
    res.end(payload);
  };
  const view = state => ({
    ...state,
    cases: state.cases.map(c => compute(c))
  });
  const handleAttachments = createAttachments({ dataDir, load: store.load, json, token });
  const handle = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const url = new URL(req.url, 'http://localhost');
      const document = /^\/api\/cases\/([a-zA-Z0-9-]{1,100})\/documents(?:\/([a-f0-9]{32}))?$/.exec(url.pathname);
      if (document) return await handleAttachments(req, res, document[1], document[2]);
      if (req.method === 'GET') {
        const asset = /^\/documents\/vendor\/(?:pdf|ocr)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(url.pathname);
        if (asset) {
          const type = PDF_ASSET_TYPES[path.extname(url.pathname)];
          const file = path.join(ROOT, 'public', url.pathname);
          if (!type || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw fault(404, 'Không tìm thấy tài nguyên đọc PDF.');
          res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'");
          res.writeHead(200, { 'Content-Type': type });
          return res.end(fs.readFileSync(file));
        }
        if (url.pathname === '/api/health') return json(res, {
          appId: APP_ID,
          version: VERSION,
          instance
        });
        if (url.pathname === '/api/bootstrap') return json(res, {
          appId: APP_ID,
          version: VERSION,
          token,
          groups: GROUPS,
          states: STATES,
          deadlineStates: DEADLINE_STATES,
          today: todayVN()
        });
        if (url.pathname === '/api/state') {
          const { audit, cases, ...state } = store.readSnapshot();
          const today = todayVN();
          return json(res, { ...state, today, cases: cases.map(({ history, ...record }) => compute(record, today)) });
        }
        const history = CASE_HISTORY.exec(url.pathname);
        if (history) {
          const record = store.readSnapshot().cases.find(item => item.id === history[1]);
          if (!record) throw fault(404, 'Hồ sơ không tồn tại.');
          return json(res, { id: record.id, rev: record.rev, history: record.history });
        }
        if (url.pathname === '/api/source') return json(res, JSON.parse(fs.readFileSync(path.join(dataDir, 'source.json'), 'utf8')));
        if (url.pathname === '/api/report') return json(res, JSON.parse(fs.readFileSync(path.join(dataDir, 'report.json'), 'utf8')));
        if (url.pathname === '/api/backup') {
          res.setHeader('Content-Disposition', 'attachment; filename="Havip-KDCN-Backup.json"');
          return json(res, {
            format: 'havip-kdcn-backup-v1',
            created: new Date().toISOString(),
            state: store.load()
          });
        }
        if (url.pathname === '/api/export.csv') {
          const columns = [...FIELDS, ['trangthai', 'Trạng thái'],
            ['next_date', 'Hạn đã xác nhận gần nhất'],
            ['next_label', 'Công việc'],
            ['renewal_state', 'Tình trạng gia hạn'],
            ['renewal_maximum', 'Thời hạn tối đa 15 năm'],
            ['renewal_tracking', 'Theo dõi gia hạn (JSON)'],
            ['pending_count', 'Số hạn cần xác nhận'],
            ['source_row', 'Dòng nguồn HO SO']
          ];
          let cases = store.load().cases.map(c => compute(c));
          if (url.searchParams.has('ids')) {
            const ids = new Set(url.searchParams.get('ids').split(','));
            cases = cases.filter(c => ids.has(c.id));
          }
          const rows = [columns.map(c => csv(c[1])).join(','), ...cases.map(c => columns.map(([k]) => csv(c[k])).join(','))];
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="Havip-KDCN.csv"'
          });
          return res.end('\uFEFF' + rows.join('\r\n') + '\r\n');
        }
        const files = {
          '/': 'index.html',
          '/index.html': 'index.html',
          '/app.js': 'app.js',
          '/style.css': 'style.css'
        };
        if (files[url.pathname]) {
          res.writeHead(200, {
            'Content-Type': url.pathname.endsWith('.js') ? 'text/javascript; charset=utf-8' : url.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8'
          });
          return res.end(fs.readFileSync(path.join(ROOT, 'public', files[url.pathname])));
        }
        if (url.pathname === '/favicon.ico') {
          res.writeHead(204);
          return res.end();
        }
        throw fault(404, 'Không tìm thấy địa chỉ.');
      }
      if (!['POST', 'PUT'].includes(req.method)) throw fault(405, 'Phương thức không được hỗ trợ.');
      if (req.headers['x-kdcn-token'] !== token) throw fault(403, 'Phiên làm việc đã hết. Tải lại trang rồi thử lại.');
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw fault(415, 'Nội dung phải là JSON.');
      const input = await body(req);
      const current = req.method === 'PUT' ? store.readSnapshot() : store.load();
      store.checkRevision(input, current);
      if (url.pathname === '/api/restore' && req.method === 'POST') {
        if (input.backup?.format !== 'havip-kdcn-backup-v1') throw fault(400, 'Không đúng định dạng bản sao lưu KDCN.');
        const next = validateState(input.backup.state, store.sourceHash);
        return json(res, view(store.save(next, current, 'restore')));
      }
      const match = /^\/api\/cases\/([a-zA-Z0-9-]{1,100})$/.exec(url.pathname);
      if (url.pathname === '/api/cases' && req.method === 'POST') {
        const record = CountryRules.withDefault(cleanRecord(input.record));
        if (RenewalRules.isVietnam(record)) record.sobang = GrantNumbers.normalize(record.sobang).value;
        Object.assign(record, {
          id: crypto.randomUUID(),
          rev: 1,
          history: [{
            at: new Date().toISOString(),
            action: 'Tạo hồ sơ'
          }],
          source_row: 0,
          source_inherited: [],
          issues: []
        });
        current.cases.push(record);
        // Save uses a fresh pre-change snapshot for backup and the audit sequence.
        return json(res, view(store.save(current, store.load(), 'create', record.id)), 201);
      }
      if (match && req.method === 'PUT') {
        const index = current.cases.findIndex(c => c.id === match[1]);
        if (index < 0) throw fault(404, 'Hồ sơ không tồn tại.');
        const old = current.cases[index];
        let record = cleanRecord(input.record, old);
        const keys = Object.keys(input.record);
        const marking = keys.length > 0 && keys.every(key => Object.hasOwn(CASE_MARKS, key));
        if (!marking) {
          record = CountryRules.withDefault(record);
          if (RenewalRules.isVietnam(record)) record.sobang = GrantNumbers.normalize(record.sobang).value;
          keys.push('nuoc', 'sobang');
        }
        const changed = [...new Set(keys)].filter(k => JSON.stringify(old[k]) !== JSON.stringify(record[k]));
        const action = marking ? 'Đánh dấu màu' : record.archived !== old.archived ? (record.archived ? 'Lưu trữ hồ sơ' : 'Mở lại hồ sơ') : 'Sửa hồ sơ';
        record.rev = old.rev + 1;
        record.history = [...(old.history || []).slice(-498), {
          at: new Date().toISOString(),
          action,
          fields: changed
        }];
        const cases = current.cases.slice();
        cases[index] = record;
        const saved = store.save({ ...current, cases }, current, 'update', record.id);
        const today = todayVN();
        return json(res, { revision: saved.revision, today, record: compute(saved.cases[index], today) });
      }
      throw fault(404, 'Không tìm thấy địa chỉ.');
    } catch (e) {
      if (!e.status) console.error('Lỗi dữ liệu:', e.code || e.name);
      json(res, {
        error: e.status ? e.message : 'Không đọc hoặc lưu được dữ liệu. Xem thư mục data và nhật ký máy chủ.'
      }, e.status || 500);
    }
  };
  return {
    handle,
    readCases: () => view(store.load()).cases,
    readExportState: () => ({ cases: store.load().cases, sourceHash: store.sourceHash }),
    close: store.release
  };
}

module.exports = { createModule };
