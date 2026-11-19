'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fault } = require('./core');
const { atomic } = require('./store');

const MAX_FILE = 25 * 1024 * 1024;
const MAX_TOTAL = 250 * 1024 * 1024;
const MAX_FILES = 50;
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function isDocx(bytes) {
  // Inspect ZIP metadata without expanding untrusted entries.
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) return false;
  const earliestEnd = Math.max(0, bytes.length - 65557);
  for (let end = bytes.length - 22; end >= earliestEnd; end--) {
    if (bytes.readUInt32LE(end) !== 0x06054b50 || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length) continue;
    const count = bytes.readUInt16LE(end + 10);
    const offset = bytes.readUInt32LE(end + 16);
    if (bytes.readUInt32LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== count ||
        !count || count > 3000 || offset + bytes.readUInt32LE(end + 12) !== end) return false;
    let at = offset;
    let total = 0;
    const names = new Set();
    for (let index = 0; index < count; index++) {
      if (at + 46 > end || bytes.readUInt32LE(at) !== 0x02014b50) return false;
      const size = bytes.readUInt32LE(at + 24);
      const length = bytes.readUInt16LE(at + 28);
      const next = at + 46 + length + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
      if (next > end || (bytes.readUInt16LE(at + 8) & 1)) return false;
      const name = bytes.toString('utf8', at + 46, at + 46 + length);
      total += size;
      if (total > 100 * 1024 * 1024 || /vbaProject\.bin$/i.test(name)) return false;
      names.add(name);
      at = next;
    }
    return at === end && names.has('[Content_Types].xml') && names.has('word/document.xml');
  }
  return false;
}

function fileType(name, bytes) {
  const extension = path.extname(name).toLowerCase();
  if (extension === '.pdf' && bytes.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (extension === '.png' && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (['.jpg', '.jpeg'].includes(extension) && bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (extension === '.docx' && isDocx(bytes)) return DOCX_TYPE;
  throw fault(415, 'Chọn tệp PDF, DOCX, JPG hoặc PNG hợp lệ.');
}

function uploadName(header) {
  let name;
  try {
    name = decodeURIComponent(header || '').normalize('NFC');
  } catch {
    throw fault(400, 'Tên tệp không hợp lệ.');
  }
  if (!name || name.length > 180 || /[\u0000-\u001f\u007f\\/:*?"<>|]/.test(name) || /[. ]$/.test(name)) {
    throw fault(400, 'Tên tệp không hợp lệ.');
  }
  return name;
}

function uploadBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_FILE) chunks.length = 0;
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_FILE) reject(fault(413, 'Mỗi tệp tối đa 25 MB.'));
      else resolve(Buffer.concat(chunks));
    });
    req.on('aborted', () => reject(fault(400, 'Tải tệp bị ngắt.')));
    req.on('error', reject);
  });
}

function storageEntry(file, isExpectedType) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (stat.isSymbolicLink() || !isExpectedType(stat))) throw fault(500, 'Kho tài liệu chưa sẵn sàng.');
  return stat;
}

function createAttachments({ dataDir, load, json, token }) {
  const root = path.join(dataDir, 'documents');
  let uploads = 0;
  function folder(caseId) {
    if (!load().cases.some(record => record.id === caseId)) throw fault(404, 'Hồ sơ không tồn tại.');
    const key = crypto.createHash('sha256').update(caseId).digest('hex');
    const dir = path.join(root, key);
    storageEntry(root, stat => stat.isDirectory());
    storageEntry(dir, stat => stat.isDirectory());
    return dir;
  }
  function list(dir) {
    const index = path.join(dir, 'index.json');
    return storageEntry(index, stat => stat.isFile()) ? JSON.parse(fs.readFileSync(index, 'utf8')) : [];
  }
  return async function handleAttachments(req, res, caseId, docId) {
    if (req.headers['x-kdcn-token'] !== token) throw fault(403, 'Phiên làm việc đã hết. Tải lại trang rồi thử lại.');
    const dir = folder(caseId);
    if (!docId && req.method === 'GET') return json(res, list(dir));

    if (!docId && req.method === 'POST') {
      if (!/^application\/octet-stream(?:;|$)/i.test(req.headers['content-type'] || '')) throw fault(415, 'Định dạng tải tệp không hợp lệ.');
      if (Number(req.headers['content-length']) > MAX_FILE) throw fault(413, 'Mỗi tệp tối đa 25 MB.');
      if (uploads >= 4) throw fault(429, 'App đang nhận tài liệu. Anh thử lưu lại sau ít giây.');
      const name = uploadName(req.headers['x-file-name']);
      uploads++;
      try {
        const bytes = await uploadBody(req);
        const type = fileType(name, bytes);
        folder(caseId);
        const docs = list(dir);
        const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
        const duplicate = docs.find(doc => doc.name === name && doc.sha256 === sha256);
        if (duplicate) return json(res, duplicate);
        if (docs.length >= MAX_FILES || docs.reduce((total, doc) => total + doc.size, 0) + bytes.length > MAX_TOTAL) {
          throw fault(413, 'Mỗi hồ sơ tối đa 50 tệp và tổng dung lượng 250 MB.');
        }
        fs.mkdirSync(dir, { recursive: true });
        const doc = { id: crypto.randomBytes(16).toString('hex'), name, type, size: bytes.length, sha256, created_at: new Date().toISOString() };
        const file = path.join(dir, doc.id + '.bin');
        const fd = fs.openSync(file, 'wx');
        try {
          try {
            fs.writeFileSync(fd, bytes);
            fs.fsyncSync(fd);
          } finally {
            fs.closeSync(fd);
          }
          atomic(path.join(dir, 'index.json'), [...docs, doc]);
        } catch (error) {
          fs.unlinkSync(file);
          throw error;
        }
        return json(res, doc, 201);
      } finally {
        uploads--;
      }
    }

    if (!docId || !['GET', 'DELETE'].includes(req.method)) throw fault(405, 'Thao tác với tài liệu không được hỗ trợ.');
    const docs = list(dir);
    const doc = docs.find(item => item.id === docId);
    if (!doc) throw fault(404, 'Tài liệu đã bị gỡ hoặc không tồn tại.');
    const file = path.join(dir, docId + '.bin');
    const stat = storageEntry(file, entry => entry.isFile());
    if (req.method === 'DELETE') {
      atomic(path.join(dir, 'index.json'), docs.filter(item => item.id !== docId));
      if (stat) {
        try { fs.unlinkSync(file); }
        catch (error) { console.error('Chưa dọn được tệp đính kèm:', error.code); }
      }
      return json(res, { ok: true });
    }
    if (!stat) throw fault(404, 'Chưa tìm thấy tệp đã lưu.');
    const filename = encodeURIComponent(doc.name).replace(/['()*!]/g, char => '%' + char.charCodeAt(0).toString(16));
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.writeHead(200, {
      'Content-Type': doc.type,
      'Content-Length': stat.size,
      'Content-Disposition': "attachment; filename*=UTF-8''" + filename
    });
    const stream = fs.createReadStream(file);
    res.once('close', () => stream.destroy());
    stream.on('error', () => res.destroy()).pipe(res);
  };
}

module.exports = { createAttachments };
