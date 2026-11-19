'use strict';
/* Lập kế hoạch ghi (write-plan) để xuất dữ liệu app về 3 file Excel gốc.
   Logic đối chiếu bám theo bản xuất một lần đã được duyệt 06/11/2026
   (export/export_to_excel.py): cập nhật dòng khớp, thêm dòng cho hồ sơ
   thuộc sheet mà chưa có dòng; file TĐND chỉ cập nhật, không thêm dòng.
   Việc đọc/ghi file thật do apply_excel_export.ps1 (Excel COM) thực hiện. */

const norm = x => String(x == null ? '' : x).normalize('NFC').replace(/\s+/g, '').toUpperCase();
const sv = v => (v == null ? '' : String(v).trim());
const meaningful = t => !!sv(t) && !/^[-–—]$/.test(sv(t));
const identity = t => meaningful(t) ? norm(t) : '';
function isISO(s) {
  if (typeof s !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(s)) return false;
  const date = new Date(s + 'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === s;
}
function isoFromCell(v, date1904 = false) {
  if (v == null || v === '') return '';
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const d = new Date((date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)) + Math.floor(v) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const t = sv(v);
  const parts = (y, m, d) => [y, String(m).padStart(2, '0'), String(d).padStart(2, '0')].join('-');
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    const value = parts(m[1], m[2], m[3]);
    return isISO(value) ? value : '';
  }
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) {
    const a = +m[1], b = +m[2];
    const value = b > 12 && a <= 12 ? parts(m[3], a, b) : parts(m[3], b, a);
    return isISO(value) ? value : '';
  }
  return '';
}
const dmy = iso => { if (!iso) return ''; const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };
function noteSegment(ghichu, prefix, row) {
  const notes = [];
  for (const part of String(ghichu || '').split(' · ')) {
    if (!part.startsWith(prefix + ' ')) continue;
    const match = part.slice(prefix.length).match(/^\s+(\d+):\s(.*)$/s);
    if (match) notes.push({ row: Number(match[1]), value: match[2] });
  }
  const exact = notes.find(note => note.row === row);
  return exact ? exact.value : notes.length === 1 ? notes[0].value : '';
}
function classify(txt) {
  const t = sv(txt).normalize('NFC').toLowerCase();
  if (t.includes('không áp dụng')) return 'Không áp dụng';
  if (t.includes('lúc nộp đơn') || t.includes('khi nộp đơn') || t.includes('cùng lúc')) return 'Đã nộp lúc nộp đơn';
  if (t.includes('chưa nộp')) return 'Chưa nộp';
  if (t.includes('không nộp') || t.includes('k nộp')) return 'Không nộp';
  if (t.includes('chưa rõ')) return 'Chưa rõ';
  if (/^(?:đã (?:nộp|yc|yêu cầu)(?:$| .*t[đd]nd)|nộp(?:\s*yc)?\s*t[đd]nd)/.test(t)) return 'Đã nộp';
  return '';
}
const CCODE = { 'Việt Nam': 'VN', 'Campuchia': 'KH', 'Lào': 'LA', 'Myanmar': 'MM' };

function applicationKeys(value) {
  const raw = sv(value).replace(/\s*\(nộp \d{1,2}\/\d{1,2}\/\d{4}\)\s*$/iu, '');
  const parts = raw.split(/[;,]/).map(sv).filter(meaningful);
  const prefix = parts[0]?.match(/^(\d-\d{4}-)/)?.[1];
  return [...new Set(parts.flatMap((part, i) => i && prefix && /^\d+$/.test(part)
    ? [identity(part), identity(prefix + part)] : [identity(part)]))];
}

function patentKeys(value) {
  return sv(value).split(/[;,]|->|→/).map(identity).filter(Boolean);
}

function codeNumber(value) {
  return sv(value).match(/^(\d{3,})(?:\/|$)/)?.[1] || '';
}

