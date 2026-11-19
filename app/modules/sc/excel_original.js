'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const LABELS = { master: 'HỒ SƠ', tdnd: 'TĐND', duytri: 'Duy trì' };
const NAMES = {
  master: /^Theo_doi_ho_so_SC(?:-2)?\.xls$/i,
  tdnd: /^Sang_che_chua_yeu_cau_TDND(?:-2)?\.xls$/i,
  duytri: /^Sang_che_can_nop_duy_tri(?:-2)?\.xlsx$/i,
};
const KEYS = Object.keys(NAMES);
const EMPTY = { master: '', tdnd: '', duytri: '' };

function runPowerShell(mode, args) {
  const program = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = path.join(__dirname, 'apply_excel_export.ps1');
  const env = { ...process.env, PSModulePath: path.join(path.dirname(program), 'Modules') };
  return new Promise((resolve, reject) => {
    execFile(program, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Mode', mode, ...args],
      { env, timeout: 15 * 60 * 1000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
        if (error) reject(new Error((stderr || error.message).trim().slice(0, 600)));
        else resolve();
      });
  });
}

function createExcelExport({ dataDir, loadCases, readJSON, writeAtomic, readBody, fault, json }) {
  const configFile = path.join(dataDir, 'export_config.json');
  let running = false;

  function parsePaths(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw fault(400, 'Cấu hình đường dẫn không hợp lệ.');
    const cfg = {};
    for (const key of KEYS) {
      if (typeof input[key] !== 'string') throw fault(400, 'Thiếu đường dẫn ' + LABELS[key] + '.');
      const value = input[key].trim();
      if (value && (!/^[A-Za-z]:[\\/]/.test(value) || /[\x00-\x1f:*?"<>|]/.test(value.slice(2)) ||
          !NAMES[key].test(path.win32.basename(value)))) {
        throw fault(400, 'Nhập đường dẫn tuyệt đối đến đúng tên file ' + LABELS[key] + ' trên máy chủ Windows.');
      }
      cfg[key] = value ? path.win32.normalize(value) : '';
    }
    return cfg;
  }

  function getConfig() {
    return fs.existsSync(configFile) ? parsePaths(readJSON(configFile)) : { ...EMPTY };
  }

  function locate(cfg, key) {
    if (!cfg[key]) return '';
    try {
      const file = fs.realpathSync(cfg[key]);
      return NAMES[key].test(path.basename(file)) && fs.statSync(file).isFile() ? file : '';
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) return '';
      throw error;
    }
  }

  async function run(cfg) {
    const resolved = Object.fromEntries(KEYS.map(key => [key, locate(cfg, key)]));
    if (!Object.values(resolved).some(Boolean)) throw fault(400, 'Chưa tìm thấy file Excel gốc đã cấu hình.');
    if (process.platform !== 'win32') throw fault(501, 'Xuất Excel cần Windows và Microsoft Excel trên máy chủ.');
    const work = fs.mkdtempSync(path.join(dataDir, 'export-'));
    const files = Object.fromEntries(['paths', 'dump', 'plan', 'report'].map(key => [key, path.join(work, key + '.json')]));
    try {
      writeAtomic(files.paths, JSON.stringify(resolved));
      await runPowerShell('dump', ['-PathsFile', files.paths, '-OutFile', files.dump]);
      const dump = readJSON(files.dump);
      const { buildPlan } = require('./export_plan');
      const plan = buildPlan(loadCases(), dump);
      let jobs = [];
      if (plan.jobs.length) {
        for (const job of plan.jobs) {
          if (resolved[job.key] !== job.path) throw new Error('Kế hoạch chứa đường dẫn khác cấu hình.');
          job.sha256 = dump[job.key].sha256;
        }
        writeAtomic(files.plan, JSON.stringify(plan));
        await runPowerShell('apply', ['-PlanFile', files.plan, '-ReportFile', files.report]);
        jobs = readJSON(files.report).jobs;
      }
      return { jobs: KEYS.map(key => {
        const job = jobs.find(j => j.key === key);
        if (!job) return { key, label: LABELS[key], updated: 0, added: 0, skipped: 0,
          error: cfg[key] ? (dump[key]?.error || 'Không đọc được sheet cần xuất hoặc chưa tìm thấy file.') : 'Chưa cấu hình đường dẫn.' };
        const expected = plan.jobs.find(j => j.key === key);
        return { ...job, label: LABELS[key], sheets: expected.sheets.map(s => ({
          sheet: s.sheet, matched: s.rowsTouched || 0, matchedRows: s.matchedRows || 0,
          unmatchedRows: s.unmatchedRows || [], registryRows: s.registryRows || [],
          ...job.sheets?.find(result => result.sheet === s.sheet),
          added: job.error ? 0 : s.appends.length,
        })) };
      }) };
    } catch (error) {
      throw fault(500, 'Xuất Excel chưa hoàn tất. ' + error.message);
    } finally {
      for (const file of Object.values(files)) {
        try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') console.error(error.code); }
      }
      try { fs.rmdirSync(work); } catch (error) { console.error(error.code); }
    }
  }

  return async (request, response, route) => {
    const method = request.method;
    if (method === 'GET' && route === '/api/export/config') {
      const cfg = getConfig();
      return json(response, { cfg, exists: Object.fromEntries(KEYS.map(key => [key, Boolean(locate(cfg, key))])) });
    }
    const download = /^\/api\/export\/download\/(master|tdnd|duytri)$/.exec(route);
    if (method === 'GET' && download) {
      const file = locate(getConfig(), download[1]);
      if (!file) throw fault(404, 'Chưa có file Excel ở đường dẫn đã cấu hình.');
      const stream = fs.createReadStream(file);
      stream.once('error', () => {
        if (!response.headersSent) json(response, { error: 'Không đọc được file Excel.' }, 500);
        else response.destroy();
      });
      stream.once('open', () => {
        response.writeHead(200, { 'Content-Type': file.toLowerCase().endsWith('.xlsx') ?
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/vnd.ms-excel',
        'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(path.basename(file)) });
        stream.pipe(response);
      });
      response.once('close', () => stream.destroy());
      return;
    }
    const save = method === 'PUT' && route === '/api/export/config';
    const start = method === 'POST' && route === '/api/export/run';
    const open = method === 'POST' && route === '/api/export/open-folder';
    if (!save && !start && !open) throw fault(404, 'Không tìm thấy chức năng xuất này.');
    const origin = request.headers.origin;
    if (origin && origin !== 'http://' + request.headers.host && origin !== 'https://' + request.headers.host) {
      throw fault(403, 'Yêu cầu phải xuất phát từ trang ứng dụng.');
    }
    if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers['content-type'] || '')) {
      throw fault(415, 'Nội dung gửi lên phải là application/json.');
    }
    if (running && (save || start)) throw fault(409, 'Đang xuất Excel. Vui lòng chờ lượt hiện tại kết thúc.');
    const body = await readBody(request);
    if (running && (save || start)) throw fault(409, 'Đang xuất Excel. Vui lòng chờ lượt hiện tại kết thúc.');
    if (save) {
      const cfg = parsePaths(body);
      writeAtomic(configFile, JSON.stringify(cfg, null, 2) + '\n');
      return json(response, { ok: true });
    }
    const cfg = getConfig();
    if (open) {
      if (process.platform !== 'win32') throw fault(501, 'Chức năng mở thư mục cần máy chủ Windows.');
      const file = KEYS.map(key => locate(cfg, key)).find(Boolean);
      if (!file) throw fault(400, 'Chưa tìm thấy file Excel gốc đã cấu hình.');
      const folder = path.dirname(file);
      const explorer = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
      await new Promise((resolve, reject) => {
        const child = execFile(explorer, [folder], { windowsHide: false });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
      });
      return json(response, { ok: true, folder });
    }
    if (JSON.stringify(parsePaths(body.cfg)) !== JSON.stringify(cfg)) {
      throw fault(409, 'Đường dẫn đã thay đổi. Mở lại cửa sổ xuất để kiểm tra.');
    }
    running = true;
    try { return json(response, await run(cfg)); }
    finally { running = false; }
  };
}

module.exports = { createExcelExport };
