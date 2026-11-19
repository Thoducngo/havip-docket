'use strict';
// Same reference structure as the patent docket; source fields stay untouched.
const CaseReferences = (() => {
  const countries = {
    'Việt Nam': 'VN',
    'Campuchia': 'KH',
    'Lào': 'LA',
    'Myanmar': 'MM',
    'Trung Quốc': 'CN'
  };
  const names = Object.fromEntries(Object.entries(countries).map(([name, code]) => [code, name]));
  const text = value => String(value ?? '').trim();

  function countryCode(value) {
    const raw = text(value);
    return countries[raw] || (/^[A-Za-z]{2,4}$/.test(raw) ? raw.toUpperCase() : '');
  }

  function normalize(value) {
    return text(value).replace(/\s*\/\s*/g, '/').replace(/\/{2,}/g, '/').replace(/^(\d+)([A-Za-z]{2}\d+)\//, '$1/$2/');
  }

  function parse(value) {
    const normalized = normalize(value);
    const match = /^(.+)\/([A-Za-z]{2}\d+)\/([A-Za-z]{2,4})(\/[^/]+)?$/.exec(normalized);
    if (!match) return null;
    const base = match[1],
      customer = match[2].toUpperCase(),
      country = match[3].toUpperCase(),
      suffix = match[4] || '';
    return {
      code: base + '/' + customer + '/' + country + suffix,
      base,
      customer,
      country,
      countryName: names[country] || country,
      suffix
    };
  }

  function numberCountry(value) {
    const number = text(value);
    // The source workbook's explicit VN codes use this application-number form.
    if (/^3-\d{4}-\d{5}(?=$|[\s,;/])/.test(number)) return 'VN';
    if (/^KH\//i.test(number)) return 'KH';
    if (/^LA\//i.test(number)) return 'LA';
    return '';
  }

  function project(record) {
    const raw = text(record.ma),
      customer = text(record.makh).toUpperCase();
    const explicitCountry = countryCode(record.nuoc);
    if (!raw) return {
      code: '',
      complete: false,
      conflict: false,
      note: 'Chưa có mã HAVIP trong hồ sơ.'
    };
    const formatted = normalize(raw);
    let parsed = parse(formatted),
      trailing = '';
    if (!parsed) {
      const annotated = /^(.+\/[A-Za-z]{2}\d+\/[A-Za-z]{2,4})\s+(.+)$/.exec(formatted);
      if (annotated) {
        parsed = parse(annotated[1]);
        trailing = annotated[2];
      }
    }
    if (parsed) {
      const notes = [];
      if (parsed.code !== raw) notes.push('Mã gốc được giữ nguyên: ' + raw);
      if (trailing) notes.push('Nội dung kèm theo mã nguồn: ' + trailing);
      let conflict = false;
      if (customer && customer !== parsed.customer) {
        conflict = true;
        notes.push('Mã khách hàng trong mã hồ sơ khác trường Mã khách hàng; cần đối chiếu.');
      }
      if (explicitCountry && explicitCountry !== parsed.country) {
        conflict = true;
        notes.push('Mã nước trong mã hồ sơ khác trường Nước; cần đối chiếu.');
      }
      return {
        code: parsed.code,
        complete: true,
        conflict,
        note: notes.join(' ')
      };
    }
    if (!/^\d+(?:[-/]\d+)*\/?$/.test(formatted)) return {
      code: formatted,
      complete: false,
      conflict: false,
      note: 'Mã nguồn chưa theo cấu trúc Mã HAVIP/Mã khách hàng/Mã nước; cần kiểm tra.'
    };
    const inferred = explicitCountry ? '' : numberCountry(record.sodon);
    const country = explicitCountry || inferred;
    const missing = [];
    if (!/^[A-Z]{2}\d+$/.test(customer)) missing.push('mã khách hàng');
    if (!country) missing.push('mã nước');
    if (missing.length) return {
      code: formatted,
      complete: false,
      conflict: false,
      note: 'Thiếu ' + missing.join(', ') + '; mã nguồn được giữ nguyên.'
    };
    return {
      code: formatted.replace(/\/$/, '') + '/' + customer + '/' + country,
      complete: true,
      conflict: false,
      note: inferred ? 'Mã nước ' + inferred + ' theo dạng số đơn trong nguồn; không ghi đè trường Nước hoặc Mã HAVIP gốc.' : ''
    };
  }

  function decorate(record) {
    const result = project(record);
    Object.assign(record, {
      ma_ho_so: result.code,
      ma_ho_so_complete: result.complete,
      ma_ho_so_note: result.note,
      ma_ho_so_conflict: result.conflict
    });
    return record;
  }
  return {
    project,
    parse,
    decorate,
    countryCode
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = CaseReferences;