function makeIndex(cases) {
  const bySodon = new Map(), byMa = new Map(), byShortCode = new Map(), byPart = new Map(), byPatent = new Map();
  function add(map, key, value) {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  }
  for (const c of cases) {
    add(bySodon, identity(c.sodon), c);
    for (const p of applicationKeys(c.sodon)) add(byPart, p, c);
    for (const p of new Set(patentKeys(c.sobang))) add(byPatent, p, c);
    add(byMa, identity(c.ma), c);
    add(byShortCode, codeNumber(c.ma), c);
  }
  const unique = arr => [...new Set(arr)];
  function byCode(ma, allowShort = true) {
    return byMa.get(identity(ma)) || (allowShort ? byShortCode.get(codeNumber(ma)) : []) || [];
  }
  function byApplication(sodon) {
    return unique([...(bySodon.get(identity(sodon)) || []), ...applicationKeys(sodon).flatMap(p => byPart.get(p) || [])]);
  }
  function byGrant(sobang) {
    return unique(patentKeys(sobang).flatMap(p => byPatent.get(p) || []));
  }
  return { byCode, byApplication, byGrant };
}

function choose(owners, code) {
  if (owners.length === 1) return owners[0];
  if (owners.length === 0 || !meaningful(code)) return null;
  const exact = owners.filter(c => identity(c.ma) === identity(code));
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const short = codeNumber(code);
  const matches = short ? owners.filter(c => codeNumber(c.ma) === short) : [];
  return matches.length === 1 ? matches[0] : null;
}

function fromSheet(c, name) {
  const sources = {
    Vietnam: /Sheet duy trì VN\b/,
    Cambodia: /Sheet duy trì (?:Campuchia|KH)\b/,
    Laos: /Sheet duy trì Lào\b/,
  };
  return sources[name].test(String(c.nguon || '').normalize('NFC'));
}

function notesForSheet(c, name) {
  return meaningful(c.danopden) || fromSheet(c, name) || !!effHanDuyTri(c)
    || (c.deadlines || []).some(d => ['duytri', 'duy_tri'].includes(d.loai) && !['Đã xử lý', 'Đã kết thúc'].includes(d.trang_thai) && /^(?:[1-9]|1\d|20)$/.test(sv(d.nam_duy_tri)));
}

function existingIdentifiers(rows, firstToken = false) {
  const applications = new Set(), grants = new Set();
  for (const row of rows) {
    for (const k of applicationKeys(row.sodon)) applications.add(k);
    if (firstToken) for (const k of applicationKeys(sv(row.sodon).split(/\s+/)[0])) applications.add(k);
    for (const k of patentKeys(row.sobang)) grants.add(k);
    const embeddedGrant = sv(row.ten).match(/^Duy trì sáng chế\s+(\d+)\b/i);
    if (embeddedGrant) grants.add(embeddedGrant[1]);
  }
  return function alreadyPresent(c) {
    const app = applicationKeys(c.sodon), pat = patentKeys(c.sobang);
    if ((!app.length && !pat.length) || app.some(k => applications.has(k)) || pat.some(k => grants.has(k))) return true;
    for (const k of app) applications.add(k);
    for (const k of pat) grants.add(k);
    return false;
  };
}

const W = (r, c, v, t) => ({ r, c, v, t: t || 's' });
const WD = (r, c, iso) => ({ r, c, v: iso, t: 'd' });
// Hạn duy trì hiệu lực như app hiển thị (compute() ở server): trường lưu trực tiếp,
// nếu trống thì hạn duy trì mở gần nhất trong deadlines[].
function effHanDuyTri(c) {
  if (isISO(c.han_duytri_iso)) return c.han_duytri_iso;
  const dts = (c.deadlines || []).filter(d => d.loai === 'duytri' && !['Đã xử lý', 'Đã kết thúc'].includes(d.trang_thai))
    .map(d => isoFromCell(d.ngay_iso) || isoFromCell(d.ngay)).filter(Boolean).sort();
  return dts.length ? dts[0] : '';
}

