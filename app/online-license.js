'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ENDPOINT = 'https://havip-publication-license.thod-ngoip.workers.dev/v1/validate';
const APP_VERSION = 'docket-1.0';
const INTERVAL = 30 * 60;
const GRACE = 7 * 86400;
const LOCKED = 'Giấy phép sử dụng đã hết hiệu lực, vui lòng liên hệ người cấp phép.';
const NETWORK_CODES = new Set([ 'EAI_AGAIN', 'ENOTFOUND', 'ENETDOWN', 'ENETUNREACH', 'EHOSTUNREACH',
  'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET' ]);

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha256 = value => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const normalized = key => key.toUpperCase().replaceAll('-', '');
const keyFormat = /^[A-Z0-9][A-Z0-9-]{3,127}$/;
const codeFormat = /^[a-z][a-z0-9_]{0,63}$/;

function storeJson(file, value, create = false) {
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try {
      // A Synology bind mount can inherit SMB ACLs even when open() requests 0600.
      if (process.platform !== 'win32') {
        fs.fchmodSync(fd, 0o600);
        if ((fs.fstatSync(fd).mode & 0o777) !== 0o600) throw Error('License file is not private');
      }
      fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n');
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (create) fs.linkSync(temporary, file);
    else fs.renameSync(temporary, file);
  } finally {
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

function loadDevice(file) {
  if (!fs.existsSync(file)) {
    try { storeJson(file, { uuid: crypto.randomUUID() }, true); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const { uuid } = readJson(file);
  if (typeof uuid !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(uuid)) {
    throw Error('Invalid persistent NAS license device');
  }
  return sha256(uuid);
}

async function validateWorker(body) {
  const response = await fetch(ENDPOINT, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10_000)
  });
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > 32_768) throw Error('Oversize Worker response');
    parts.push(part);
  }
  return { status: response.status, body: JSON.parse(Buffer.concat(parts).toString('utf8')) };
}

function isNetworkError(error) {
  return error.name === 'TimeoutError' || NETWORK_CODES.has(error.code) || NETWORK_CODES.has(error.cause?.code) ||
    Boolean(error.cause?.errors?.length && error.cause.errors.every(item => NETWORK_CODES.has(item.code)));
}

