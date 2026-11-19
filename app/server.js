'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { BlockList, isIPv4 } = require('node:net');
const { networkInterfaces } = require('node:os');
const sc = require('./modules/sc/server');
const kdcn = require('./modules/kdcn/server');
const { createLiveSources } = require('./live-sources');
const { createExcelCopies } = require('./excel-copy');
const { createOriginalExports } = require('./excel-original');
const { tableExport } = require('./table-xlsx');
const { LOCKED } = require('./online-license');

const root = __dirname;
const address = '127.0.0.1';
const sessionName = 'havip_docket_activation';
const sessionSeconds = 365 * 24 * 60 * 60;
const site = path.join(root, 'public');
const title = 'Havip-Docketing System';
const forbiddenPorts = new Set([8899, 8901, 19000]);
const timeVN = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' });

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function loadActivationKey(file) {
  const config = readJson(file);
  if (typeof config.key !== 'string') throw Error('Cấu hình kích hoạt không hợp lệ.');
  return config.key.trim();
}

function digest(value) {
  return crypto.createHash('sha256').update(value).digest();
}

function equalBytes(a, b) {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sessionSecret(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'activation-secret');
  try {
    fs.writeFileSync(file, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const secret = fs.readFileSync(file);
  if (secret.length !== 32) throw Error('Khóa phiên kích hoạt không hợp lệ.');
  return secret;
}

function requireCutoverData(dataDir) {
  const files = ['sc/cases.json', 'sc/exceptions.json', 'sc/sequence.json', 'kdcn/state.json'];
  if (files.some(name => !fs.statSync(path.join(dataDir, name), { throwIfNoEntry: false })?.isFile())) {
    throw new Error('Bộ dữ liệu chuyển cổng thiếu tệp bắt buộc.');
  }
}

function configureLan(lan) {
  if (lan === undefined) return null;
  const { address: lanAddress, subnet } = lan || {};
  const match = typeof subnet === 'string' && /^([^/]+)\/([0-9]{1,2})$/.exec(subnet);
  if (!isIPv4(lanAddress || '') || !match || !isIPv4(match[1]) || Number(match[2]) < 1 || Number(match[2]) > 32) {
    throw Error('Cấu hình địa chỉ hoặc dải mạng LAN không hợp lệ.');
  }
  const allowed = new BlockList();
  allowed.addSubnet(match[1], Number(match[2]));
  if (!allowed.check(lanAddress)) throw Error('Địa chỉ máy chủ cần thuộc dải mạng LAN đã cấu hình.');
  return { address: lanAddress, allowed };
}

function createApp({ activationFile = path.join(root, 'activation.json'), dataDir = path.join(root, 'data'),
  upstreams, directSources, productionDataDir, excelOriginals, excelConfigs, excelExecution, lan, nasMode = false,
  disableOriginalExcel = false, onlineLicense, backupArchive } = {}) {
  if ([upstreams, directSources, productionDataDir].filter(Boolean).length > 1) throw new Error('Chỉ chọn một chế độ dữ liệu.');
  if (directSources) {
    for (const [directory, files] of [[directSources.scDataDir, ['cases.json', 'exceptions.json', 'sequence.json']], [directSources.kdDataDir, ['state.json']]]) {
      if (typeof directory !== 'string' || !path.isAbsolute(directory) || files.some(file => !fs.statSync(path.join(directory, file), { throwIfNoEntry: false })?.isFile())) throw new Error('Thiếu dữ liệu hiện có; không tạo dữ liệu mẫu để thay thế.');
    }
  }
  if (directSources) directSources = { ...directSources, scDataDir: path.resolve(directSources.scDataDir), kdDataDir: path.resolve(directSources.kdDataDir) };
  const network = configureLan(lan);
  const recordsDir = productionDataDir || dataDir;
  if (productionDataDir) requireCutoverData(recordsDir);
  const secret = sessionSecret(dataDir);
  const remote = upstreams && createLiveSources(upstreams);
  const mode = remote || directSources || nasMode ? 'live' : productionDataDir ? 'cutover' : 'snapshot';
  const modules = remote || {
    sc: sc.createModule(directSources?.scDataDir || path.join(recordsDir, 'sc'), { backupArchive }),
    kdcn: kdcn.createModule(directSources?.kdDataDir || path.join(recordsDir, 'kdcn'), { backupArchive })
  };
  const excelCopies = excelConfigs || directSources ? createOriginalExports({
    sources: modules, modulesDir: path.join(root, 'modules'),
    scDataDir: directSources?.scDataDir || path.dirname(excelConfigs.sc),
    kdDataDir: directSources?.kdDataDir || path.join(path.dirname(excelConfigs.kdcn), 'data'),
    configFiles: excelConfigs, execution: excelExecution
  }) : createExcelCopies({ dataDir, modulesDir: path.join(root, 'modules'), sources: modules, originals: excelOriginals });
  const attempts = [];

  function sign(expiry, key) {
    return crypto.createHmac('sha256', secret).update(expiry + '.').update(digest(key)).digest();
  }

  function active(req, key) {
    if (!key) return false;
    const cookie = (req.headers.cookie || '').split(/;\s*/).find(value => value.startsWith(sessionName + '='));
    const match = /^(\d{10,})\.([0-9a-f]{64})$/.exec(cookie?.slice(sessionName.length + 1) || '');
    return Boolean(match && Number(match[1]) > Date.now() && equalBytes(sign(match[1], key), Buffer.from(match[2], 'hex')));
  }

  async function summary() {
    const today = timeVN.format(new Date());
    const [scRecords, kdRecords] = await Promise.all([modules.sc.readCases(), modules.kdcn.readCases()]);
    const records = { sc: scRecords, kdcn: kdRecords };
    const pendingSC = records.sc.map(r => ({ date: r.han_gan_iso, label: r.loai_han }));
    const pendingKD = records.kdcn.filter(r => !r.renewal.reminders_stopped).flatMap(r => r.active_deadlines);
    function next(list) {
      const task = list.filter(d => d.date && d.date >= today).sort((a, b) => a.date.localeCompare(b.date))[0];
      return task ? { date: task.date, label: task.label } : null;
    }
    return {
      mode,
      sc: { count: records.sc.length, next: next(pendingSC) },
      kdcn: { count: records.kdcn.length, next: next(pendingKD) }
    };
  }

  function issueCookie(res, key) {
    const expiry = String(Date.now() + sessionSeconds * 1000);
    const token = expiry + '.' + sign(expiry, key).toString('hex');
    res.setHeader('Set-Cookie', sessionName + '=' + token + '; Path=/; Max-Age=' + sessionSeconds + '; HttpOnly; SameSite=Strict');
  }

  async function activate(req, res, key) {
    if (!onlineLicense && !key) return json(res, 503, { error: 'Chưa cấu hình key. Chủ app cần điền key trong activation.json.' });
    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'Nội dung phải là JSON.' });
    const cutoff = Date.now() - 60_000;
    while (attempts.length && attempts[0] < cutoff) attempts.shift();
    if (attempts.length >= 10) return json(res, 429, { error: 'Đã thử quá nhiều lần. Vui lòng đợi một phút.' });
    attempts.push(Date.now());
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size <= 4096) chunks.push(chunk);
    }
    if (size > 4096) return json(res, 413, { error: 'Nội dung kích hoạt quá dài.' });
    let supplied;
    try { supplied = JSON.parse(Buffer.concat(chunks).toString('utf8'))?.key; }
    catch { return json(res, 400, { error: 'Nội dung kích hoạt không hợp lệ.' }); }
    if (onlineLicense) {
      const result = await onlineLicense.activate(supplied);
      if (!result.allowed) {
        const denied = result.code === 'LICENSE_INVALID_LICENSE' || result.code === 'LICENSE_INVALID_REQUEST';
        return json(res, 403, { code: result.code, error: denied ? 'Key giấy phép không đúng. Kiểm tra và nhập lại.' : LOCKED });
      }
      key = onlineLicense.sessionKey();
    } else if (typeof supplied !== 'string' || !equalBytes(digest(supplied.trim()), digest(key))) {
      return json(res, 401, { error: 'Key không đúng. Kiểm tra key rồi nhập lại.' });
    }
    issueCookie(res, key);
    json(res, 200, { ok: true });
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const host = req.headers.host;
      const port = server.address()?.port;
      const { localAddress, remoteAddress } = req.socket;
      const local = localAddress === address && remoteAddress === address &&
        [address + ':' + port, 'localhost:' + port].includes(host);
      const onLan = network && localAddress === network.address && host === network.address + ':' + port &&
        isIPv4(remoteAddress || '') && network.allowed.check(remoteAddress);
      if (!(local || onLan) ||
          req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== 'http://' + host)) {
        return json(res, 403, { error: 'Địa chỉ hoặc nguồn yêu cầu không hợp lệ.' });
      }
      if (!req.url.startsWith('/') || req.url.startsWith('//')) return json(res, 400, { error: 'Địa chỉ không hợp lệ.' });
      const url = new URL(req.url, 'http://' + host);
      const get = req.method === 'GET';
      if (get && url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
      if (get && url.pathname === '/docket.css') return staticFile(res, 'docket.css', 'text/css');
      if (get && url.pathname === '/docket.js') return staticFile(res, 'docket.js', 'text/javascript');
      if (get && url.pathname === '/excel-copy.js') return staticFile(res, 'excel-copy.js', 'text/javascript');
      if (get && url.pathname === '/table-xlsx.js') return staticFile(res, 'table-xlsx.js', 'text/javascript');
      const match = /^\/(sc|kdcn)(\/.*)?$/.exec(url.pathname);
      const isModulePage = match && ['', '/', '/index.html'].includes(match[2] || '');
      const isEntry = get && (url.pathname === '/' || isModulePage);
      const key = onlineLicense ? onlineLicense.sessionKey() : loadActivationKey(activationFile);
      if (req.method === 'POST' && url.pathname === '/activation') return await activate(req, res, key);
      let activated = active(req, key);
      if (onlineLicense) {
        if (get && url.pathname === '/license-status.js') return staticFile(res, 'license-status.js', 'text/javascript');
        const status = onlineLicense.status();
        if (get && url.pathname === '/license/status') return json(res, 200, status);
        if (!status.allowed) {
          if (isEntry) return staticFile(res, 'license.html', 'text/html');
          return json(res, 403, { error: LOCKED, code: status.code });
        }
        if (!activated && isEntry) {
          issueCookie(res, key);
          activated = true;
        }
      }
      if (get && url.pathname === '/') return staticFile(res, activated ? 'choose.html' : 'activate.html', 'text/html', activated && mode, Boolean(onlineLicense));
      if (url.pathname === '/activation/reset') {
        if (req.method !== 'POST') {
          res.setHeader('Allow', 'POST');
          return json(res, 405, { error: 'Chức năng này chỉ nhận yêu cầu POST.' });
        }
        if (!activated) return json(res, 401, { error: 'Cần kích hoạt ứng dụng.' });
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
          return json(res, 415, { error: 'Nội dung phải là JSON.' });
        }
        req.resume();
        res.setHeader('Set-Cookie', sessionName + '=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Strict');
        return json(res, 200, { ok: true });
      }
      if (!activated) {
        if (get && match && (!match[2] || match[2] === '/')) {
          res.writeHead(303, { Location: '/' });
          return res.end();
        }
        return json(res, 401, { error: 'Cần kích hoạt ứng dụng.' });
      }
      if (get && url.pathname === '/dockets') {
        try { return json(res, 200, await summary()); }
        catch { return json(res, 502, { error: 'Không đọc được số liệu từ hai app nguồn.' }); }
      }
      if (!match) return json(res, 404, { error: 'Không tìm thấy địa chỉ.' });
      const route = match[2] || '/';
      if (route.startsWith('//') || route === '/api/shutdown') {
        return json(res, 404, { error: 'Địa chỉ chưa khả dụng.' });
      }
      if (!get && (req.headers['x-docket-data-mode'] ?? 'snapshot') !== mode) {
        return json(res, 409, { error: 'Chế độ dữ liệu đã thay đổi. Tải lại trang và mở lại hồ sơ trước khi lưu.' });
      }
      if (route === '/api/export/table-snapshot' || route === '/api/export/table.xlsx') {
        return await tableExport(match[1], modules[match[1]], timeVN.format(new Date()), req, res, route);
      }
      if (route.startsWith('/api/export/')) {
        if (disableOriginalExcel) return json(res, 403, { error: 'Xuất Excel gốc chỉ chạy trên bản PC' });
        return await excelCopies(match[1], req, route, res);
      }
      if (remote && route.startsWith('/api/')) {
        return await remote[match[1]].handle(req, res, new URL(route + url.search, 'http://127.0.0.1'));
      }
      if (mode !== 'snapshot' && get && ['/', '/index.html'].includes(route)) {
        const name = match[1];
        const script = name === 'sc' ? "'self' 'unsafe-inline' 'wasm-unsafe-eval'" : "'self'";
        res.setHeader('Content-Security-Policy', "default-src 'self'; script-src " + script + "; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
        return sendFile(res, path.join(root, 'modules', name, 'public', 'index.html'), 'text/html', mode, Boolean(onlineLicense));
      }
      if (remote) return serveModuleAsset(match[1], route, req, res);
      req.url = route + url.search;
      await modules[match[1]].handle(req, res);
    } catch {
      if (res.headersSent) return res.destroy();
      json(res, 500, { error: 'Không xử lý được yêu cầu. Kiểm tra cấu hình và dữ liệu cục bộ.' });
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  if (!remote) server.on('close', modules.kdcn.close);
  return server;
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function sendFile(res, file, type, mode, withLicense = false) {
  const bytes = fs.readFileSync(file);
  let content = mode ? bytes.toString('utf8').replace('<head>', '<head><meta name="havip-data-mode" content="' + mode + '">') : bytes;
  if (withLicense) content = content.toString('utf8').replace('</head>', '<script defer src="/license-status.js"></script></head>');
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
  res.end(content);
}

function staticFile(res, file, type, mode, withLicense) {
  return sendFile(res, path.join(site, file), type, mode, withLicense);
}

const assetTypes = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.bcmap': 'application/octet-stream',
  '.traineddata': 'application/octet-stream', '.ttf': 'font/ttf', '.pfb': 'application/octet-stream'
};