// Export the visible maintenance column, rather than its legacy free-text note.
// Keep the period/year association and status bands aligned with the table UI.
function maintenanceExport(c, today) {
  const state = sv(c.trangthai).normalize('NFC');
  if (state === 'Đã kết thúc') return { text: 'Đã kết thúc', periodText: 'Đã kết thúc', year: null };
  const date = effHanDuyTri(c);
  const periods = (c.deadlines || []).filter(d => d.loai === 'duytri');
  if (!date && periods.length && periods.every(d => ['Đã xử lý', 'Đã kết thúc'].includes(d.trang_thai)) && periods.some(d => d.trang_thai === 'Đã kết thúc')) return { text: 'Đã kết thúc', periodText: 'Đã kết thúc', year: null };
  const open = (c.deadlines || []).filter(d => ['duytri', 'duy_tri'].includes(d.loai) && !['Đã xử lý', 'Đã kết thúc'].includes(d.trang_thai));
  const matching = date ? open.filter(d => (isoFromCell(d.ngay_iso) || isoFromCell(d.ngay)) === date) : open.length === 1 ? open : [];
  const years = [...new Set(matching.map(d => sv(d.nam_duy_tri)).filter(n => /^(?:[1-9]|1\d|20)$/.test(n)))];
  const year = years.length === 1 ? Number(years[0]) : null;
  const yearLabel = year ? year + (year === 1 ? 'st' : year === 2 ? 'nd' : year === 3 ? 'rd' : 'th') : '—';
  const payment = typeof c.payment === 'string' ? sv(c.payment).normalize('NFC') : '';
  const maintenancePayment = /annuity|maintenance|duy trì|gia hạn/iu.test(payment);
  let status = 'Chưa cập nhật';
  if (maintenancePayment && /\bunpaid\b|chưa thanh toán|chờ thanh toán/iu.test(payment)) status = 'Chờ thanh toán';
  else if (state === 'Bị từ chối') status = 'Ngừng theo dõi';
  else if (date) {
    const days = Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
    status = days < 0 ? 'Quá hạn' : days <= 7 ? 'Trong 7 ngày' : days <= 30 ? 'Trong 30 ngày' : days <= 60 ? 'Trong 60 ngày' : 'Chưa đến hạn';
  } else {
    const deadlines = (c.deadlines || []).filter(d => d.loai === 'duytri');
    if (deadlines.length && deadlines.every(d => d.trang_thai === 'Đã xử lý')) status = 'Đã xử lý';
    else if (maintenancePayment && /\bpaid\b|đã thanh toán/iu.test(payment)) status = 'Đã thanh toán';
  }
  const periodText = (date ? dmy(date) : '—') + ' · ' + status;
  return { text: yearLabel + ' · ' + periodText, periodText, year };
}

function masterCells(c, r) {
  const writes = [];
  for (const [col, value] of [[2, c.ten], [3, c.ma], [5, c.daidien], [8, c.sodon],
    [18, c.sobang], [21, c.trangthai], [22, c.chudon], [23, c.diachi], [29, c.payment]]) {
    if (value) writes.push(W(r, col, value));
  }
  const events = c.events || [];
  const acceptance = events.find(ev => sv(ev.su_kien).startsWith('Chấp nhận') && isoFromCell(ev.ngay_iso || ev.ngay));
  const publication = events.find(ev => ev.su_kien === 'XNND' && isoFromCell(ev.ngay_iso || ev.ngay));
  for (const [col, date] of [[7, c.ngaynop_iso], [11, isoFromCell(acceptance?.ngay_iso || acceptance?.ngay)],
    [15, isoFromCell(publication?.ngay_iso || publication?.ngay)], [17, c.ngaycap_iso],
    [20, effHanDuyTri(c)], [24, c.han_tdnd_iso]]) {
    if (isISO(date)) writes.push(WD(r, col, date));
  }
  const fg = (c.annuity || []).find(a => a.nguon === 'File gốc' && a.nam_thu);
  if (fg) writes.push(W(r, 19, fg.nam_thu));
  return writes;
}

function planMaster(cases, idx, dump) {
  const writes = [], appends = [];
  const matched = new Set(), unresolved = new Set(), unmatchedRows = [];
  let matchedRows = 0;
  let maxStt = dump.maxStt || 0;
  for (const row of dump.rows) {
    if (row.r === 1) continue;
    const application = idx.byApplication(row.sodon);
    const byCode = idx.byCode(row.ma);
    const owners = application.length ? application
      : !meaningful(row.sodon) ? byCode : byCode.filter(c => !meaningful(c.sodon));
    const c = choose(owners, row.ma);
    if (!c) {
      for (const candidate of owners) unresolved.add(candidate.id);
      unmatchedRows.push(row.r);
      continue;
    }
    matchedRows++;
    matched.add(c.id);
    writes.push(...masterCells(c, row.r));
  }
  let r = (dump.maxRow || 1) + 1;
  const sorted = [...cases].sort((a, b) => (a.stt_goc || 0) - (b.stt_goc || 0));
  for (const c of sorted) {
    if (matched.has(c.id) || unresolved.has(c.id)) continue;
    maxStt += 1;
    const cells = [W(r, 1, maxStt, 'n'), ...masterCells(c, r)];
    if (CCODE[c.nuoc]) cells.push(W(r, 4, CCODE[c.nuoc]));
    appends.push({ r, cells, paint: { c: 2, yellow: c.mau_nen === 'vang', red: c.chu_do === '1' } });
    r += 1;
  }
  return { sheet: 'HỒ SƠ', writes, appends, rowsTouched: matched.size, matchedRows, unmatchedRows };
}

