'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createExcelExport: createPatentExport, NAMES: patentNames } = require('./modules/sc/excel_export');
const { createExcelExport: createDesignExport, FILE_NAME } = require('./modules/kdcn/excel_export');

const modules = {
  sc: ['master', 'tdnd', 'duytri'],
  kdcn: ['master']
};

function fault(status, message) {
  return Object.assign(new Error(message), { status });
}

function readJSON(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function json(res, data, status = 200) {
  if (res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function samePath(left, right) {
  return path.relative(left, right) === '';
}

function copyFiles(module, dataDir, originals) {
  const dir = path.join(dataDir, module);
  const config = path.join(dir, 'export-config.json');
  const cfg = fs.existsSync(config) ? readJSON(config) : {};
  const root = path.join(dir, 'excel');
  if (cfg.enabled !== true) return {};
  const rootStat = fs.lstatSync(root, { throwIfNoEntry: false });
  if (!rootStat?.isDirectory() || rootStat.isSymbolicLink() ||
      !samePath(path.resolve(root), fs.realpathSync(root))) {
    throw fault(400, 'Thư mục bản sao Excel không hợp lệ.');
  }
  return Object.fromEntries(modules[module].map(key => {
    const filename = cfg.paths?.[key];
    if (typeof filename !== 'string' || (module === 'sc' ? !patentNames[key].test(filename) :
      filename.toLowerCase() !== FILE_NAME.toLowerCase())) {
      throw fault(400, 'Tên bản sao Excel không hợp lệ.');
    }
    const file = path.join(root, filename);
    if (originals.some(original => samePath(original, file))) throw fault(400, 'Chặng 3 chỉ cho phép cập nhật bản sao Excel.');
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 ||
        !samePath(file, fs.realpathSync(file)))) {
      throw fault(400, 'Đường dẫn phải trỏ đến một bản sao riêng trong thư mục Excel của docket.');
    }
    return [key, file];
  }));
}

function createExcelCopies({ dataDir, modulesDir, sources, originals = () => [] }) {
  const running = new Set();

  async function run(module, files) {
    if (module === 'kdcn') {
      const seedDir = path.join(modulesDir, 'kdcn', 'seed');
      const view = await sources.kdcn.readExportState();
      if (!Array.isArray(view.cases) || view.sourceHash !== readJSON(path.join(seedDir, 'state.json')).source_hash) {
        throw fault(409, 'Nguồn KDCN đã đổi bộ dữ liệu. Đối chiếu lại workbook trước khi xuất.');
      }
      const exporter = createDesignExport({ path: files.master }, {
        dataDir: path.join(dataDir, module),
        seedDir,
        load: () => view
      });
      return exporter.exportWorkbook({ path: files.master });
    }
    const cases = await sources.sc.readCases();
    const exporter = createPatentExport({
      dataDir: path.join(dataDir, 'sc'),
      loadCases: () => cases,
      readJSON,
      fault
    });
    return exporter(files);
  }

  return async function handle(module, req, route, res) {
    const method = req.method;
    try {
      const files = copyFiles(module, dataDir, originals());
      if (!Object.keys(files).length) return json(res, { error: 'Chưa cấu hình bản sao Excel cho docket này.' }, 404);
      const exists = Object.values(files).every(file => fs.existsSync(file));
      if (method === 'GET' && route === '/api/export/config') {
        return json(res, { files: Object.values(files).map(file => path.basename(file)), exists });
      }
      if (method !== 'POST' || route !== '/api/export/run') return json(res, { error: 'Không tìm thấy địa chỉ.' }, 404);
      if (req.headers['x-docket-excel-mode'] !== 'copy') return json(res, { error: 'Mở lại hộp thoại xuất bản sao Excel.' }, 403);
      if (!exists) return json(res, { error: 'Thiếu bản sao workbook của docket này.' }, 400);
      if (running.has(module)) return json(res, { error: 'Đang xuất Excel cho docket này.' }, 409);
      // The UI supplies no path or workbook content.
      req.resume();
      running.add(module);
      try {
        const result = await run(module, files);
        const failed = result.error || (result.jobs?.length && result.jobs.every(job => job.error));
        return json(res, result, failed ? 500 : 200);
      } finally {
        running.delete(module);
      }
    } catch (error) {
      if (/80070520/i.test(error.message)) {
        return json(res, { error: 'Windows không khởi tạo được Excel COM (0x80070520).' }, 500);
      }
      if (error.status) return json(res, { error: error.message }, error.status);
      return json(res, { error: 'Chưa hoàn tất xuất Excel. Kiểm tra bản sao và thư mục sao lưu trước khi thử lại.' }, 500);
    }
  };
}

module.exports = { createExcelCopies };
