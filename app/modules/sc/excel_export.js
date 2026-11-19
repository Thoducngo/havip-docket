'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { buildPlan } = require('./export_plan');

const LABELS = { master: 'HỒ SƠ', tdnd: 'TĐND', duytri: 'Duy trì' };
const NAMES = {
  master: /^Theo_doi_ho_so_SC(?:-2)?\.xls$/i,
  tdnd: /^Sang_che_chua_yeu_cau_TDND(?:-2)?\.xls$/i,
  duytri: /^Sang_che_can_nop_duy_tri(?:-2)?\.xlsx$/i,
};
const KEYS = Object.keys(NAMES);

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

function buildCopyPlan(cases, dump, options) {
  // The SC API exposes both the stored and calculated maintenance deadlines.
  const raw = cases.map(record => Object.hasOwn(record, 'han_duytri_iso_raw')
    ? { ...record, han_duytri_iso: record.han_duytri_iso_raw } : record);
  return buildPlan(raw, dump, options);
}

function createExcelExport({ dataDir, loadCases, readJSON, fault }) {
  return async function exportCopies(copyPaths) {
    if (process.platform !== 'win32') throw fault(501, 'Xuất Excel cần Windows và Microsoft Excel trên máy chủ.');
    const work = fs.mkdtempSync(path.join(dataDir, 'export-'));
    const files = Object.fromEntries(['paths', 'dump', 'plan', 'report'].map(key => [key, path.join(work, key + '.json')]));
    try {
      fs.writeFileSync(files.paths, JSON.stringify(copyPaths), { flag: 'wx' });
      await runPowerShell('dump', ['-PathsFile', files.paths, '-OutFile', files.dump]);
      const dump = readJSON(files.dump);
      const plan = buildCopyPlan(loadCases(), dump);
      let jobs = [];
      if (plan.jobs.length) {
        for (const job of plan.jobs) {
          if (copyPaths[job.key] !== job.path) throw new Error('Kế hoạch chứa đường dẫn khác cấu hình.');
          job.sha256 = dump[job.key].sha256;
        }
        fs.writeFileSync(files.plan, JSON.stringify(plan), { flag: 'wx' });
        await runPowerShell('apply', ['-PlanFile', files.plan, '-ReportFile', files.report]);
        jobs = readJSON(files.report).jobs;
      }
      return { jobs: KEYS.map(key => {
        const job = jobs.find(j => j.key === key);
        if (!job) return { key, label: LABELS[key], updated: 0, added: 0, skipped: 0,
          error: dump[key]?.error || 'Không đọc được sheet cần xuất hoặc chưa tìm thấy file.' };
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
  };
}

module.exports = { createExcelExport, buildCopyPlan, NAMES };