function isRegistry(row) {
  const status = sv(row.c8).normalize('NFC');
  const countryMarker = /^(?:(?:SC|GPHI|GH|PCT)\s*)?(?:KH|LA|CAM|CAMBODIA|CAMPUCHIA|LÀO|LAOS)$/iu;
  const foreignRegisterNumber = /^(?:KH\/|LA\/|PT\s*\d+\b)/iu.test(sv(row.sodon));
  return foreignRegisterNumber || [row.c4, row.c7, status].some(value => countryMarker.test(sv(value).normalize('NFC')))
    || /^(?:(?:ĐƠN\s+)?(?:SC|SÁNG CHẾ|GPHI|GH|PCT)|ĐƠN)\s+(?:KH|LA|LÀO|LAOS|CAM|CAMBODIA|CAMPUCHIA)(?=[\s,./-]|$)/iu.test(status)
    || /(?:^|\s)duy trì(?:\s|$)/iu.test(status);
}

function planTDND(idx, dump) {
  const writes = [];
  const matched = new Set(), unmatchedRows = [], registryRows = [];
  let matchedRows = 0;
  for (const row of dump.rows) {
    if (row.r <= 2) continue;
    const registry = isRegistry(row);
    if (registry) registryRows.push(row.r);
    const application = idx.byApplication(row.sodon);
    const c = choose(application.length ? application : idx.byCode(row.ma, false), row.ma);
    if (!c) { unmatchedRows.push(row.r); continue; }
    matchedRows++;
    matched.add(c.id);
    const r = row.r;
    if (registry) continue;
    if (isISO(c.han_tdnd_iso) && isoFromCell(row.c7, dump.date1904) !== c.han_tdnd_iso) writes.push(W(r, 7, dmy(c.han_tdnd_iso)));
    const st = c.yctdnd || '';
    const cur = sv(row.c8);
    const category = classify(cur);
    if (st && ((category && category !== st) || (!cur && c.nuoc === 'Việt Nam'))) writes.push(W(r, 8, st));
    if (!sv(row.c10) && c.chudon) writes.push(W(r, 10, c.chudon));
    if (!sv(row.c11) && c.diachi) writes.push(W(r, 11, c.diachi));
  }
  return { sheet: 'Sheet1', writes, appends: [], rowsTouched: matched.size, matchedRows, unmatchedRows, registryRows };
}

