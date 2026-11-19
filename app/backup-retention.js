'use strict';
const fs = require('node:fs');
const path = require('node:path');

const keep = 20;
const names = {
  sc: /^cases-\d{19}\.json$/,
  kdcn: /^state-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{8}\.json$/,
};

function moveVerified(source, destination, info) {
  let original;
  if (fs.existsSync(destination)) {
    if (!fs.lstatSync(destination).isFile() ||
        !fs.readFileSync(source).equals(fs.readFileSync(destination))) {
      throw new Error('Đích lưu trữ đã có nội dung khác.');
    }
  } else {
    try {
      fs.renameSync(source, destination);
      return;
    } catch (error) {
      // The separate read/write archive volume is a different mount inside Docker.
      if (error.code !== 'EXDEV') throw error;
    }
    original = fs.readFileSync(source);
    const output = fs.openSync(destination, 'wx');
    try {
      fs.writeFileSync(output, original);
      fs.futimesSync(output, info.atime, info.mtime);
      fs.fsyncSync(output);
    } finally { fs.closeSync(output); }
  }
  const file = fs.openSync(destination, 'r');
  try { fs.fsyncSync(file); }
  finally { fs.closeSync(file); }
  if (!(original || fs.readFileSync(source)).equals(fs.readFileSync(destination))) {
    throw new Error('Bản lưu trữ khác dữ liệu nguồn.');
  }
  const parent = fs.openSync(path.dirname(destination), 'r');
  try { fs.fsyncSync(parent); }
  finally { fs.closeSync(parent); }
  fs.unlinkSync(source);
}

function archiveOldSnapshots(directory, module, archiveRoot) {
  try {
    const snapshots = fs.readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isFile() && names[module].test(entry.name))
      .map(entry => entry.name).sort();
    const surplus = snapshots.slice(0, Math.max(0, snapshots.length - keep));
    if (!surplus.length) return;
    const destination = archiveRoot ? path.join(archiveRoot, module) : path.join(directory, '..', 'backups-archive');
    fs.mkdirSync(destination, { recursive: true });
    for (const name of surplus) {
      const source = path.join(directory, name);
      try {
        const info = fs.lstatSync(source);
        if (info.isFile()) moveVerified(source, path.join(destination, name), info);
      } catch (error) {
        console.error('Chưa chuyển được bản sao lưu', module, name, error.code || error.message, error.syscall || '');
      }
    }
  } catch (error) {
    console.error('Chưa dọn được bản sao lưu', module, error.code || error.message);
  }
}

module.exports = { archiveOldSnapshots };
