'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { fault } = require('./core');
const { atomic } = require('./store');

const FILE_NAME = 'Theo doi ho so KDCN.xls';
const COLUMNS = {
  ten: 2, ma: 3, makh: 4, ngaynop: 5, sodon: 6, ngay_cnd: 10, congbo: 12,
  ngaycap: 16, sobang: 17, tinhtrang_gh1: 20, tinhtrang_gh2: 23, chudon: 24,
  diachi: 25, locarno: 26, phuongan: 27, soanh: 28, ghichu: 30
};
const DATE_FIELDS = new Set(['ngaynop', 'ngay_cnd', 'ngaycap']);
const text = value => String(value ?? '').trim();
const identity = value => text(value).normalize('NFKC').toUpperCase().replace(/[‐‑–—]/g, '-').replace(/\s/g, '').replace(/^[-]+$/, '');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const run = promisify(execFile);

function planFromSource(cases, seed, source, saved, dump) {
  const rows = new Map(source.sheets.find(sheet => sheet.name === 'HO SO').rows.map(row => [row.row, row.cells]));
  const rawDates = new Map(seed.cases.map(c => [c.id, Object.fromEntries([...DATE_FIELDS].flatMap(key => {
    const value = rows.get(c.source_row)?.find(cell => cell.col === COLUMNS[key] - 1)?.value;
    return /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(text(value)) ? [[key, text(value)]] : [];
  }))]));
  const baseline = new Map(seed.cases.map(c => [c.id, c]));
  for (const [id, values] of Object.entries(saved)) baseline.set(id, { ...baseline.get(id), ...values, id });
  return buildPlan(cases, [...baseline.values()], dump, rawDates);
}

function excelValue(value, key, date1904) {
  if (typeof value !== 'number' || !DATE_FIELDS.has(key)) return text(value);
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const date = new Date(epoch + Math.floor(value) * 86400000);
  return date.getUTCFullYear() >= 1901 && date.getUTCFullYear() <= 2100 ? date.toISOString().slice(0, 10) : text(value);
}

function findRows(c, previous, rows) {
  const numbers = new Set([identity(c.sodon), identity(previous?.sodon)].filter(Boolean));
  const codes = new Set([identity(c.ma), identity(previous?.ma)].filter(Boolean));
  const byNumber = rows.filter(row => numbers.has(identity(row.sodon)));
  const byCode = rows.filter(row => codes.has(identity(row.ma)));
  if (byNumber.length) {
    const both = byNumber.filter(row => codes.has(identity(row.ma)));
    return { rows: both.length ? both : byNumber, conflict: false };
  }
  // A different application number on the same code is an identity conflict.
  const fallback = byCode.filter(row => !identity(row.sodon) || !numbers.size);
  return { rows: byCode, conflict: fallback.length !== byCode.length };
}

function buildPlan(cases, baseline, dump, rawDates = new Map()) {
  const writes = [], appends = [], skipped = [], receipts = [];
  const known = new Map(baseline.map(c => [c.id, c]));
  const matches = cases.map(c => findRows(c, known.get(c.id), dump.rows));
  const claims = new Map();
  for (const { rows } of matches) {
    for (const row of rows) claims.set(row.r, (claims.get(row.r) || 0) + 1);
  }
  let lastRow = dump.maxRow, stt = dump.maxStt;
  for (const [i, c] of cases.entries()) {
    const previous = known.get(c.id);
    const { rows, conflict } = matches[i];
    const label = c.sodon || c.ma || `Dòng nguồn ${c.source_row || 'chưa có'}`;
    const omit = (key, reason) => skipped.push({ label, field: key || '', reason });
    const row = !conflict && rows.length === 1 && claims.get(rows[0].r) === 1 ? rows[0] : null;
    const values = {};
    const cells = [];
    if (!row && (rows.length || previous || c.source_row || !identity(c.sodon || c.ma))) {
      omit('', conflict ? 'Số đơn khác nhau trên cùng mã hồ sơ.' : rows.length ? 'Có nhiều dòng hoặc hồ sơ cùng nhận dạng.' : 'Chưa xác định được dòng tương ứng trong Excel.');
      continue;
    }
    if (!row && cases.some((other, j) => j !== i && (identity(c.sodon) && identity(c.sodon) === identity(other.sodon) || identity(c.ma) && identity(c.ma) === identity(other.ma)))) {
      omit('', 'Nhận dạng trùng với hồ sơ khác trong app.');
      continue;
    }
    const r = row ? row.r : ++lastRow;
    for (const [key, col] of Object.entries(COLUMNS)) {
      const value = text(c[key]);
      if (!value || (previous && value === text(previous[key]))) continue;
      const current = excelValue(row?.[key], key, dump.date1904);
      if (row && current !== value) {
        if (row.formulas?.includes(col)) { omit(key, 'Ô Excel có công thức.'); continue; }
        const raw = rawDates.get(c.id)?.[key];
        const unchangedSourceDate = !previous?.[key] && raw !== undefined && current === raw;
        if (!unchangedSourceDate && current !== text(previous?.[key])) { omit(key, 'Giá trị Excel đã thay đổi hoặc đã có dữ liệu khác.'); continue; }
      }
      if (current !== value) cells.push({ r, c: col, t: DATE_FIELDS.has(key) ? 'd' : 's', v: value });
      values[key] = value;
    }
    if (row) writes.push(...cells);
    else {
      cells.unshift({ r, c: 1, t: 'n', v: ++stt });
      appends.push({ r, cells, paint: { c: 2, yellow: c.mau_nen === 'vang', red: c.chu_do === '1' } });
    }
    if (Object.keys(values).length) receipts.push({ id: c.id, r, values });
  }
  return { writes, appends, skipped, receipts };
}