function planDuyTri(cases, idx, dump, today) {
  const out = {};
  const sorted = [...cases].sort((a, b) => (a.stt_goc || 0) - (b.stt_goc || 0));
  const inCountry = (found, country) => found.filter(c => c.nuoc === country);
  // ---- Vietnam: 4 số đơn, 5 số bằng, 6 ngày cấp, 8 đã nộp đến, 9 ghi chú
  {
    const d = dump.sheets['Vietnam'];
    const writes = [], appends = [], matched = new Set(), unmatchedRows = [];
    let matchedRows = 0;
    let maxStt = d.maxStt || 0;
    for (const row of d.rows) {
      if (row.r === 1) continue;
      const sobang = meaningful(row.sobang) ? row.sobang : sv(row.ten).match(/^Duy trì sáng chế\s+(\d+)\b/i)?.[1];
      const application = inCountry(idx.byApplication(row.sodon), 'Việt Nam');
      const firstToken = sv(row.sodon).match(/^\d-\d{4}-\d+(?=\s|->|$)/)?.[0];
      const byFirstToken = inCountry(idx.byApplication(firstToken), 'Việt Nam');
      const grant = inCountry(idx.byGrant(sobang), 'Việt Nam');
      let owners = application.length ? application : byFirstToken;
      if (grant.length) {
        const confirmed = owners.filter(c => grant.includes(c));
        const previousApplications = /\bchuyển\b/iu.test(sv(row.sodon))
          ? (sv(row.sodon).match(/\d-\d{4}-\d+/g) || []).slice(1) : [];
        const previousOwners = grant.filter(c => previousApplications.some(s => idx.byApplication(s).includes(c)));
        owners = confirmed.length ? confirmed : previousOwners.length ? previousOwners : owners.length ? [] : grant;
      }
      const c = choose(owners, row.ma);
      if (!c) { unmatchedRows.push(row.r); continue; }
      matchedRows++;
      matched.add(c.id);
      const r = row.r;
      if (c.sobang) writes.push(W(r, 5, c.sobang));
      if (isISO(c.ngaycap_iso)) writes.push(WD(r, 6, c.ngaycap_iso));
      writes.push(W(r, 8, maintenanceExport(c, today).text));
      const seg = noteSegment(c.ghichu, 'Sheet duy trì VN dòng', r);
      if (seg) writes.push(W(r, 9, seg));
    }
    const alreadyPresent = existingIdentifiers(d.rows, true);
    let r = (d.maxRow || 1) + 1;
    for (const c of sorted) {
      if (matched.has(c.id) || c.nuoc !== 'Việt Nam') continue;
      if (identity(c.sodon).startsWith('KH')) continue;
      if (!notesForSheet(c, 'Vietnam') || alreadyPresent(c)) continue;
      maxStt += 1;
      const cells = [W(r, 1, maxStt, 'n'), W(r, 2, c.ten || ''), W(r, 3, c.ma || ''), W(r, 4, c.sodon || ''), W(r, 5, c.sobang || '')];
      if (isISO(c.ngaycap_iso)) cells.push(WD(r, 6, c.ngaycap_iso));
      cells.push(W(r, 8, maintenanceExport(c, today).text), W(r, 9, noteSegment(c.ghichu, 'Sheet duy trì VN dòng')));
      appends.push({ r, cells, paint: { c: 2, yellow: c.mau_nen === 'vang', red: c.chu_do === '1' } });
      r += 1;
    }
    out['Vietnam'] = { writes, appends, rowsTouched: matched.size, matchedRows, unmatchedRows };
  }
  // ---- Cambodia: 6 số đơn, 7 Note; ngày nộp giữ nguyên của sheet
  {
    const d = dump.sheets['Cambodia'];
    const writes = [], appends = [], matched = new Set(), unmatchedRows = [];
    let matchedRows = 0;
    let maxStt = d.maxStt || 0;
    for (const row of d.rows) {
      if (row.r === 1) continue;
      const application = idx.byApplication(row.sodon);
      const byCode = idx.byCode(row.ma).filter(c => c.nuoc === 'Campuchia' || fromSheet(c, 'Cambodia'));
      const canonical = identity(row.sodon);
      // A PCT annotation or a legacy missing EP suffix can be reconciled only
      // when the row's Havip code and the rest of the application agree.
      const alias = byCode.filter(c => {
        const key = identity(c.sodon);
        return key && (canonical === key + 'PCT' || canonical + 'EP' === key);
      });
      const owners = application.length ? application : canonical ? alias : byCode;
      const c = choose(owners, row.ma);
      if (!c) { unmatchedRows.push(row.r); continue; }
      matchedRows++;
      matched.add(c.id);
      writes.push(W(row.r, 7, maintenanceExport(c, today).text));
    }
    const alreadyPresent = existingIdentifiers(d.rows);
    let r = (d.maxRow || 1) + 1;
    for (const c of sorted) {
      if (matched.has(c.id) || c.nuoc !== 'Campuchia') continue;
      if (!notesForSheet(c, 'Cambodia') || alreadyPresent(c) || !meaningful(c.sodon)) continue;
      maxStt += 1;
      const parts = (c.ma || '').split('/');
      const cells = [W(r, 1, maxStt, 'n'), W(r, 2, c.ten || ''), W(r, 3, c.ma || ''), W(r, 4, parts[1] || '')];
      if (isISO(c.ngaynop_iso)) cells.push(WD(r, 5, c.ngaynop_iso));
      cells.push(W(r, 6, c.sodon || ''), W(r, 7, maintenanceExport(c, today).text));
      appends.push({ r, cells, paint: { c: 2, yellow: c.mau_nen === 'vang', red: c.chu_do === '1' } });
      r += 1;
    }
    out['Cambodia'] = { writes, appends, rowsTouched: matched.size, matchedRows, unmatchedRows };
  }
  // ---- Laos: 5 số đơn, 6 số bằng, 9 đã nộp đến, 10 ghi chú, 21/22 người nộp đơn/địa chỉ
  {
    const d = dump.sheets['Laos'];
    const writes = [], appends = [], matched = new Set(), unmatchedRows = [];
    let matchedRows = 0;
    let maxStt = d.maxStt || 0;
    for (const row of d.rows) {
      if (row.r === 1) continue;
      const application = inCountry(idx.byApplication(row.sodon), 'Lào');
      const grant = inCountry(idx.byGrant(row.sobang), 'Lào');
      const laoNumber = value => identity(value).match(/^(?:P\/|PT)?(\d+)$/)?.[1];
      const alias = inCountry(idx.byCode(row.ma), 'Lào').filter(c => {
        const number = laoNumber(c.sodon);
        return number && [laoNumber(row.sodon), laoNumber(row.sobang)].includes(number);
      });
      const c = choose(application.length ? application : grant.length ? grant : alias, row.ma);
      if (!c) { unmatchedRows.push(row.r); continue; }
      matchedRows++;
      matched.add(c.id);
      const r = row.r;
      if (c.sobang) writes.push(W(r, 6, c.sobang));
      const maintenance = maintenanceExport(c, today);
      if (maintenance.year !== null) writes.push(W(r, 8, maintenance.year, 'n'));
      writes.push(W(r, 9, maintenance.periodText));
      const seg = noteSegment(c.ghichu, 'Sheet duy trì Lào dòng', r);
      if (seg) writes.push(W(r, 10, seg));
      if (!sv(row.c21) && c.chudon) writes.push(W(r, 21, c.chudon));
      if (!sv(row.c22) && c.diachi) writes.push(W(r, 22, c.diachi));
    }
    const alreadyPresent = existingIdentifiers(d.rows);
    let r = (d.maxRow || 1) + 1;
    for (const c of sorted) {
      if (matched.has(c.id) || c.nuoc !== 'Lào') continue;
      if (!notesForSheet(c, 'Laos') || alreadyPresent(c)) continue;
      maxStt += 1;
      const parts = (c.ma || '').split('/');
      const cells = [W(r, 1, maxStt, 'n'), W(r, 2, c.ten || ''), W(r, 3, c.ma || ''), W(r, 4, parts[1] || ''), W(r, 5, c.sodon || ''), W(r, 6, c.sobang || '')];
      const dv = isISO(c.ngaycap_iso) ? c.ngaycap_iso : (isISO(c.ngaynop_iso) ? c.ngaynop_iso : '');
      if (dv) cells.push(WD(r, 7, dv));
      const maintenance = maintenanceExport(c, today);
      if (maintenance.year !== null) cells.push(W(r, 8, maintenance.year, 'n'));
      cells.push(W(r, 9, maintenance.periodText), W(r, 10, noteSegment(c.ghichu, 'Sheet duy trì Lào dòng')), W(r, 21, c.chudon || ''), W(r, 22, c.diachi || ''));
      appends.push({ r, cells, paint: { c: 2, yellow: c.mau_nen === 'vang', red: c.chu_do === '1' } });
      r += 1;
    }
    out['Laos'] = { writes, appends, rowsTouched: matched.size, matchedRows, unmatchedRows };
  }
  return out;
}

function buildPlan(cases, dump, options = {}) {
  const idx = makeIndex(cases);
  const jobs = [];
  if (dump.master && dump.master.exists) {
    const p = planMaster(cases, idx, dump.master);
    jobs.push({ key: 'master', label: 'File gốc (Theo_doi_ho_so_SC)', path: dump.master.path, sha256: dump.master.sha256, sheets: [p] });
  }
  if (dump.tdnd && dump.tdnd.exists) {
    const p = planTDND(idx, dump.tdnd);
    jobs.push({ key: 'tdnd', label: 'File TĐND (Sang_che_chua_yeu_cau_TDND)', path: dump.tdnd.path, sha256: dump.tdnd.sha256, sheets: [p] });
  }
  if (dump.duytri && dump.duytri.exists) {
    const today = isISO(options.today) ? options.today : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const sheets = planDuyTri(cases, idx, dump.duytri, today);
    jobs.push({ key: 'duytri', label: 'File duy trì (Sang_che_can_nop_duy_tri)', path: dump.duytri.path, sha256: dump.duytri.sha256,
      sheets: Object.entries(sheets).map(([name, p]) => ({ sheet: name, ...p })) });
  }
  return { jobs };
}

module.exports = { buildPlan };

