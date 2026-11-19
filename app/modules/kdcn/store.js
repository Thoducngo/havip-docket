'use strict';
const fs = require('node:fs');
const { archiveOldSnapshots } = require('../../backup-retention');
const path = require('node:path');
const crypto = require('node:crypto');
const CountryRules = require('./public/ui/countries');
const {
  APP_ID,
  validateState,
  fault
} = require('./core');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

function atomic(file, value) {
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  let fd;
  try {
    fd = fs.openSync(temp, 'wx');
    fs.writeFileSync(fd, typeof value === 'string' ? value : JSON.stringify(value));
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function createStore(dataDir, seedDir = path.join(__dirname, 'seed'), options = {}) {
  fs.mkdirSync(dataDir, {
    recursive: true
  });
  const lock = path.join(dataDir, 'server.lock');
  const ownership = crypto.randomUUID();
  if (fs.existsSync(lock)) {
    const old = read(lock);
    if (old.appId !== APP_ID || !Number.isSafeInteger(old.pid) || old.pid < 1) throw new Error('Khóa dữ liệu không hợp lệ; kiểm tra server.lock.');
    let alive = true;
    try {
      process.kill(old.pid, 0);
    } catch (e) {
      if (e.code === 'ESRCH') alive = false;
    }
    if (alive) throw new Error('Thư mục dữ liệu đang được một máy chủ sử dụng.');
    fs.unlinkSync(lock);
  }
  fs.writeFileSync(lock, JSON.stringify({
    appId: APP_ID,
    pid: process.pid,
    ownership
  }), {
    flag: 'wx'
  });
  const release = () => {
    if (fs.existsSync(lock) && read(lock).ownership === ownership) fs.unlinkSync(lock);
  };
  try {
    const file = path.join(dataDir, 'state.json');
    const seed = read(path.join(seedDir, 'state.json'));
    if (!fs.existsSync(file)) atomic(file, validateState(seed, seed.source_hash));
    const load = () => validateState(read(file), seed.source_hash);
    load();
    let snapshotText, snapshot;
    // Readers share a validated snapshot only while the exact bytes on disk match.
    function readSnapshot() {
      const bytes = fs.readFileSync(file, 'utf8');
      if (bytes !== snapshotText) {
        snapshot = validateState(JSON.parse(bytes.replace(/^\uFEFF/, '')), seed.source_hash);
        snapshotText = bytes;
      }
      return snapshot;
    }

    function save(next, current, action, caseId = '') {
      const dir = path.join(dataDir, 'backups');
      fs.mkdirSync(dir, {
        recursive: true
      });
      const at = new Date().toISOString();
      next.revision = current.revision + 1;
      next.audit = [...current.audit.slice(-9998), {
        at,
        action,
        caseId,
        revision: next.revision
      }];
      const validatedCases = action === 'update' && current === snapshot ? current.cases : undefined;
      const checked = validateState(next, seed.source_hash, validatedCases);
      const backup = path.join(dir, 'state-' + at.replace(/[:.]/g, '-') + '-' + crypto.randomBytes(4).toString('hex') + '.json');
      atomic(backup, current);
      const serialized = JSON.stringify(checked);
      atomic(file, serialized);
      snapshot = checked;
      snapshotText = serialized;
      archiveOldSnapshots(dir, 'kdcn', options.backupArchive);
      return checked;
    }

    function checkRevision(input, state) {
      if (input.revision !== state.revision) throw fault(409, 'Dữ liệu đã thay đổi ở tab khác. Giữ lại nội dung đang sửa, đóng biểu mẫu và bấm Làm mới trước khi sửa tiếp.');
    }
    // Apply the approved country default once, under the owned data lock.
    // save() retains the original snapshot before this single transaction.
    const current = load();
    const at = new Date().toISOString();
    const cases = current.cases.map(record => {
      const updated = CountryRules.withDefault(record);
      return updated === record ? record : {
        ...updated,
        rev: record.rev + 1,
        history: [...record.history.slice(-498), {
          at,
          action: 'Điền quốc gia Việt Nam theo số đơn 3-20xx-…',
          fields: ['nuoc']
        }]
      };
    });
    if (options.migrateCountries !== false && cases.some((record, i) => record !== current.cases[i])) {
      save({ ...current, cases }, current, 'country-defaults-v1');
    }
    return {
      load,
      readSnapshot,
      save,
      release,
      checkRevision,
      sourceHash: seed.source_hash
    };
  } catch (e) {
    release();
    throw e;
  }
}
module.exports = {
  createStore,
  atomic
};