function createExcelExport(config, { dataDir, seedDir, load }) {
  const file = config?.path || '';
  if (file && (typeof file !== 'string' || !/^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+\\)/i.test(file) ||
      /[\x00-\x1f*?"<>|:]/.test(file.slice(2)) || path.win32.normalize(file) !== file || path.win32.basename(file).toLowerCase() !== FILE_NAME.toLowerCase())) {
    throw Error('Đường dẫn xuất Excel KDCN trên máy chủ không hợp lệ.');
  }
  const folder = file ? path.win32.dirname(file) : '';
  const lastFile = path.join(dataDir, 'excel-export-receipts.json');
  let busy = false;

  async function configView() {
    const exists = !!file && await fs.promises.stat(file).then(stat => stat.isFile(), () => false);
    return { path: file, folder, name: FILE_NAME, exists, setup: folder.toLowerCase() === '\\\\192.168.1.190\\sangche\\data' };
  }

  async function exportWorkbook(input) {
    if (!file || input.path !== file) throw fault(400, 'Đường dẫn xuất Excel đã thay đổi. Mở lại cửa sổ để thử lại.');
    if (busy) throw fault(409, 'Đang có lượt cập nhật Excel. Vui lòng đợi kết quả.');
    if (process.platform !== 'win32') throw fault(501, 'Xuất Excel cần Microsoft Excel trên máy chủ Windows.');
    busy = true;
    let work;
    try {
      const cases = load().cases;
      const seed = read(path.join(seedDir, 'state.json'));
      const source = read(path.join(seedDir, 'source.json'));
      const last = fs.existsSync(lastFile) ? read(lastFile) : {};
      const saved = last.file === file && last.sourceHash === seed.source_hash ? last.cases : {};
      work = fs.mkdtempSync(path.join(dataDir, 'export-'));
      const inputFile = path.join(work, 'input.json'), output = path.join(work, 'output.json');
      const program = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
      async function excel(mode, data) {
        atomic(inputFile, data);
        await run(program, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'apply_excel_export.ps1'), '-Mode', mode, '-InputFile', inputFile, '-OutputFile', output], {
          windowsHide: true, timeout: 15 * 60 * 1000, env: { ...process.env, PSModulePath: path.join(path.dirname(program), 'Modules') }
        });
        return read(output);
      }
      const dump = await excel('dump', { path: file, columns: COLUMNS });
      const empty = { updated: 0, added: 0, skipped: 0, details: [], backup: '' };
      if (dump.error) return { ...empty, error: dump.error };
      const { writes, appends, skipped, receipts } = planFromSource(cases, seed, source, saved, dump);
      const result = writes.length || appends.length
        ? await excel('apply', { path: file, sha256: dump.sha256, writes, appends }) : empty;
      if (!result.error && receipts.length) {
        const omitted = new Set((result.omitted || []).map(cell => `${cell.r}:${cell.c}`));
        for (const { id, r, values } of receipts) {
          const fields = Object.entries(values).filter(([key]) => !omitted.has(`${r}:${COLUMNS[key]}`));
          saved[id] = { ...saved[id], ...Object.fromEntries(fields) };
        }
        try { atomic(lastFile, { file, sourceHash: seed.source_hash, cases: saved }); }
        catch { result.warning = 'Đã xử lý Excel nhưng app chưa lưu được mốc đối chiếu cho lần xuất sau.'; }
      }
      const details = skipped.concat((result.omitted || []).map(cell => ({ label: `Dòng Excel ${cell.r}`, field: `Cột ${cell.c}`, reason: cell.reason })));
      return { ...result, skipped: result.skipped + details.length, details };
    } catch (error) {
      console.error('Excel export:', error.code || error.message);
      throw fault(500, 'Chưa nhận được kết quả xuất Excel. Kiểm tra file gốc và thư mục sao lưu trước khi thử lại.');
    } finally {
      if (work) {
        try { fs.rmSync(work, { recursive: true, force: true }); }
        catch (error) { console.error('Excel export cleanup:', error.code); }
      }
      busy = false;
    }
  }
  return { configView, exportWorkbook, isBusy: () => busy };
}

module.exports = { createExcelExport, buildPlan, planFromSource, FILE_NAME };
