'use strict';
const GrantNumbers = (() => {
  function normalize(value) {
    const raw = String(value ?? '');
    const unknown = () => ({ value: raw, recognized: false, serials: [] });
    if (!raw.trim()) return unknown();
    const cleaned = raw.trim().replace(/^[,;]\s*/, '');
    const tokens = cleaned.split(/\s*(?:[,;/]+|\r?\n)\s*/);
    const serials = [];
    for (const token of tokens) {
      const s = token.trim();
      const match = /^3-(\d+)-000$/.exec(s) || /^["']?(\d+)["']?$/.exec(s);
      if (!match) return unknown();
      const serial = match[1].replace(/^0+/, '');
      if (!serial || serial.length > 7) return unknown();
      serials.push(serial);
    }
    return { value: serials.map(n => '3-' + n.padStart(7, '0') + '-000').join('; '), recognized: true, serials };
  }
  function hasGrant(record, asOf) {
    const raw = String(record.sobang ?? '').trim();
    const note = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
    if (record.trangthai === 'Bị từ chối' || /tu[\s_-]*choi|chet|khong[\s_-]*co[\s_-]*hs|ghep[\s_-]*voi|refus|reject/.test(note)) return false;
    const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value+'T00:00:00Z')) && new Date(value+'T00:00:00Z').toISOString().slice(0,10) === value;
    if (['Đã cấp bằng', 'Đang gia hạn'].includes(record.trangthai)) return true;
    if (validDate(asOf) && validDate(record.ngaycap) && record.ngaycap <= asOf && (!validDate(record.ngaynop) || record.ngaycap >= record.ngaynop)) return true;
    if (/^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$|^\d{4}[./-]\d{1,2}[./-]\d{1,2}$/.test(raw)) return false;
    if (normalize(raw).recognized) return true;
    const country = String(record.nuoc ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    if (['vn', 'viet nam'].includes(country) || (!country && /^3-20\d{2}-/.test(String(record.sodon ?? '').trim()))) return false;
    // Foreign identifiers are supplied in the grant field; free-form notes are not identifiers.
    return !!raw && raw.split(/\s*(?:[,;]+|\r?\n)\s*/).every(part => {
      const value = part.trim();
      return value.length <= 100 && /[1-9]/.test(value) && !/^3-20\d{2}-\d+$/.test(value) && /^(?:[A-Za-z]{2,3}\s+(?=\d))?[A-Za-z0-9]+(?:[./-][A-Za-z0-9]+)*$/.test(value);
    });
  }
  return { normalize, hasGrant };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = GrantNumbers;