function serveModuleAsset(name, route, req, res) {
  const documents = /^\/documents\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(route);
  const kdAssets = name === 'kdcn' && ['/app.js', '/style.css'].includes(route);
  const type = assetTypes[path.extname(route)];
  if (req.method !== 'GET' || !type || (!documents && !kdAssets)) {
    return json(res, 404, { error: 'Không tìm thấy địa chỉ.' });
  }
  const file = path.join(root, 'modules', name, 'public', route);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    return json(res, 404, { error: 'Không tìm thấy tài nguyên.' });
  }
  if (documents && ['.js', '.mjs'].includes(path.extname(route))) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'");
  }
  return sendFile(res, file, type);
}

if (require.main === module) {
  try {
    const cutover = process.argv.includes('--cutover');
    const snapshot = process.argv.includes('--snapshot');
    if (cutover && snapshot) throw new Error('Chỉ chọn một chế độ dữ liệu.');
    const productionDataDir = cutover ? path.join(root, 'data', 'production') : undefined;
    const port = Number(process.env.HAVIP_DOCKET_PORT || 19001);
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || (forbiddenPorts.has(port) && !(cutover && port === 8899))) {
      throw new Error('Chọn cổng app gộp khác các cổng nguồn.');
    }
    const activationFile = path.join(root, 'activation.json');
    loadActivationKey(activationFile);
    const lanFile = path.join(root, 'lan.json');
    const lan = !snapshot && fs.existsSync(lanFile) ? readJson(lanFile) : undefined;
    const lanPresent = lan && Object.values(networkInterfaces()).flat().some(entry => entry.address === lan.address && !entry.internal);
    if (lan && !lanPresent) console.error('Địa chỉ LAN cấu hình chưa có trên máy. App chỉ mở trên máy chủ.');
    let upstreams;
    let directSources;
    let excelConfigs;
    let excelOriginals;
    if (!snapshot) {
      const { scConfig, kdDataDir } = readJson(path.join(root, 'live-sources.json'));
      const modeFile = path.join(root, 'runtime-mode.json');
      const selected = process.argv.includes('--live') ? 'live' : process.argv.includes('--direct') ? 'direct' : fs.existsSync(modeFile) ? readJson(modeFile).mode : 'live';
      if (!['direct', 'live'].includes(selected)) throw new Error('Chế độ dữ liệu phải là direct hoặc live.');
      if (!cutover) {
        if (selected === 'direct') directSources = { scDataDir: path.join(path.dirname(scConfig), 'data'), kdDataDir };
        else upstreams = { scConfig, kdDataDir };
        excelConfigs = { sc: path.join(path.dirname(scConfig), 'data', 'export_config.json'), kdcn: path.join(path.dirname(kdDataDir), 'config.json') };
      }
      excelOriginals = () => {
        const scExport = readJson(path.join(path.dirname(scConfig), 'data', 'export_config.json'));
        const kdExport = readJson(path.join(path.dirname(kdDataDir), 'config.json')).excelExport;
        return [...Object.values(scExport), kdExport?.path].filter(file => typeof file === 'string' && file);
      };
    }
    const executionFile = path.join(root, 'excel-worker.json');
    const excelExecution = fs.existsSync(executionFile) ? readJson(executionFile) : undefined;
    const server = createApp({ activationFile, upstreams, directSources, productionDataDir, excelOriginals, excelConfigs, excelExecution, lan });
    server.on('error', error => {
      server.close();
      console.error('Không mở được cổng app gộp:', error.code);
      process.exitCode = 1;
    });
    server.listen(port, lanPresent ? '0.0.0.0' : address, () => {
      console.log(title + ' http://' + address + ':' + port + (snapshot ? ' · Bản sao thử nghiệm' : ' · Dữ liệu thật'));
      if (lanPresent) console.log('Mạng nội bộ: http://' + lan.address + ':' + port);
    });
    process.once('SIGINT', () => server.close());
    process.once('SIGTERM', () => server.close());
  } catch (error) {
    console.error('Không khởi động được Havip-Docketing System.', error.code || error.message);
    process.exitCode = 1;
  }
}

module.exports = { createApp };