function createLicense({ runtime, transport = validateWorker, now = () => Math.floor(Date.now() / 1000),
  publicKey = fs.readFileSync(path.join(__dirname, 'license-public.pem'), 'utf8') }) {
  const deviceId = loadDevice(path.join(runtime, 'license-device.json'));
  const file = path.join(runtime, 'license.json');
  let state = {};
  let storageError = false;
  try {
    const saved = readJson(file);
    if (typeof saved?.key !== 'string' || !keyFormat.test(saved.key) ||
        (saved.denial && (typeof saved.denial !== 'string' || !codeFormat.test(saved.denial)))) throw Error('Malformed license state');
    state = saved;
  }
  catch (error) { if (error.code !== 'ENOENT') storageError = true; }
  let pending;
  let timer;

  function verify(key, lease) {
    if (typeof lease?.payload !== 'string' || typeof lease.signature !== 'string') throw Error('Missing Worker lease');
    const bytes = Buffer.from(lease.payload, 'base64url');
    if (!crypto.verify('RSA-SHA256', bytes, publicKey, Buffer.from(lease.signature, 'base64url'))) throw Error('Invalid Worker signature');
    const p = JSON.parse(bytes.toString('utf8'));
    if (p.v !== 1 || p.device_id !== deviceId || p.app_version !== APP_VERSION ||
        p.license_key_last4 !== normalized(key).slice(-4) || !Number.isSafeInteger(p.issued_at) ||
        !Number.isSafeInteger(p.expires_at) || p.expires_at <= p.issued_at ||
        p.expires_at - p.issued_at > 86400 || p.issued_at > now() + 300) throw Error('Invalid Worker lease claims');
    return p;
  }

  function status() {
    const blocked = code => ({ allowed: false, grace: false, code });
    if (storageError) return blocked('LICENSE_STORAGE_ERROR');
    if (!state?.key) return blocked('LICENSE_REQUIRED');
    if (state.denial) return blocked('LICENSE_' + state.denial.toUpperCase());
    let lease;
    try { lease = verify(state.key, state.lease); }
    catch { return blocked('LICENSE_INVALID_LEASE'); }
    if (state.lastSuccessfulAt !== lease.issued_at) return blocked('LICENSE_INVALID_LEASE');
    if (state.outcome === 'network') {
      const graceUntil = state.lastSuccessfulAt + GRACE;
      if (now() >= graceUntil) return blocked('LICENSE_OFFLINE_LIMIT');
      return { allowed: true, grace: true, code: 'LICENSE_NETWORK_GRACE', graceUntil };
    }
    if (now() >= lease.expires_at) return blocked('LICENSE_LEASE_EXPIRED');
    return { allowed: true, grace: false, code: 'LICENSE_VALID' };
  }

  function save(next) {
    try {
      storeJson(file, next);
      state = next;
      storageError = false;
    } catch {
      storageError = true;
      console.error('Không lưu được trạng thái giấy phép NAS.');
    }
    return status();
  }

  async function perform(key, manual) {
    const current = state?.key;
    const same = typeof current === 'string' && normalized(current) === normalized(key);
    const checkedAt = now();
    const previous = same ? state : { key };
    let response;
    try {
      response = await transport({ license_key: key, device_id: deviceId, device_name: 'HAVIP-NAS', app_version: APP_VERSION });
    } catch (error) {
      const outcome = isNetworkError(error) ? 'network' : 'service_error';
      if (manual && !same) return { allowed: false, code: outcome === 'network' ? 'LICENSE_WORKER_UNREACHABLE' : 'LICENSE_WORKER_ERROR' };
      return save({ ...previous, checkedAt, outcome });
    }
    if (response.status === 200 && response.body?.ok === true) {
      try {
        const p = verify(key, response.body.lease);
        if (p.expires_at <= now()) throw Error('Expired Worker lease');
        if (same && previous.lastSuccessfulAt > p.issued_at) throw Error('Old Worker lease');
        return save({ key, checkedAt, outcome: 'success', lastSuccessfulAt: p.issued_at, lease: response.body.lease });
      } catch {
        if (manual && !same) return { allowed: false, code: 'LICENSE_INVALID_LEASE' };
        return save({ ...previous, checkedAt, outcome: 'service_error' });
      }
    }
    const code = response.body?.code;
    const denial = response.status >= 400 && response.status < 500 && response.status !== 429 &&
      response.body?.ok === false && typeof code === 'string' && codeFormat.test(code) && code !== 'invalid_request';
    if (denial) {
      if (manual && !same) return { allowed: false, code: 'LICENSE_' + code.toUpperCase() };
      return save({ ...previous, checkedAt, outcome: 'denied', denial: code });
    }
    if (manual && !same) return { allowed: false, code: 'LICENSE_WORKER_ERROR' };
    return save({ ...previous, checkedAt, outcome: 'service_error' });
  }

  function refresh() {
    if (pending) return pending;
    if (typeof state?.key !== 'string' || !state.key) return Promise.resolve(status());
    pending = perform(state.key, false).finally(() => { pending = null; });
    return pending;
  }

  async function activate(value) {
    const key = typeof value === 'string' ? value.trim().toUpperCase() : '';
    if (!keyFormat.test(key)) return { allowed: false, code: 'LICENSE_INVALID_REQUEST' };
    if (pending) return { allowed: false, code: 'LICENSE_VALIDATING' };
    pending = perform(key, true).finally(() => { pending = null; });
    return pending;
  }

  async function start() {
    await refresh();
    timer = setInterval(() => refresh().catch(() => { storageError = true; }), INTERVAL * 1000);
    timer.unref();
  }

  return {
    status, activate, start, refresh,
    close: () => clearInterval(timer),
    sessionKey: () => state?.key ? 'docket-online:' + sha256(normalized(state.key) + ':' + deviceId) : ''
  };
}

module.exports = { createLicense, LOCKED, INTERVAL, GRACE };
