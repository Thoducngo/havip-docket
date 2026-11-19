'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { APP_ID, cleanRecord, compute } = require('./modules/kdcn/core');

const KDCN_CASE = /^\/api\/cases\/[a-zA-Z0-9-]{1,100}$/;

function allowed(module, method, route) {
  const item = module === 'sc' ? /^\/api\/cases\/c\d+$/ : KDCN_CASE;
  const docs = module === 'sc'
    ? /^\/api\/cases\/c\d+\/documents(?:\/([a-f0-9]{32}))?$/
    : /^\/api\/cases\/[a-zA-Z0-9-]{1,100}\/documents(?:\/([a-f0-9]{32}))?$/;
  const attachment = docs.exec(route);
  if (attachment) return method === 'GET' || method === (attachment[1] ? 'DELETE' : 'POST');
  if (method === 'GET') return (module === 'sc'
    ? ['/api/cases', '/api/exceptions', '/api/reminders', '/api/export.csv']
    : ['/api/state', '/api/bootstrap', '/api/health', '/api/source', '/api/report', '/api/backup', '/api/export.csv']
  ).includes(route);
  if (method === 'POST') return route === '/api/cases' || (module === 'kdcn' && route === '/api/restore');
  return item.test(route) && (method === 'PUT' || (module === 'sc' && method === 'DELETE'));
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function collect(stream, limit = Infinity) {
  const chunks = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.length;
    if (length <= limit) chunks.push(chunk);
    else chunks.length = 0;
  }
  if (length > limit) throw Object.assign(new Error('Dữ liệu vượt giới hạn kích thước.'), { status: 413 });
  return Buffer.concat(chunks);
}

function connect(port, method, route, headers, body) {
  return new Promise((resolve, reject) => {
    const outgoing = http.request({ hostname: '127.0.0.1', port, path: route, method, headers, agent: false }, resolve);
    outgoing.setTimeout(30000, () => outgoing.destroy(new Error('Hết thời gian chờ máy chủ nguồn.')));
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

function createLiveSources({ scPort = 19000, kdPort = 8901, scConfig, kdDataDir }) {
  if (typeof scConfig !== 'string' || !path.isAbsolute(scConfig) || typeof kdDataDir !== 'string' || !path.isAbsolute(kdDataDir)) {
    throw new Error('Cấu hình nguồn cần đường dẫn tuyệt đối của từng app gốc.');
  }
  const kdInstance = crypto.createHash('sha256').update(path.resolve(kdDataDir).toLowerCase()).digest('hex');
  const scLogin = () => {
    const { user, password } = JSON.parse(fs.readFileSync(scConfig, 'utf8').replace(/^\uFEFF/, ''));
    if (typeof user !== 'string' || typeof password !== 'string' || !user || !password) {
      throw new Error('Thiếu thông tin truy cập nguồn sáng chế.');
    }
    return { Authorization: 'Basic ' + Buffer.from(user + ':' + password).toString('base64') };
  };
  const requestSC = (method, route, headers, body) => connect(scPort, method, route, { ...headers, ...scLogin() }, body);
  const requestKD = (method, route, headers, body) => connect(kdPort, method, route, headers, body);

  async function readJson(send, route) {
    const response = await send('GET', route);
    const bytes = await collect(response);
    if (response.statusCode !== 200) throw new Error('Nguồn không trả về dữ liệu.');
    return JSON.parse(bytes.toString('utf8'));
  }

  async function checkDesignSource() {
    const health = await readJson(requestKD, '/api/health');
    if (health.appId !== APP_ID || health.instance !== kdInstance) throw new Error('Nguồn KDCN không khớp thư mục cấu hình.');
  }

  function designView(state) {
    if (state.appId !== APP_ID || !Array.isArray(state.cases) || !Number.isSafeInteger(state.revision)) {
      throw new Error('Phản hồi nguồn KDCN không hợp lệ.');
    }
    return { ...state, cases: state.cases.map(record => compute(record)) };
  }

  async function validateDesignWrite(route, method, bytes, headers) {
    if (!KDCN_CASE.test(route) && route !== '/api/cases') return;
    let input;
    try { input = JSON.parse(bytes.toString('utf8')); }
    catch { return; } // The source reports malformed JSON using its native API response.
    const record = input?.record;
    if (!record || (!Object.hasOwn(record, 'deadlines') && !Object.hasOwn(record, 'han_tdnd'))) return;
    const session = await readJson(requestKD, '/api/bootstrap');
    if (session.token !== headers['x-kdcn-token']) return;
    const state = await readJson(requestKD, '/api/state');
    if (input.revision !== state.revision) return; // Let the native store return the conflict.
    const old = method === 'PUT' ? state.cases.find(row => row.id === route.split('/').at(-1)) : {};
    if (old) cleanRecord(record, old);
  }

  function source(module, send, readCases) {
    return {
      readCases,
      async handle(req, res, url) {
        const { method } = req;
        const route = url.pathname;
        if (!allowed(module, method, route)) return json(res, 404, { error: 'Không tìm thấy địa chỉ.' });
        const headers = {};
        for (const name of ['content-type', 'content-length', 'x-file-name', 'x-kdcn-token']) {
          if (req.headers[name] !== undefined) headers[name] = req.headers[name];
        }
        try {
          let body;
          if (method === 'POST' || method === 'PUT') {
            const limit = route.includes('/documents') ? 25 : module === 'sc' ? 2 : 64;
            body = await collect(req, limit * 1024 * 1024);
            headers['content-length'] = body.length;
          } else {
            delete headers['content-length'];
          }
          if (module === 'kdcn' && (method !== 'GET' || ['/api/bootstrap', '/api/state'].includes(route))) {
            await checkDesignSource();
          }
          if (module === 'kdcn' && body && /^application\/json(?:;|$)/i.test(headers['content-type'] || '')) {
            await validateDesignWrite(route, method, body, headers);
          }
          const response = await send(method, route + url.search, headers, body);
          const status = response.statusCode;
          if ((status === 401 && module === 'sc') || (status >= 300 && status < 400)) {
            response.resume();
            throw new Error('Nguồn từ chối kết nối.');
          }
          if (module === 'kdcn' && status < 300 && (route === '/api/state' || route === '/api/restore' ||
              method !== 'GET' && (route === '/api/cases' || KDCN_CASE.test(route)))) {
            const value = JSON.parse((await collect(response)).toString('utf8'));
            return json(res, status, designView(value));
          }
          for (const name of ['content-type', 'content-length', 'content-disposition', 'content-security-policy']) {
            if (response.headers[name] !== undefined) res.setHeader(name, response.headers[name]);
          }
          res.writeHead(status);
          await pipeline(response, res);
        } catch (error) {
          if (res.headersSent) return res.destroy();
          if (error.status) return json(res, error.status, { error: error.message });
          const name = module === 'sc' ? 'sáng chế' : 'KDCN';
          const message = method === 'GET' ? 'Không đọc được dữ liệu nguồn ' + name + '.'
            : 'Chưa xác nhận được thao tác tại nguồn ' + name + '. Bấm Làm mới để kiểm tra trước khi thử lại.';
          return json(res, 502, { error: message });
        }
      }
    };
  }

  const sc = source('sc', requestSC, async () => {
    const records = await readJson(requestSC, '/api/cases');
    if (!Array.isArray(records)) throw new Error('Phản hồi nguồn sáng chế không hợp lệ.');
    return records;
  });
  const readDesignState = async () => {
    await checkDesignSource();
    return readJson(requestKD, '/api/state');
  };
  const kdcn = source('kdcn', requestKD, async () => designView(await readDesignState()).cases);
  kdcn.readExportState = async () => {
    const { cases, source_hash: sourceHash } = await readDesignState();
    return { cases, sourceHash };
  };
  return { sc, kdcn };
}

module.exports = { createLiveSources };
