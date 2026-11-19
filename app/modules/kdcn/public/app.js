'use strict';
// Shared by the browser and server so defaults remain consistent.
const CountryRules = (() => {
  function isVietnamApplication(value) {
    return /^3-20\d{2}-\d+(?=$|[\s,;/])/.test(String(value ?? '').trim());
  }
  function withDefault(record) {
    return !String(record.nuoc ?? '').trim() && isVietnamApplication(record.sodon)
      ? { ...record, nuoc: 'Việt Nam' }
      : record;
  }
  return { isVietnamApplication, withDefault };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = CountryRules;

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

'use strict';
const RenewalRules = (() => {
  const grants = typeof module !== 'undefined' && module.exports ? require('./grants') : GrantNumbers;
  const references = typeof module !== 'undefined' && module.exports ? require('./references') : CaseReferences;
  const STATES = ['Chưa xác nhận', 'Chưa gia hạn', 'Đang xử lý gia hạn', 'Đã gia hạn', 'Không gia hạn'];
  const CLOSED_STATES = ['Hết hiệu lực', 'Đã kết thúc', 'Bị từ chối'];
  const TRACKING_STATES = ['', 'Đang mở', 'Đã xử lý', 'Đã kết thúc', 'Đang theo dõi'];
  const isOpenStatus = status => ['Theo dõi', 'Đang mở', 'Đang theo dõi'].includes(status);
  const needsDeadlineConfirmation = task => task.status === 'Cần xác nhận' || (task.kind === 'renewal' && !task.status);
  const SOURCE = 'https://congbao.chinhphu.vn/van-ban/thong-tu-so-20-2026-tt-bkhcn-469608.htm';
  const LAO_SOURCE = 'https://www.jpo.go.jp/e/system/laws/gaikoku/document/index/lao-e_industrial-design-rules.pdf';
  const normalized = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').toLowerCase().trim();
  const isVietnam = record => ['viet nam', 'vn'].includes(normalized(record.nuoc));
  // This demo covers Lao grants predating the 2024 law, whose terms use filing dates.
  // Later grants need a separate review of the amended law's priority-date basis.
  const isLaoLegacyGrant = record => ['lao', 'la', 'laos', 'lao pdr'].includes(normalized(record.nuoc))
    && validDate(record.ngaynop) && record.ngaynop < '2024-01-24'
    && validDate(record.ngaycap) && record.ngaycap < '2024-01-24';
  // An extension of time to answer an Office Action is a separate procedure.
  function isRenewalTask(task) {
    const label = normalized(task.label);
    if (/tra\s*loi|phan\s*hoi|office\s*action|\boa\b|thoi\s*han\s+(?:nop|bo\s*sung|sua\s*doi|khieu\s*nai)/.test(label)) return false;
    return /gia\s*han\s+(?:(?:lan\s*)?[12](?=$|\D)|hieu\s*luc|van\s*bang|bang\s*doc\s*quyen|kdcn|5\s*nam|muon)/.test(label) || /^(?:nhac(?:\s+kh)?\s+)?gia\s*han$/.test(label);
  }
  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const d = new Date(value + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
  }
  function shiftMonths(value, months) {
    if (!validDate(value)) return '';
    const [year, month, day] = value.split('-').map(Number);
    const d = new Date(Date.UTC(year, month - 1 + months, 1));
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
    const result = d.toISOString().slice(0, 10);
    return validDate(result) ? result : '';
  }
  function trackingDateError(record, row, previous) {
    if (row.kind !== 'renewal' || !isVietnam(record) || !isOpenStatus(row.status) || !validDate(record.ngaynop) || !validDate(row.date) || !['1', '2'].includes(row.stage)) return '';
    const termEnd = shiftMonths(record.ngaynop, Number(row.stage) * 60);
    const savedDate = previous?.date === row.date && previous.stage === row.stage && isOpenStatus(previous.status);
    if (termEnd && (row.date < record.ngaynop || (row.date > termEnd && !savedDate))) {
      return 'Ngày hạn theo dõi nằm ngoài kỳ gia hạn lần ' + row.stage + '. Kiểm tra ngày nộp đơn và ngày hạn chính thức.';
    }
    return '';
  }
  function legalPlan(record, today) {
    const lao = isLaoLegacyGrant(record);
    const result = { applies: isVietnam(record) || lao, state: 'other_country', label: 'Chưa áp dụng quy tắc gia hạn Việt Nam', stage: 0, dates: { first: '', second: '', maximum: '' }, remind_on: '', term_end: '', needs_confirmation: false, tasks: [] };
    const finish = (state, label, needs_confirmation = false) => Object.assign(result, { state, label, needs_confirmation });
    if (!result.applies) return result;
    if (!validDate(record.ngaynop) || !validDate(today)) return finish('missing_date', 'Cần xác nhận ngày nộp đơn', true);
    result.dates = { first: shiftMonths(record.ngaynop, 60), second: shiftMonths(record.ngaynop, 120), maximum: shiftMonths(record.ngaynop, 180) };
    if (!Object.values(result.dates).every(Boolean)) return finish('missing_date', 'Ngày nộp nằm ngoài khoảng tính lịch', true);
    if (record.archived || CLOSED_STATES.includes(record.trangthai)) return finish('closed', record.trangthai === 'Hết hiệu lực' ? 'Văn bằng đã hết hiệu lực' : 'Hồ sơ đã dừng theo dõi');
    if (!grants.hasGrant(record, today)) return finish('unknown_grant', 'Cần xác nhận đã cấp bằng trước khi nhắc gia hạn', true);
    if (record.ngaynop > today || (record.ngaycap && (!validDate(record.ngaycap) || record.ngaycap < record.ngaynop || record.ngaycap > today))) return finish('invalid_grant_date', 'Cần kiểm tra ngày nộp/ngày cấp bằng', true);
    if (today > result.dates.maximum) return finish('max_expired', 'Đã hết thời hạn tối đa 15 năm');
    const first = record.ketqua_gh1 || STATES[0], second = record.ketqua_gh2 || STATES[0];
    if (first !== 'Đã gia hạn' && ['Đã gia hạn', 'Đang xử lý gia hạn'].includes(second)) return finish('inconsistent', 'Kết quả lần 2 cần xác nhận đã gia hạn lần 1', true);
    result.stage = first === 'Đã gia hạn' ? 2 : 1;
    const status = result.stage === 1 ? first : second;
    result.term_end = result.stage === 1 ? result.dates.first : result.dates.second;
    result.remind_on = shiftMonths(result.term_end, -6);
    if (status === 'Đã gia hạn') {
      result.term_end = result.dates.maximum;
      return finish('fully_renewed', 'Đã gia hạn đủ 2 lần; không có lần gia hạn thứ 3');
    }
    // A grant covers the initial term. A confirmed renewal covers the following term.
    // An empty result for the next renewal does not prevent scheduling while that term is open.
    if (status === STATES[0] && today > result.term_end) return finish('unknown_renewal', 'Cần xác nhận kết quả gia hạn lần ' + result.stage, true);
    if (status === 'Đang xử lý gia hạn') return finish('pending', 'Đang xử lý gia hạn lần ' + result.stage + '; chờ kết quả', true);
    if (status === 'Không gia hạn') {
      return today > result.term_end
        ? finish('expired', 'Hết hiệu lực do không gia hạn lần ' + result.stage)
        : finish('declined', 'Không gia hạn lần ' + result.stage);
    }
    if (status !== 'Chưa gia hạn' && status !== STATES[0]) return finish('unknown_renewal', 'Cần xác nhận kết quả gia hạn', true);
    const task = (kind, date, label) => ({ id: (lao ? 'la' : 'vn') + '-renewal-' + result.stage + '-' + kind, label, date, status: 'Theo dõi', note: '', source: lao ? 'Lịch gia hạn Lào' : 'Lịch gia hạn Việt Nam', basis: lao ? LAO_SOURCE : SOURCE, automatic: true });
    if (result.remind_on >= today) result.tasks.push({ ...task('reminder', result.remind_on, 'Nhắc gia hạn lần ' + result.stage), reminder: true });
    result.tasks.push(task('deadline', result.term_end, 'Nộp gia hạn lần ' + result.stage));
    if (today > result.term_end) return finish('overdue', 'Quá hạn gia hạn lần ' + result.stage);
    return finish('on_time', result.stage === 1 ? 'Hiệu lực kỳ đầu 5 năm · Theo dõi gia hạn lần 1' : 'Đã gia hạn lần 1 · Theo dõi gia hạn lần 2');
  }
  function isSourceOnlyTask(task) {
    return /tham dinh noi dung|duy tri/.test(normalized(task.label));
  }
  function plan(record, today) {
    const result = legalPlan(record, today);
    const reference = references.parse(references.project(record).code);
    result.reminders_stopped = reference?.customer === 'VN283' && reference.country === 'VN' && !reference.suffix;
    if (result.reminders_stopped) return Object.assign(result, { tasks: [], remind_on: '' });
    const rows = (record.deadlines || []).filter(d => d.kind === 'renewal');
    if (!rows.length) return result;
    const relevant = result.applies ? rows.filter(d => d.stage === String(result.stage) && !trackingDateError(record, d)) : rows;
    // Explicit rows own the work status for that term, including closed rows.
    if (relevant.length) result.tasks = [];
    const closed = record.archived || CLOSED_STATES.includes(record.trangthai);
    const eligible = !closed && (!result.applies || ['on_time', 'overdue', 'unknown_renewal', 'pending'].includes(result.state));
    if (eligible) for (const row of relevant) {
      if (['1', '2'].includes(row.stage) && isOpenStatus(row.status) && validDate(row.date) && row.basis?.trim()) result.tasks.push({ ...row, label: 'Nộp gia hạn lần ' + row.stage, status: 'Theo dõi', automatic: false });
    }
    return result;
  }
  return { STATES, CLOSED_STATES, isSourceOnlyTask, TRACKING_STATES, isOpenStatus, needsDeadlineConfirmation, isVietnam, isRenewalTask, validDate, shiftMonths, trackingDateError, plan };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = RenewalRules;

'use strict';
// Presentation only: use the existing server plan, never change a record or its deadlines.
const RenewalColumns = (() => {
  function project(record, today) {
    const r = record.renewal || {}, dates = r.dates || {};
    const out = { stageNumber: 0, date: '', label: 'Chờ xác nhận', tone: 'line-neutral', expired: false, title: r.label || 'Cần xác nhận dữ kiện gia hạn.' };
    const stage = n => Object.assign(out, { stageNumber: n, date: dates[n === 1 ? 'first' : 'second'] || '' });
    if (record.trangthai === 'Hết hiệu lực' || ['expired', 'max_expired'].includes(r.state)) {
      out.label = 'Hết hiệu lực'; out.expired = true;
      if (dates.maximum && today > dates.maximum) out.date = dates.maximum;
      else if (r.state === 'expired' && r.stage) stage(r.stage);
      else if (['Không gia hạn', 'Chưa gia hạn'].includes(record.ketqua_gh1)) stage(1);
      else if (record.ketqua_gh1 === 'Đã gia hạn' && ['Không gia hạn', 'Chưa gia hạn'].includes(record.ketqua_gh2)) stage(2);
      out.title = record.trangthai === 'Hết hiệu lực' ? 'Theo trạng thái Hết hiệu lực của hồ sơ. ' + out.title : out.title;
      return out;
    }
    if (record.archived) return Object.assign(out, { label: 'Đã lưu trữ' });
    if (['Đã kết thúc', 'Bị từ chối'].includes(record.trangthai)) return Object.assign(out, { label: 'Dừng theo dõi' });
    if (!r.applies) {
      const manual = (r.tasks || []).filter(t => t.kind === 'renewal').sort((a, b) => a.date.localeCompare(b.date))[0];
      if (manual) return Object.assign(out, { stageNumber: Number(manual.stage), label: 'Đang theo dõi', tone: 'line-blue', title: 'Hạn theo dõi gia hạn lần ' + manual.stage + ' · ' + manual.date + ' · ' + (manual.basis || '') });
      out.title = 'Chưa xác nhận kỳ gia hạn; không áp dụng mốc 5/10/15 năm của Việt Nam cho quốc gia này.';
      return out;
    }
    if (r.state === 'fully_renewed') return Object.assign(out, { stageNumber: 2, date: dates.maximum || '', label: 'Gia hạn lần 2', tone: 'line-green' });
    // The plan tracks the next filing. The column shows the confirmed term it will extend.
    if (r.stage === 2 && dates.second && today <= dates.second) {
      return Object.assign(out, {
        stageNumber: 1,
        date: dates.second,
        label: 'Gia hạn lần 1',
        tone: 'line-blue'
      });
    }
    if ([1, 2].includes(r.stage)) stage(r.stage);
    if (r.stage === 1 && dates.first && today <= dates.first) {
      out.label = 'Kỳ ban đầu';
      return out;
    }
    out.label = ({ overdue: 'Quá hạn', pending: 'Đang xử lý', unknown_renewal: 'Chờ xác nhận', unknown_grant: 'Chờ xác nhận cấp bằng', missing_date: 'Thiếu ngày nộp', invalid_grant_date: 'Kiểm tra ngày', inconsistent: 'Kiểm tra kết quả', declined: 'Không gia hạn' })[r.state] || out.label;
    if (r.state === 'overdue') out.tone = 'line-red';
    return out;
  }
  return { project };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = RenewalColumns;

'use strict';
const UI_VERSION = '1.3.29';
const UPCOMING_DAYS = 180;
const OTHER_COUNTRY = 'Khác';
const CASE_MARKS = { mau_nen: 'vang', chu_do: '1' };
const SORT_ORDER_VERSION = 'case-code-asc-v1';
const $ = id => document.getElementById(id);
const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = String(text ?? '');
  if (cls) n.className = cls;
  return n;
};
const clear = n => n.replaceChildren();
const fmt = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') ? s.slice(8) + '/' + s.slice(5, 7) + '/' + s.slice(0, 4) : s || '';
const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
let meta, state, filtered = [],
  view = 'all',
  page = 0,
  sort = 'ma_ho_so',
  direction = 1,
  editing = null,
  draftMarks = {},
  formRevision = 0,
  baseline = '',
  sourceCache, toastTimer, saving = false;
const COLF = new Map();
const visibleRows = new Map();
const preparedTableRecords = new WeakMap();
const tableCollator = new Intl.Collator('vi', { numeric: true });
let searchTimer;
const COLUMNS = [
  ['source_row', 'stt_goc', 'STT', 40],
  ['ma_ho_so', 'ma_ho_so', 'Mã hồ sơ', 128],
  ['ten', 'ten', 'Tên kiểu dáng', 490],
  ['nuoc', 'nuoc', 'Quốc gia', 88, true],
  ['sodon', 'sodon', 'Số đơn', 140],
  ['sobang', 'sobang', 'Số bằng', 140],
  ['trangthai', 'trangthai', 'Trạng thái', 100, true],
  ['congbo', 'line_publication', 'Công bố', 148],
  ['renewal_status', 'danopden', 'Ngày hết hiệu lực / Gia hạn', 210, true],
  ['next_date', 'han_gan_iso', 'Deadline tiếp theo', 335],
  ['next_work_label', 'loai_han', 'Việc tiếp theo', 128, true]
];

function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').hidden = true, 4500);
}

function showError(id, error) {
  $(id).textContent = error.message || String(error);
  $(id).hidden = false;
}
async function api(route, options = {}) {
  const response = await fetch(route, {
    ...options,
    headers: DocketView.requestHeaders(options.method, {
      'Content-Type': 'application/json',
      'X-KDCN-Token': meta?.token || '',
      ...options.headers
    })
  });
  const result = await response.json();
  if (!response.ok) throw Error(DocketView.notice(result.error || 'Không thực hiện được yêu cầu.'));
  return result;
}

function days(date, today = meta.today) {
  return date ? Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000) : null;
}

function due(c) {
  return !c.renewal?.reminders_stopped && !!c.next_date && (c.active_deadlines || c.deadlines).some(d => d.status === 'Theo dõi' && d.date && days(d.date) >= 0 && days(d.date) <= UPCOMING_DAYS);
}

function overdue(c) {
  const n = days(c.next_date);
  return !c.renewal?.reminders_stopped && n !== null && n < 0;
}

function review(c) {
  return !c.reviewed || c.pending_count > 0;
}
async function load() {
  $('loadError').hidden = true;
  try {
    const firstLoad = !meta;
    meta = await api('/kdcn/api/bootstrap');
    if (firstLoad) {
      $('version').textContent = 'v' + UI_VERSION;
      for (const s of meta.states) $('fTT').append(el('option', s));
    }
    const nextState = await api('/kdcn/api/state');
    const savedWorkspace = state ? null : readWorkspace();
    if (state && state.revision > nextState.revision) return;
    state = nextState;
    meta.today = nextState.today || meta.today;
    updateCountries();
    if (savedWorkspace) restoreListSettings(savedWorkspace);
    renderSummary();
    apply();
    if (savedWorkspace) restoreWorkspacePosition(savedWorkspace);
  } catch (error) {
    showError('loadError', error);
    $('rcount').textContent = 'Chưa tải được dữ liệu. Bấm Làm mới để thử lại.';
  }
}

function updateCountries(keepSelection = false) {
  const selected = $('fNuoc').value;
  const countries = [...new Set(state.cases.map(c => c.nuoc).filter(country => country && country !== OTHER_COUNTRY))].sort();
  if (keepSelection && selected && !['__empty', OTHER_COUNTRY].includes(selected) && !countries.includes(selected)) countries.push(selected);
  clear($('fNuoc'));
  const a = el('option', 'Tất cả quốc gia');
  a.value = '';
  $('fNuoc').append(a);
  const b = el('option', 'Chưa xác định quốc gia');
  b.value = '__empty';
  $('fNuoc').append(b);
  for (const country of [...countries, OTHER_COUNTRY]) $('fNuoc').append(el('option', country));
  $('fNuoc').value = selected;
}

function renderSummary(incremental = false) {
  const records = state.cases.filter(c => !c.archived);
  const pending = state.cases.reduce((n, c) => n + c.pending_count, 0);
  $('notice').textContent = pending.toLocaleString('vi-VN') + ' công việc/hạn và kết quả cần xác nhận.';
  const stats = [
    ['Tổng số hồ sơ', records.length, ''],
    ['Hạn trong ' + UPCOMING_DAYS + ' ngày', records.filter(due).length, 'c-amber'],
    ['Đã quá hạn', records.filter(overdue).length, 'c-red'],
    ['Cần xác nhận hạn', records.filter(c => c.pending_count > 0).length, 'c-violet'],
    ['Cần gia hạn', records.filter(c => c.has_renewal).length, 'c-blue'],
    ['Có dữ liệu số bằng', records.filter(c => c.sobang).length, 'c-green']
  ];
  if (incremental && $('cards').children.length === stats.length) {
    stats.forEach(([, count], index) => {
      const number = $('cards').children[index].querySelector('.num');
      const display = count.toLocaleString('vi-VN');
      if (number.textContent !== display) number.textContent = display;
    });
    return;
  }
  clear($('cards'));
  for (const [label, n, cls] of stats) {
    const card = el('div', undefined, 'card');
    card.append(el('div', n.toLocaleString('vi-VN'), 'num ' + cls), el('div', label, 'lab'));
    $('cards').append(card);
  }
}

function inView(c) {
  if (view === 'archived') return c.archived;
  if (c.archived) return false;
  if (view === 'due') return due(c);
  if (view === 'overdue') return overdue(c);
  if (view === 'review') return review(c);
  if (view === 'issues') return (!c.reviewed && (c.issues || []).length > 0) || !c.ma_ho_so_complete || c.ma_ho_so_conflict;
  if (view === 'granted') return !!c.sobang;
  if (view === 'renewal') return c.has_renewal;
  return true;
}

function nextWorkLabel(label) {
  const reminder = /^Nhắc (?:KH|khách hàng) gia hạn lần ([12])$/i.exec(label);
  return reminder ? 'Nhắc gia hạn lần ' + reminder[1] : label;
}

function columnFilterValue(record, key) {
  return key === 'renewal_status' ? record.renewal_column.label : String(record[key] || '');
}

function prepareRecord(record, today = meta.today) {
  const prepared = preparedTableRecords.get(record);
  if (prepared?.day === today) return;
  if (prepared) cachedTableRows.delete(record);
  CaseReferences.decorate(record);
  record.renewal_column = RenewalColumns.project(record, today);
  record.renewal_status = [fmt(record.renewal_column.date), record.renewal_column.label].filter(Boolean).join(' · ');
  record.next_work_label = record.renewal?.reminders_stopped ? '' : nextWorkLabel(record.next_label || '');
  const searchable = norm([record.ten, record.ma, record.ma_ho_so, record.makh, record.sodon,
    record.sobang, record.chudon, record.locarno, record.ghichu].join(' '));
  preparedTableRecords.set(record, { day: today, searchable });
}

function apply(resetPage = false, changedRecord = null) {
  if (!state) return;
  if (searchTimer !== undefined) {
    clearTimeout(searchTimer);
    searchTimer = undefined;
    // A save may finish while a search is pending. Apply the pending filter to every visible row.
    changedRecord = null;
  }
  const oldIndex = changedRecord ? filtered.findIndex(record => record.id === changedRecord.id) : -1;
  if (changedRecord) prepareRecord(changedRecord);
  else state.cases.forEach(record => prepareRecord(record));
  if (resetPage) page = 0;
  const terms = $('search').value.split(';').map(term => norm(term.trim())).filter(Boolean),
    status = $('fTT').value,
    country = $('fNuoc').value;
  filtered = state.cases.filter(c => {
    if (!inView(c) || (status && c.trangthai !== status)) return false;
    if (country && (country === '__empty' ? c.nuoc : c.nuoc !== country)) return false;
    if (![...COLF].every(([key, values]) => values.has(columnFilterValue(c, key)))) return false;
    if (!terms.length) return true;
    const { searchable } = preparedTableRecords.get(c);
    return terms.every(term => searchable.includes(term));
  });
  sortDesignTableRecords(filtered);
  renderTable(changedRecord, oldIndex);
  document.querySelectorAll('[data-view]').forEach(b => {
    b.classList.toggle('on', b.dataset.view === view);
    b.setAttribute('aria-pressed', b.dataset.view === view);
  });
  scheduleWorkspaceSave();
}

function sortDesignTableRecords(records) {
  records.sort((a, b) => {
    const av = sort === 'renewal_status' ? a.renewal_column.date : a[sort] ?? '',
      bv = sort === 'renewal_status' ? b.renewal_column.date : b[sort] ?? '';
    if (av === '' && bv !== '') return 1;
    if (bv === '' && av !== '') return -1;
    return direction * tableCollator.compare(String(av), String(bv)) || a.id.localeCompare(b.id);
  });
}
window.docketTableRowsForExport = snapshot => {
  const all = snapshot.records;
  all.forEach(record => prepareRecord(record, snapshot.today));
  sortDesignTableRecords(all);
  const body = document.createElement('tbody');
  body.innerHTML = all.map((record, index) => rowMarkup(record, index, snapshot.today)).join('');
  return [...body.children];
};

const tableHtmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '\r': '&#13;' };
const escapeTableHtml = value => String(value ?? '').replace(/[&<>"'\r]/g, character => tableHtmlEntities[character]);
const tableSpan = (className, text) => `<span class="${escapeTableHtml(className)}">${escapeTableHtml(text)}</span>`;
const emptyTableValue = tableSpan('badge line-neutral empty-value-badge', 'Chưa có');
const pairedTableValue = value => hasPairedValue(value) ? escapeTableHtml(value) : emptyTableValue;
const tableCountries = { 'Việt Nam': 'VN', 'Campuchia': 'KH', 'Lào': 'LA', 'Myanmar': 'MM' };
const tableStatusClasses = {
  'Đang theo dõi': 'b-follow', 'Đã cấp bằng': 'b-grant', 'Đang gia hạn': 'b-duytri',
  'Hết hiệu lực': 'b-end', 'Đã kết thúc': 'b-end', 'Bị từ chối': 'b-rej'
};

function tableCell(col, title, safeContent) {
  return `<td data-col="${escapeTableHtml(col)}" title="${escapeTableHtml(title)}">${safeContent}</td>`;
}

function describeTableCell(c, index, key, col, today) {
  let value = c[key] || '';
  if (key === 'source_row') value = String(index + 1);
  if (key === 'nuoc') value = tableCountries[c.nuoc] || c.nuoc || '—';
  if (key === 'ma_ho_so') {
    const warning = !c.ma_ho_so_complete || c.ma_ho_so_conflict
      ? '<span class="code-warning" aria-label="Mã cần kiểm tra">!</span>' : '';
    return tableCell(col, [value, c.ma_ho_so_note].filter(Boolean).join(' · '),
      tableSpan('line-ref', value || 'Chưa có mã') + warning);
  }
  if (key === 'sobang') {
    const date = fmt(c.ngaycap);
    const content = hasPairedValue(c.sobang) || hasPairedValue(date)
      ? `<span class="line-grant-number">${pairedTableValue(c.sobang)}</span><span class="line-grant-date">${pairedTableValue(date)}</span>`
      : emptyTableValue;
    return tableCell(col, [c.sobang, date].filter(Boolean).join('\n'), content);
  }
  if (key === 'ten') {
    return tableCell(col, [value, c.chudon].filter(Boolean).join('\n'),
      tableSpan('line-name', value || 'Chưa có tên') + (c.chudon ? tableSpan('line-applicant', c.chudon) : ''));
  }
  if (key === 'sodon') {
    const date = fmt(c.ngaynop);
    const number = `<button type="button" class="line-application">${pairedTableValue(value)}</button>`;
    const filed = hasPairedValue(value) || hasPairedValue(date)
      ? `<span class="line-filing-date">${pairedTableValue(date)}</span>` : '';
    return tableCell(col, [value || 'Chưa có số đơn', date || 'Chưa có ngày nộp'].join('\n'), number + filed);
  }
  if (key === 'trangthai') return tableCell(col, value, tableSpan('badge ' + (tableStatusClasses[value] || 'b-warn'), value));
  if (key === 'congbo') {
    const published = DocketView.publishedThrough2025(c.ngaynop, c.sodon) || GrantNumbers.hasGrant(c, today);
    const label = published ? 'Đã công bố' : value ? 'Có dữ liệu nguồn' : 'Chưa cập nhật';
    return tableCell(col, [label, value].filter(Boolean).join(' · '),
      tableSpan('badge ' + (published ? 'line-green' : 'line-neutral'), label));
  }
  if (key === 'renewal_status') {
    const r = c.renewal_column;
    const date = r.date
      ? `<span class="line-maintenance-date" data-date="${escapeTableHtml(r.date)}">${escapeTableHtml(fmt(r.date))}</span>` : '';
    return tableCell(col, value + ' · ' + r.title,
      `<button type="button" class="line-renewal" aria-label="${escapeTableHtml('Xem hiệu lực văn bằng: ' + value)}"><span class="line-maintenance">${date}${tableSpan('badge ' + r.tone, r.label)}</span></button>`);
  }
  if (key === 'next_date') {
    if (c.renewal?.reminders_stopped) return tableCell(col, 'Dừng nhắc gia hạn theo mã hồ sơ VN283/VN', tableSpan('tw-no-due', 'Không có hạn mở'));
    if (!c.next_date) {
      const label = c.archived ? 'Đã lưu trữ' : c.renewal_column.expired ? 'Dừng nhắc gia hạn' :
        ['Đã kết thúc', 'Bị từ chối'].includes(c.trangthai) ? 'Dừng theo dõi' : c.pending_count ? '—' : 'Chưa có hạn';
      return tableCell(col, label, tableSpan('tw-no-due', 'Không có hạn mở'));
    }
    const delta = days(c.next_date, today);
    const label = fmt(c.next_date) + ' · ' + (delta < 0 ? 'quá ' + Math.abs(delta) + ' ngày' : delta === 0 ? 'hôm nay' : 'còn ' + delta + ' ngày');
    const title = c.next_label + ' · ' + label;
    const cycle = /gia hạn lần\s+([12])\b/i.exec(c.next_label || '')?.[1];
    const tone = delta < 0 ? 'late' : delta <= UPCOMING_DAYS ? 'soon' : 'ok';
    const toneLabels = { late: 'Quá hạn', soon: 'Sắp đến hạn', ok: 'Chưa đến hạn' };
    const period = cycle ? tableSpan('period', 'L' + cycle) : '';
    const date = tableSpan('date', c.next_date.split('-').reverse().join('/'));
    return tableCell(col, title,
      `<button type="button" class="line-deadline" aria-label="${escapeTableHtml('Xem công việc: ' + title)}"><span class="docket-deadline-chip">${period}${date}${tableSpan(tone, toneLabels[tone])}</span></button>`);
  }
  if (key === 'next_work_label' && value) {
    const tone = /^Nộp gia hạn lần [12]$/.test(value) ? 'line-blue' : 'line-neutral';
    return tableCell(col, c.next_label, `<button type="button" class="line-next-work">${tableSpan('badge ' + tone, value)}</button>`);
  }
  return tableCell(col, value, escapeTableHtml(value || '—'));
}

function rowMarkup(record, index, today = meta.today) {
  const yellow = record.mau_nen === CASE_MARKS.mau_nen || record.renewal?.reminders_stopped ||
    record.trangthai === 'Hết hiệu lực' || record.renewal_column.expired;
  const classes = [yellow && 'myellow', record.chu_do === CASE_MARKS.chu_do && 'mred'].filter(Boolean).join(' ');
  const classAttribute = classes ? ` class="${classes}"` : '';
  const label = 'Mở hồ sơ ' + (record.ma_ho_so || record.ma || record.ten);
  const cells = COLUMNS.map(([key, col]) => describeTableCell(record, index, key, col, today)).join('');
  return `<tr${classAttribute} data-id="${escapeTableHtml(record.id)}" tabindex="0" aria-label="${escapeTableHtml(label)}">${cells}</tr>`;
}

const cachedTableRows = new WeakMap();
const tableRecords = new WeakMap();

function registerTableRow(record, row) {
  cachedTableRows.set(record, row);
  tableRecords.set(row, record);
  return row;
}

function renderRow(record, index) {
  const scratch = document.createElement('tbody');
  scratch.innerHTML = rowMarkup(record, index);
  return registerTableRow(record, scratch.firstElementChild);
}

function setRowNumber(row, index) {
  const cell = row.firstElementChild;
  const number = String(index + 1);
  if (cell.textContent !== number) cell.title = cell.textContent = number;
}

function renderFilteredRows(body) {
  const missing = filtered.filter(record => !cachedTableRows.has(record));
  if (missing.length === filtered.length) {
    body.innerHTML = filtered.map((record, index) => rowMarkup(record, index)).join('');
    const rows = Array.from(body.children);
    filtered.forEach((record, index) => registerTableRow(record, rows[index]));
  } else {
    if (missing.length) {
      const scratch = document.createElement('tbody');
      scratch.innerHTML = missing.map((record, index) => rowMarkup(record, index)).join('');
      const rows = Array.from(scratch.children);
      missing.forEach((record, index) => registerTableRow(record, rows[index]));
    }
    const desired = new Set(filtered.map(record => cachedTableRows.get(record)));
    for (const row of Array.from(body.children)) if (!desired.has(row)) row.remove();
    let cursor = body.firstElementChild;
    filtered.forEach((record, index) => {
      const row = cachedTableRows.get(record);
      if (row === cursor) cursor = cursor.nextElementSibling;
      else body.insertBefore(row, cursor);
      setRowNumber(row, index);
    });
  }
  visibleRows.clear();
  filtered.forEach(record => visibleRows.set(record.id, cachedTableRows.get(record)));
}

$('tb').addEventListener('click', event => {
  const record = tableRecords.get(event.target.closest('tr[data-id]'));
  if (!record) return;
  openRecord(record);
  if (event.target.closest('.line-renewal')) {
    const stage = record.renewal_column.stageNumber;
    if (stage) {
      $('renewalCard' + stage).scrollIntoView({ block: 'center' });
      const result = $('k_ketqua_gh' + stage);
      if (!result.disabled) result.focus({ preventScroll: true });
    } else tab('renewal');
  }
  if (event.target.closest('.line-deadline, .line-next-work')) openDeadline(record);
});

$('tb').addEventListener('keydown', event => {
  const record = tableRecords.get(event.target);
  if (record && ['Enter', ' '].includes(event.key)) {
    event.preventDefault();
    openRecord(record);
  }
});


function renderTable(changedRecord, oldIndex) {
  const wrap = $('gridWrap');
  const top = wrap.scrollTop, left = wrap.scrollLeft;
  const body = $('tb');
  if (!changedRecord) {
    renderFilteredRows(body);
  } else {
    const id = changedRecord.id;
    const oldRow = visibleRows.get(id);
    const newIndex = filtered.findIndex(record => record.id === id);
    if (newIndex >= 0) {
      const row = renderRow(changedRecord, newIndex);
      if (oldRow && newIndex === oldIndex) oldRow.replaceWith(row);
      else {
        oldRow?.remove();
        body.insertBefore(row, visibleRows.get(filtered[newIndex + 1]?.id) || null);
      }
      visibleRows.set(id, row);
    } else {
      oldRow?.remove();
      visibleRows.delete(id);
    }
    if (oldIndex !== newIndex) {
      const start = Math.max(0, oldIndex < 0 ? newIndex : newIndex < 0 ? oldIndex : Math.min(oldIndex, newIndex));
      const end = oldIndex < 0 || newIndex < 0 ? filtered.length - 1 : Math.max(oldIndex, newIndex);
      for (let index = start; index <= end; index++) {
        setRowNumber(visibleRows.get(filtered[index].id), index);
      }
    }
  }
  $('empty').hidden = filtered.length > 0;
  $('rcount').textContent = filtered.length.toLocaleString('vi-VN') + ' hồ sơ phù hợp / ' + state.cases.length.toLocaleString('vi-VN') + ' hồ sơ đã nhập';
  if (top) wrap.scrollTop = top;
  if (left) wrap.scrollLeft = left;
  for (const th of document.querySelectorAll('#grid th[data-k]')) {
    const selected = th.querySelector('[data-sort="' + sort + '"]');
    th.setAttribute('aria-sort', selected ? (direction === 1 ? 'ascending' : 'descending') : 'none');
    for (const button of th.querySelectorAll('[data-sort]')) {
      button.dataset.arrow = button === selected ? (direction === 1 ? '↑' : '↓') : '';
    }
  }
  document.querySelectorAll('[data-f]').forEach(b => b.classList.toggle('act', COLF.has(b.dataset.f)));
}

function openDeadline(record) {
  const task = (record.active_deadlines || []).find(d => d.date === record.next_date && d.label === record.next_label);
  if (task?.automatic) { tab('renewal'); return; }
  openTask(task);
}

function openTask(task, field) {
  const tracking = task?.kind === 'renewal';
  if (tracking) tab('tracking'); else tab('tasks');
  const rows = $(tracking ? 'renewalTrackingRows' : 'tasks').children;
  const row = [...rows].find(n => JSON.parse(n.dataset.original).id === task?.id);
  if (row) {
    row.scrollIntoView({ block: 'center' });
    const key = tracking ? 'renewal' : 'task';
    const name = field || (tracking ? 'date' : 'label');
    row.querySelector('[data-' + key + '-key="' + name + '"]').focus({ preventScroll: true });
  }
}

function field(key, label, type, value) {
  if (key === 'ma') label = 'Mã hồ sơ';
  if (key === 'chudon') label = 'Người nộp đơn';
  if (key === 'nuoc') { type = 'select'; label = 'Quốc gia'; }
  const renewalResult = ['ketqua_gh1', 'ketqua_gh2'].includes(key);
  if (renewalResult) type = 'select';
  if (type !== 'date' && (/\r|\n/.test(value || '') || key === 'diachi')) type = 'textarea';
  const fragment = document.createDocumentFragment(),
    labelNode = el('label', label),
    control = el('div');
  const input = el(type === 'select' ? 'select' : type === 'textarea' ? 'textarea' : 'input');
  input.id = 'k_' + key;
  input.dataset.key = key;
  labelNode.htmlFor = input.id;
  if (type === 'select') {
    const options = renewalResult ? RenewalRules.STATES : [...new Set(['', 'Việt Nam', 'Campuchia', 'Lào', 'Myanmar', 'Trung Quốc', OTHER_COUNTRY, value || ''])];
    for (const country of options) {
      const option = el('option', country || '—');
      option.value = country;
      input.append(option);
    }
  } else if (type !== 'textarea') input.type = type || 'text';
  input.value = key === 'ma' ? CaseReferences.project(editing || {
    ma: value || ''
  }).code : (value || (renewalResult ? 'Chưa xác nhận' : ''));
  input._sourceValue = value || '';
  input._initialValue = input.value;
  input.maxLength = key === 'ma' ? 180 : key === 'ten' ? 2000 : 20000;
  if (key === 'ten') input.required = true;
  if (['ten', 'chudon', 'diachi', 'ghichu', 'review_note', 'congbo', 'tinhtrang_gh1', 'tinhtrang_gh2'].includes(key)) {
    labelNode.className = 'paired-wide-label';
    control.className = 'paired-wide-control';
  }
  if (key === 'stt') {
    labelNode.hidden = true;
    control.hidden = true;
    input.type = 'hidden';
  }
  control.append(input);
  if (key === 'ma') {
    input.placeholder = 'Ví dụ: 3001/VN06/VN';
  }
  fragment.append(labelNode, control);
  return fragment;
}

function getForm() {
  const out = editing ? {} : { ...draftMarks };
  for (const input of $('fields').querySelectorAll('[data-key]')) out[input.dataset.key] = input.value === input._initialValue ? input._sourceValue : input.value;
  const referenceInput = $('k_ma');
  if (referenceInput.value !== referenceInput._initialValue) {
    const parsed = CaseReferences.parse(referenceInput.value);
    if (!parsed) throw Error('Mã hồ sơ cần theo cấu trúc Mã HAVIP/Mã khách hàng/Mã nước, ví dụ 3001/VN06/VN.');
    out.ma = parsed.code;
    if (referenceInput._customerEdit) out.makh = referenceInput._customerEdit;
  }
  out.trangthai = $('caseStatus').value;
  out.deadlines = [...$('tasks').children, ...$('renewalTrackingRows').children].sort((a, b) => Number(a.dataset.order) - Number(b.dataset.order)).flatMap(n => {
    if (n.classList.contains('renewal-tracking-row')) return readRenewalTrackingRow(n);
    return [readTaskRow(n)];
  });
  const record = CountryRules.withDefault(out);
  if (RenewalRules.isVietnam(record)) record.sobang = GrantNumbers.normalize(record.sobang).value;
  return record;
}

function dirty() {
  try {
    return CaseAttachments.pending() || JSON.stringify(getForm()) !== baseline;
  } catch {
    return true;
  }
}

function setupReferenceEditor() {
  const input = $('k_ma'),
    country = $('k_nuoc');
  input._customerEdit = null;
  input.addEventListener('input', () => {
    const parsed = CaseReferences.parse(input.value);
    input._customerEdit = parsed?.customer || null;
    if (!parsed) return;
    if (![...country.options].some(option => option.value === parsed.countryName)) {
      const option = el('option', parsed.countryName);
      option.value = parsed.countryName;
      country.append(option);
    }
    country.value = parsed.countryName;
  });
  const sync = () => {
    const parsed = CaseReferences.parse(input.value);
    const current = input.value.trim();
    const base = parsed?.base || (/^\d+(?:[-/]\d+)*\/?$/.test(current) ? current.replace(/\/$/, '') : '');
    if (!base) return;
    const representative = parsed?.customer || editing?.makh || '';
    const target = country.value;
    const result = CaseReferences.project({
      ma: base,
      makh: representative,
      nuoc: target,
      sodon: $('k_sodon').value
    });
    if (result.complete) input.value = result.code + (parsed?.suffix || '');
  };
  country.addEventListener('change', sync);
  $('k_sodon').addEventListener('input', () => {
    if (!country.value && CountryRules.isVietnamApplication($('k_sodon').value)) {
      country.value = 'Việt Nam';
    }
  });
}

function closeEditor() {
  if (saving) return;
  if (dirty() && !confirm('Nội dung chưa lưu. Đóng và bỏ các thay đổi này?')) return;
  CaseAttachments.close();
  $('panel').close();
  editing = null;
  scheduleWorkspaceSave();
}

function tab(name) {
  const target = $(({
    info: 'fields',
    tasks: 'taskSection',
    renewal: 'renewalSection',
    tracking: 'renewalTrackingSection',
    origin: 'originSection',
    history: 'historySection'
  })[name]);
  if (target?.tagName === 'DETAILS') target.open = true;
  target?.scrollIntoView({
    block: 'start'
  });
}

function renderCaseHeading(record) {
  $('dirtyNote').textContent = record ? (CaseReferences.project(record).code || 'Chưa có mã') + ' · ' + (record.source_row ? 'HO SO! dòng ' + record.source_row : 'Hồ sơ nhập trong app') : 'Hồ sơ mới - chưa lưu';
  $('panelTitle').textContent = record?.ten || 'Thêm kiểu dáng công nghiệp';
}

function openRecord(record) {
  if (saving) return;
  editing = record || null;
  draftMarks = {};
  renderCaseMarks();
  $('markHint').textContent = record ? 'Đánh dấu được lưu ngay khi bấm.' : 'Đánh dấu được ghi khi lưu hồ sơ mới.';
  formRevision = state.revision;
  $('formError').hidden = true;
  renderCaseHeading(record);
  CaseAttachments.open(record);
  clear($('fields'));
  clear($('tasks'));
  const statusLabel = el('label', 'Trạng thái'),
    statusCell = el('div'),
    select = el('select');
  select.id = 'caseStatus';
  statusLabel.htmlFor = select.id;
  for (const status of meta.states) select.append(el('option', status));
  select.value = record?.trangthai || 'Chưa xác nhận';
  statusCell.append(select);
  const fieldsByKey = new Map(meta.groups.flatMap(group => group[1]).map(item => [item[0], item]));
  const appendFields = (target, keys, labels = {}) => {
    for (const key of keys) {
      if (Array.isArray(key)) {
        const rows = el('div', undefined, 'paired-form paired-rows');
        appendFields(rows, key, labels);
        target.append(rows);
        continue;
      }
      if (key === 'caseStatus') { target.append(statusLabel, statusCell); continue; }
      const item = fieldsByKey.get(key);
      if (item) target.append(field(key, labels[key] || item[1], item[2], record?.[key]));
    }
  };
  const section = title => {
    const box = el('section', undefined, 'section editor-section');
    box.append(el('h3', title));
    $('fields').append(box);
    return box;
  };
  const group = (title, keys) => {
    const box = section(title), grid = el('div', undefined, 'pform paired-form');
    appendFields(grid, keys);
    box.append(grid);
  };
  group('Thông tin hồ sơ', [
    'ma', 'caseStatus', 'ten', 'nuoc', 'locarno',
    ['sodon', 'ngaynop', 'sobang', 'ngaycap'],
    'chudon', 'diachi', 'phuongan', 'soanh'
  ]);
  group('Xử lý đơn và văn bằng', ['ngay_cnd', 'ngay_congbo', 'congbo']);
  const renewalBox = section('Gia hạn văn bằng'), cards = el('div', undefined, 'renewal-cards');
  for (const n of [1, 2]) {
    const card = el('article', undefined, 'renewal-card'), heading = el('div', undefined, 'renewal-card-heading');
    card.id = 'renewalCard' + n;
    const date = el('span', '', 'renewal-date'); date.id = 'renewal-date' + n;
    heading.append(el('h4', 'Gia hạn lần ' + n), date);
    const grid = el('div', undefined, 'pform paired-form');
    appendFields(grid, ['ketqua_gh' + n, 'sodon_gh' + n, 'ngay_gh' + n, 'tinhtrang_gh' + n], { ['sodon_gh' + n]: 'Số đơn gia hạn', ['ngay_gh' + n]: 'Ngày nộp yêu cầu gia hạn', ['tinhtrang_gh' + n]: 'Ghi chú' });
    const hint = el('p', '', 'hintline renewal-condition'); hint.id = 'renewal-condition' + n;
    card.append(heading, grid, hint); cards.append(card);
  }
  const pending = el('details', undefined, 'pending-confirmation'); pending.id = 'pendingConfirmation';
  const pendingHeading = el('summary');
  const pendingCount = el('span'); pendingCount.id = 'pendingConfirmationCount';
  const pendingDeadline = el('span', 'Chưa có hạn xác nhận', 'muted'); pendingDeadline.id = 'pendingConfirmationDeadline';
  pendingHeading.append(pendingCount, pendingDeadline);
  const pendingItems = el('ul'); pendingItems.id = 'pendingConfirmationItems';
  pending.append(pendingHeading, pendingItems);
  const summary = el('div', undefined, 'renewal-overview'); summary.id = 'renewalSection';
  const summaryContent = el('div'); summaryContent.id = 'renewalSummary'; summary.append(summaryContent);
  renewalBox.append(cards, pending, summary);
  const tracking = section('Theo dõi gia hạn VBBH'); tracking.id = 'renewalTrackingSection';
  tracking.append(el('p', 'Ghi nhận từng kỳ gia hạn. Hạn đã xử lý hoặc kết thúc được giữ làm lịch sử và dừng nhắc; kết quả gia hạn ghi ở hai khối phía trên.', 'hintline'));
  const trackingRows = el('div'); trackingRows.id = 'renewalTrackingRows';
  const noTracking = el('p', 'Chưa có dòng theo dõi riêng. App tiếp tục dùng lịch gia hạn theo tình trạng đã xác nhận ở trên.', 'hintline'); noTracking.id = 'noRenewalTracking';
  const addTracking = el('button', '+ Thêm kỳ gia hạn', 'btn'); addTracking.id = 'addRenewalTracking'; addTracking.type = 'button';
  addTracking.addEventListener('click', () => { const row = addRenewalTracking(); row.scrollIntoView({ block: 'center' }); row.querySelector('select').focus(); renderRenewalPreview(); });
  tracking.append(trackingRows, noTracking, addTracking);
  group('Ghi chú chung', ['ghichu']);
  for (const [order, task] of (record?.deadlines || []).entries()) {
    const row = task.kind === 'renewal' ? addRenewalTracking(task) : addTask(task);
    row.dataset.order = order;
    row.hidden = RenewalRules.isSourceOnlyTask(task);
    if (row.hidden) row.querySelectorAll('input,select,textarea,button').forEach(control => control.disabled = true);
  }
  updateNoTasks();
  $('taskSection').open = false;
  $('historySection').open = false;
  $('originSection').open = false;
  renderOrigin(record);
  void loadRecordHistory(record);
  setupReferenceEditor();
  $('k_sobang').placeholder = 'Ví dụ: 3-0013727-000';
  renderRenewalPreview();
  baseline = JSON.stringify(getForm());
  $('panel').classList.add('open');
  $('panel').showModal();
  restoreCaseWindowSize();
  $('panelBody').scrollTop = 0;
  $('btnClose').focus({
    preventScroll: true
  });
  scheduleWorkspaceSave();
}

function updateNoTasks() {
  $('noTasks').hidden = Boolean($('tasks').querySelector(':scope > :not([hidden])'));
}

function renderRenewalPreview() {
  const target = $('renewalSummary');
  if (!target || !$('k_ngaynop')) return;
  const draft = CountryRules.withDefault({
    ...editing,
    ma: $('k_ma').value,
    nuoc: $('k_nuoc').value,
    sodon: $('k_sodon').value,
    sobang: $('k_sobang').value,
    ngaynop: $('k_ngaynop').value,
    ngaycap: $('k_ngaycap').value,
    trangthai: $('caseStatus').value,
    archived: editing?.archived || false,
    ketqua_gh1: $('k_ketqua_gh1')?.value || 'Chưa xác nhận',
    ketqua_gh2: $('k_ketqua_gh2')?.value || 'Chưa xác nhận',
    deadlines: [...$('renewalTrackingRows').children].flatMap(readRenewalTrackingRow)
  });
  const plan = RenewalRules.plan(draft, meta.today);
  for (const n of [1, 2]) {
    $('renewal-date' + n).textContent = (n === 1 ? 'Mốc 5 năm: ' : 'Mốc 10 năm: ') + (fmt(plan.dates[n === 1 ? 'first' : 'second']) || 'Chưa xác nhận');
  }
  const allowed = draft.ketqua_gh1 === 'Đã gia hạn';
  const repair = !allowed && ['Đã gia hạn', 'Đang xử lý gia hạn'].includes(draft.ketqua_gh2);
  if (!saving) {
    for (const input of $('renewalCard2').querySelectorAll('[data-key]')) input.disabled = !allowed;
    if (repair) $('k_ketqua_gh2').disabled = false;
    for (const option of $('k_ketqua_gh2').options) option.disabled = !allowed && ['Đã gia hạn', 'Đang xử lý gia hạn'].includes(option.value);
  }
  $('renewal-condition1').textContent = draft.ketqua_gh1 === 'Đã gia hạn' ? 'Đã hoàn tất gia hạn lần 1.' : 'Thông tin lần gia hạn 1.';
  $('renewal-condition2').textContent = repair ? 'Cần điều chỉnh tình trạng lần 2 trước khi thay đổi kết quả lần 1.' : allowed ? 'Có thể ghi nhận và theo dõi lần gia hạn 2.' : 'Chỉ mở lần 2 sau khi lần 1 đã gia hạn.';
  $('noRenewalTracking').hidden = $('renewalTrackingRows').children.length > 0;
  for (const row of $('renewalTrackingRows').children) {
    const value = readRenewalTrackingRow(row)[0];
    const open = RenewalRules.isOpenStatus(value?.status);
    row.querySelector('[data-renewal-key="stage"]').required = Boolean(value);
    for (const key of ['date', 'basis']) row.querySelector('[data-renewal-key="' + key + '"]').required = open;
    const dateIssue = value ? RenewalRules.trackingDateError(draft, value) : '';
    const validation = dateIssue ? RenewalRules.trackingDateError(draft, value, JSON.parse(row.dataset.original)) : '';
    row.querySelector('[data-renewal-key="date"]').setCustomValidity(validation);
    const active = plan.tasks.some(t => t.id === value?.id);
    row.querySelector('.renewal-tracking-state').textContent = plan.reminders_stopped ? 'Dừng nhắc gia hạn theo mã hồ sơ VN283/VN.' : !value ? 'Chọn lần gia hạn để ghi nhận kỳ.' : !open ? 'Dòng này không tạo nhắc hạn.' : dateIssue || (active ? 'Đang nhắc theo ngày hạn đã nhập.' : 'Chưa nhắc: kiểm tra tình trạng văn bằng, kết quả gia hạn kỳ trước, ngày hạn và căn cứ.');
  }
  renderPendingConfirmations(draft, plan);
  clear(target);
  if (plan.reminders_stopped) target.append(el('p', 'Dừng nhắc gia hạn theo mã hồ sơ VN283/VN.', 'hintline'));
  target.append(el('p', plan.label, 'hintline'));
  if (!plan.applies) return;
  target.append(el('p', 'Thời hạn tối đa nếu gia hạn đủ 2 lần: ' + (fmt(plan.dates.maximum) || 'Chưa tính được'), 'hintline'));
  if (plan.renewal_window && !plan.reminders_stopped) {
    const { opens, graceEnds } = plan.renewal_window;
    target.append(el('p', 'Mở kỳ nộp yêu cầu: ' + fmt(opens) + ' · Mốc cuối nộp muộn: ' + fmt(graceEnds), 'hintline'));
  }
  const tasks = el('div');
  tasks.id = 'automaticRenewalTasks';
  for (const task of plan.tasks) tasks.append(el('p', task.label + ': ' + fmt(task.date), 'hintline'));
  target.append(tasks);
}

function renderPendingConfirmations(draft, plan) {
  const panel = $('pendingConfirmation'), items = $('pendingConfirmationItems');
  const tasks = [...draft.deadlines, ...Array.from($('tasks').children, readTaskRow)]
    .filter(task => !RenewalRules.isSourceOnlyTask(task) && RenewalRules.needsDeadlineConfirmation(task));
  const count = tasks.length + Number(plan.needs_confirmation);
  panel.hidden = count === 0;
  $('pendingConfirmationCount').textContent = 'Cần xác nhận (' + count + ')';
  $('pendingConfirmationDeadline').hidden = Boolean(editing?.next_date);
  clear(items);
  const add = (label, action) => {
    const item = el('li'), button = el('button', label, 'btn');
    button.type = 'button';
    button.addEventListener('click', action);
    item.append(button); items.append(item);
  };
  if (plan.needs_confirmation) add(plan.label, () => {
    const field = ({
      missing_date: 'k_ngaynop',
      invalid_grant_date: draft.ngaynop > meta.today ? 'k_ngaynop' : 'k_ngaycap',
      unknown_grant: 'caseStatus',
      inconsistent: 'k_ketqua_gh2'
    })[plan.state] || 'k_ketqua_gh' + (plan.stage || 1);
    const input = $(field);
    input.scrollIntoView({ block: 'center' });
    input.focus({ preventScroll: true });
  });
  for (const task of tasks) {
    const label = task.kind === 'renewal' && !task.stage ? 'Chọn lần gia hạn' : task.label || 'Công việc chưa có tên';
    add(label, () => openTask(task, task.kind === 'renewal' && !task.stage ? 'stage' : 'status'));
  }
}

function readTaskRow(row) {
  const task = JSON.parse(row.dataset.original);
  if (row.hidden) return task;
  for (const input of row.querySelectorAll('[data-task-key]')) task[input.dataset.taskKey] = input.value;
  return task;
}

function nextDeadlineOrder() {
  return Math.max(-1, ...[...$('tasks').children, ...$('renewalTrackingRows').children].map(n => Number(n.dataset.order))) + 1;
}

function readRenewalTrackingRow(row) {
  const d = JSON.parse(row.dataset.original);
  for (const input of row.querySelectorAll('[data-renewal-key]')) d[input.dataset.renewalKey] = input.value === input._initialValue ? input._sourceValue : input.value;
  if (!['stage', 'application_number', 'filed_on', 'date', 'status', 'raw_date', 'basis', 'note'].some(key => d[key]?.trim())) return [];
  d.label = 'Gia hạn lần ' + d.stage;
  return [d];
}

function newDeadlineId() {
  // getRandomValues also works on the office LAN over HTTP.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function addRenewalTracking(item = {}) {
  const d = { kind: 'renewal', stage: '', label: '', application_number: '', filed_on: '', date: '', status: '', raw_date: '', basis: '', note: '', source: 'Nhập trong app', ...item, id: item.id || newDeadlineId() };
  const row = el('article', undefined, 'pform paired-form renewal-tracking-row');
  row.dataset.original = JSON.stringify(d); row.dataset.order = nextDeadlineOrder();
  for (const [key, label, type] of [
    ['stage', 'Lần gia hạn', 'select'], ['kind', 'Loại hạn', 'select'],
    ['application_number', 'Số đơn gia hạn', 'text'], ['filed_on', 'Ngày nộp', 'date'],
    ['date', 'Thời hạn gia hạn', 'date'], ['status', 'Trạng thái hạn', 'select'],
    ['raw_date', 'Ngày nguyên văn', 'textarea'], ['basis', 'Căn cứ', 'textarea'], ['note', 'Ghi chú', 'textarea']
  ]) {
    const wide = ['raw_date', 'basis', 'note'].includes(key);
    const labelNode = el('label', label, wide ? 'paired-wide-label' : ''), cell = el('div', undefined, wide ? 'paired-wide-control' : '');
    const multiline = type === 'textarea' || (type === 'text' && /[\r\n]/.test(d[key]));
    const input = el(type === 'select' ? 'select' : multiline ? 'textarea' : 'input');
    input.id = 'renewal-' + d.id + '-' + key; labelNode.htmlFor = input.id; input.dataset.renewalKey = key;
    if (type === 'select') {
      const options = key === 'stage' ? [['', '—'], ['1', 'Lần 1'], ['2', 'Lần 2']] : key === 'kind' ? [['renewal', 'Gia hạn hiệu lực']] : [...new Set([...RenewalRules.TRACKING_STATES, d.status])].map(s => [s, s || '—']);
      for (const [value, label] of options) { const option = el('option', label); option.value = value; input.append(option); }
    } else if (!multiline) input.type = type;
    input.value = d[key]; input.maxLength = key === 'note' ? 20000 : 2000;
    input._sourceValue = d[key]; input._initialValue = input.value;
    if (key === 'raw_date') { input.rows = /[\r\n]/.test(d[key]) ? 2 : 1; input.classList.add('tracking-raw-date'); }
    if (key === 'raw_date') input.title = 'Giữ nguyên cách ghi ngày trong tài liệu nguồn; nhập ngày dùng để nhắc tại ô Thời hạn gia hạn.';
    cell.append(input); row.append(labelNode, cell);
  }
  const foot = el('div', undefined, 'renewal-tracking-foot'), hint = el('span', '', 'renewal-tracking-state');
  const remove = el('button', 'Xóa dòng', 'btn danger remove-renewal-tracking'); remove.type = 'button';
  remove.addEventListener('click', () => {
    if (readRenewalTrackingRow(row).length && !confirm('Xóa dòng theo dõi gia hạn này? Kết quả tại hai khối gia hạn phía trên được giữ nguyên.')) return;
    row.remove(); renderRenewalPreview();
  });
  foot.append(hint, remove); row.append(foot); $('renewalTrackingRows').append(row);
  return row;
}

function addTask(task = {}) {
  const d = {
    label: '',
    date: '',
    status: 'Cần xác nhận',
    note: '',
    source: '',
    basis: '',
    ...task,
    id: task.id || newDeadlineId()
  };
  const box = el('article', undefined, 'task array-row maintenance-row' + (d.status === 'Theo dõi' ? ' active' : ''));
  box.dataset.original = JSON.stringify(d);
  box.dataset.order = nextDeadlineOrder();
  for (const [key, label, type] of [
      ['label', 'Công việc / lần gia hạn', 'text'],
      ['date', 'Ngày hạn', 'date'],
      ['status', 'Trạng thái', 'select'],
      ['basis', 'Căn cứ / xác nhận ngày hạn', 'textarea'],
      ['note', 'Ghi chú xử lý', 'textarea']
    ]) {
    const wide = ['label', 'basis', 'note'].includes(key),
      labelNode = el('label', label, wide ? 'maintenance-wide-label' : ''),
      cell = el('div', undefined, 'maintenance-cell' + (wide ? ' maintenance-wide-control' : ''));
    const input = el(type === 'select' ? 'select' : type === 'textarea' ? 'textarea' : 'input');
    input.id = 'task-' + d.id + '-' + key;
    labelNode.htmlFor = input.id;
    if (type === 'select') {
      for (const status of meta.deadlineStates) input.append(el('option', status));
    } else if (type !== 'textarea') input.type = type;
    input.dataset.taskKey = key;
    input.value = d[key];
    input.maxLength = key === 'note' ? 20000 : 2000;
    if (key === 'label') input.required = true;
    cell.append(input);
    box.append(labelNode, cell);
  }
  const foot = el('div', undefined, 'task-foot');
  let description = d.source ? 'Nguồn: ' + d.source : 'Công việc nhập trong app';
  if (RenewalRules.isVietnam(editing || {}) && RenewalRules.isRenewalTask(d)) description += ' · Hạn gia hạn này giữ để đối chiếu; nhắc gia hạn dùng lịch tính ở trên.';
  foot.append(el('span', description));
  const remove = el('button', 'Bỏ công việc', 'btn');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    if (confirm('Bỏ công việc này khỏi hồ sơ? Dữ liệu Excel gốc vẫn được giữ để đối chiếu.')) {
      box.remove();
      updateNoTasks();
      renderRenewalPreview();
    }
  });
  foot.append(remove);
  box.append(foot);
  $('tasks').append(box);
  updateNoTasks();
  return box;
}
async function getSource() {
  if (!sourceCache) sourceCache = await api('/kdcn/api/source');
  return sourceCache;
}
async function renderOrigin(record) {
  clear($('originInfo'));
  clear($('originCells'));
  if (!record?.source_row) {
    $('originInfo').append(el('p', 'Hồ sơ được tạo trong app, không có dòng Excel nguồn.', 'muted'));
    return;
  }
  const info = el('div', undefined, 'source-note');
  info.append(el('p', 'Nguồn: HO SO, dòng ' + record.source_row + '. Các ô gộp chỉ được kế thừa trong đúng vùng gộp.'));
  const reference = CaseReferences.project(record);
  if (reference.note) info.append(el('p', 'Mã hồ sơ: ' + reference.note));
  if (record.source_inherited?.length) info.append(el('p', 'Ô kế thừa: ' + record.source_inherited.join('; ')));
  $('originInfo').append(info);
  if (record.issues?.length) {
    const list = el('ul');
    for (const issue of record.issues) list.append(el('li', issue));
    $('originInfo').append(list);
  }
  try {
    const source = await getSource();
    if (editing?.id !== record.id) return;
    const sheet = source.sheets.find(s => s.name === 'HO SO');
    const row = sheet.rows.find(r => r.row === record.source_row);
    if (row) $('originCells').append(sourceTable(row, sheet));
  } catch (error) {
    $('originCells').textContent = error.message;
  }
}

function sourceTable(row, sheet) {
  const table = el('table', undefined, 'source-table');
  const head = el('thead'),
    hr = el('tr');
  for (const title of ['Ô / nội dung cột', 'Giá trị gốc']) hr.append(el('th', title));
  head.append(hr);
  table.append(head);
  const body = el('tbody');
  const header = sheet.rows.find(r => r.row === (sheet.name === 'TRA CUU' ? 2 : 1));
  for (const cell of row.cells) {
    const tr = el('tr');
    const title = header?.cells.find(c => c.col === cell.col)?.display || '';
    tr.append(el('td', cell.address + (title ? ' · ' + title : '')), el('td', cell.display || String(cell.value)));
    body.append(tr);
  }
  for (const note of row.notes || []) {
    const tr = el('tr');
    tr.append(el('td', 'Ghi chú ô'), el('td', note.text));
    body.append(tr);
  }
  table.append(body);
  return table;
}

async function loadRecordHistory(record) {
  if (!record || Object.hasOwn(record, 'history')) {
    renderHistory(record);
    return;
  }
  $('history').replaceChildren(el('p', 'Đang tải lịch sử…', 'muted'));
  try {
    const detail = await api('/kdcn/api/cases/' + encodeURIComponent(record.id) + '/history');
    if (editing === record) renderHistory(detail);
  } catch (error) {
    if (editing === record) $('history').replaceChildren(el('p', error.message, 'muted'));
  }
}

function renderHistory(record) {
  clear($('history'));
  const history = record?.history || [];
  if (!history.length) {
    $('history').append(el('p', 'Chưa có chỉnh sửa trong app. Lịch sử trong Excel được giữ ở dữ liệu nguồn.', 'muted'));
    return;
  }
  const labels = Object.fromEntries(meta.groups.flatMap(g => g[1].map(f => [f[0], f[1]])));
  for (const item of [...history].reverse()) {
    const block = el('div', undefined, 'history-item');
    block.append(el('strong', item.action || 'Thay đổi'), el('p', new Date(item.at).toLocaleString('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh'
    })));
    if (Array.isArray(item.fields)) block.append(el('p', item.fields.map(k => labels[k] || ({
      deadlines: 'Công việc và hạn',
      archived: 'Lưu trữ',
      reviewed: 'Đối chiếu nguồn',
      mau_nen: 'Bôi nền vàng',
      chu_do: 'Chữ đỏ',
      trangthai: 'Trạng thái'
    } [k] || k)).join(', ')));
    $('history').append(block);
  }
}

function renderCaseMarks() {
  const record = editing || draftMarks;
  for (const button of $('caseMarks').querySelectorAll('[aria-pressed]')) {
    const key = button.dataset.mark;
    const selected = record[key] === CASE_MARKS[key];
    button.setAttribute('aria-pressed', String(selected));
    button.classList.toggle(key === 'mau_nen' ? 'on-vang' : 'on-do', selected);
  }
}

async function mergeSavedRecord(result) {
  const { record, revision, today } = result;
  const index = state.cases.findIndex(item => item.id === record.id);
  if (index < 0 || state.revision + 1 !== revision || meta.today !== today) {
    await load();
    return state.cases.find(item => item.id === record.id && item.rev > record.rev) || record;
  }
  const countryChanged = record.nuoc !== state.cases[index].nuoc;
  state.cases[index] = record;
  state.revision = revision;
  if (countryChanged) updateCountries(true);
  renderSummary(true);
  apply(false, record);
  return record;
}

async function changeCaseMarks(action) {
  if (saving) return;
  const current = editing || draftMarks;
  const patch = action === 'clear'
    ? Object.fromEntries(Object.keys(CASE_MARKS).filter(key => current[key]).map(key => [key, '']))
    : { [action]: current[action] === CASE_MARKS[action] ? '' : CASE_MARKS[action] };
  if (!Object.keys(patch).length) return;
  if (!editing) {
    for (const [key, value] of Object.entries(patch)) {
      if (value) draftMarks[key] = value;
      else delete draftMarks[key];
    }
    renderCaseMarks();
    return;
  }
  saving = true;
  $('caseMarks').disabled = true;
  $('save').disabled = true;
  try {
    const id = editing.id;
    const result = await api('/kdcn/api/cases/' + id, {
      method: 'PUT',
      body: JSON.stringify({ revision: formRevision, record: patch })
    });
    editing = await mergeSavedRecord(result);
    formRevision = state.revision;
    renderCaseMarks();
    void loadRecordHistory(editing);
    $('markHint').textContent = 'Đã lưu đánh dấu màu.';
  } catch (error) {
    $('markHint').textContent = 'Không lưu được đánh dấu. ' + error.message;
  } finally {
    $('caseMarks').disabled = false;
    $('save').disabled = false;
    saving = false;
  }
}

async function save(event) {
  event.preventDefault();
  if (saving) return;
  $('formError').hidden = true;
  if (!$('caseForm').checkValidity()) {
    const invalid = $('caseForm').querySelector(':invalid');
    let parent = invalid.closest('details');
    while (parent) { parent.open = true; parent = parent.parentElement?.closest('details'); }
    const label = document.querySelector('label[for="' + CSS.escape(invalid.id) + '"]')?.textContent || 'thông tin bắt buộc';
    showError('formError', Error('Kiểm tra trường ' + label + ' trước khi lưu.'));
    invalid.scrollIntoView({
      block: 'center'
    });
    invalid.focus({ preventScroll: true });
    invalid.reportValidity();
    return;
  }
  saving = true;
  const controls = [...$('panel').querySelectorAll('button,input,select,textarea')];
  const disabled = controls.map(control => control.disabled);
  controls.forEach(control => { control.disabled = true; });
  $('save').textContent = 'Đang lưu...';
  try {
    const form = getForm();
    const previous = editing ? JSON.parse(baseline) : {};
    const record = Object.fromEntries(Object.entries(form).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(previous[key])));
    if (!editing || Object.keys(record).length) {
      const result = await api(editing ? '/kdcn/api/cases/' + editing.id : '/kdcn/api/cases', {
        method: editing ? 'PUT' : 'POST',
        body: JSON.stringify({ revision: formRevision, record })
      });
      if (editing) editing = await mergeSavedRecord(result);
      else {
        state = result;
        editing = state.cases.at(-1);
        renderSummary();
        updateCountries();
        apply();
      }
      formRevision = state.revision;
      baseline = JSON.stringify(getForm());
    }
    if (!await CaseAttachments.persist(editing.id)) {
      renderCaseHeading(editing);
      void loadRecordHistory(editing);
      $('markHint').textContent = 'Đánh dấu được lưu ngay khi bấm.';
      return;
    }
    CaseAttachments.close();
    $('panel').close();
    editing = null;
    scheduleWorkspaceSave();
    toast('Đã lưu hồ sơ và tạo bản sao lưu tự động.');
  } catch (error) {
    showError('formError', error);
    $('formError').scrollIntoView({
      block: 'nearest'
    });
  } finally {
    saving = false;
    controls.forEach((control, i) => { control.disabled = disabled[i]; });
    if ($('panel').open) renderRenewalPreview();
    $('save').textContent = 'Lưu';
  }
}

function download(content, name, type) {
  const url = URL.createObjectURL(new Blob([content], {
    type
  }));
  const a = el('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function exportCSV() {
  const columns = [
    ['ma_ho_so', 'Mã hồ sơ'], ...meta.groups.flatMap(g => g[1]).map(field => field[0] === 'ma' ? [field[0], 'Mã HAVIP gốc'] : field), ['trangthai', 'Trạng thái'],
    ['next_date', 'Hạn đã xác nhận gần nhất'],
    ['next_label', 'Công việc'],
    ['renewal_state', 'Tình trạng gia hạn'],
    ['renewal_maximum', 'Thời hạn tối đa 15 năm'],
    ['renewal_tracking', 'Theo dõi gia hạn (JSON)'],
    ['pending_count', 'Số hạn cần xác nhận'],
    ['source_row', 'Dòng nguồn HO SO']
  ];
  const cell = v => {
    let s = String(v ?? '');
    if (/^[\s\u0000-\u001f]*[=+@-]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const rows = [columns.map(c => cell(c[1])).join(','), ...filtered.map(c => columns.map(([k]) => cell(c[k])).join(','))];
  download('\uFEFF' + rows.join('\r\n') + '\r\n', 'Havip-KDCN-' + meta.today + '.csv', 'text/csv;charset=utf-8');
  toast('Đã xuất ' + filtered.length + ' hồ sơ theo bộ lọc hiện tại.');
}
$('caseForm').addEventListener('input', renderRenewalPreview);
$('caseForm').addEventListener('change', renderRenewalPreview);
async function backup() {
  try {
    const b = await api('/kdcn/api/backup');
    download(JSON.stringify(b), 'Havip-KDCN-Backup-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json', 'application/json');
    toast('Đã tải bản sao lưu dữ liệu.');
  } catch (error) {
    showError('loadError', error);
  }
}
async function restore(event) {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    if (file.size > 64 * 1024 * 1024) throw Error('Bản sao lưu vượt 64 MB.');
    const backup = JSON.parse(await file.text());
    if (backup.format !== 'havip-kdcn-backup-v1' || backup.state?.appId !== meta.appId || backup.state?.source_hash !== state.source_hash) throw Error('Tệp không phải bản sao lưu của bộ dữ liệu KDCN này.');
    if (!confirm('Phục hồi ' + backup.state.cases.length + ' hồ sơ từ bản sao lưu? Dữ liệu hiện tại sẽ được sao lưu tự động trước khi thay thế.')) return;
    state = await api('/kdcn/api/restore', {
      method: 'POST',
      body: JSON.stringify({
        revision: state.revision,
        backup
      })
    });
    renderSummary();
    updateCountries();
    apply();
    toast('Đã phục hồi dữ liệu.');
  } catch (error) {
    showError('loadError', error);
  }
}
async function openSource() {
  try {
    const source = await getSource();
    clear($('sourceSheet'));
    for (const s of source.sheets) $('sourceSheet').append(el('option', s.name));
    $('sourceSheet').value = 'HO SO';
    $('sourceSearch').value = '';
    renderSource();
    $('sourceDialog').showModal();
  } catch (error) {
    showError('loadError', error);
  }
}

function renderSource() {
  const sheet = sourceCache.sheets.find(s => s.name === $('sourceSheet').value);
  const needle = norm($('sourceSearch').value.trim());
  const rows = sheet.rows.filter(r => !needle || norm(r.cells.map(c => c.display || c.value).join(' ') + ' ' + r.notes.map(n => n.text).join(' ')).includes(needle));
  clear($('sourceContent'));
  $('sourceCount').textContent = rows.length + ' dòng; hiển thị tối đa 100 dòng';
  if (sheet.name === 'THOI HAN') $('sourceContent').append(el('p', 'Sheet này ghi quy tắc từ năm 2007, chỉ được lưu để đối chiếu nguồn.', 'source-note'));
  for (const row of rows.slice(0, 100)) {
    const box = el('section', undefined, 'source-row');
    box.append(el('h3', 'Dòng ' + row.row));
    const dl = el('dl');
    for (const cell of row.cells) {
      dl.append(el('dt', cell.address), el('dd', cell.display || String(cell.value)));
    }
    for (const note of row.notes) dl.append(el('dt', 'Ghi chú'), el('dd', note.text));
    box.append(dl);
    $('sourceContent').append(box);
  }
}
document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => {
  view = b.dataset.view;
  apply(true);
}));
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    searchTimer = undefined;
    apply(true);
  }, 180);
});
for (const id of ['fTT', 'fNuoc']) $(id).addEventListener('change', () => apply(true));
$('reset').addEventListener('click', () => {
  $('search').value = '';
  $('fTT').value = '';
  $('fNuoc').value = '';
  COLF.clear();
  view = 'all';
  apply(true);
});
$('btnRefresh').addEventListener('click', load);
$('btnAdd').addEventListener('click', () => {
  if (state) openRecord();
});
$('btnClose').addEventListener('click', closeEditor);
$('cancel').addEventListener('click', closeEditor);
$('panel').addEventListener('cancel', e => {
  e.preventDefault();
  closeEditor();
});
$('caseForm').addEventListener('submit', save);
$('caseMarks').addEventListener('click', event => {
  const button = event.target.closest('button[data-mark]');
  if (button) changeCaseMarks(button.dataset.mark);
});
$('addTask').addEventListener('click', () => {
  addTask();
  renderRenewalPreview();
  $('tasks').lastElementChild.scrollIntoView({
    block: 'center'
  });
});
$('btnCsv').addEventListener('click', () => {
  if (meta && state) exportCSV();
});
$('backup').addEventListener('click', backup);
$('restore').addEventListener('change', restore);
$('restoreButton').addEventListener('click', () => $('restore').click());
$('source').addEventListener('click', openSource);
$('closeSource').addEventListener('click', () => $('sourceDialog').close());
$('sourceSheet').addEventListener('change', renderSource);
$('sourceSearch').addEventListener('input', renderSource);
window.addEventListener('beforeunload', event => {
  if ($('panel').open && dirty()) {
    event.preventDefault();
    event.returnValue = '';
  }
});

'use strict';
const DesignPdfFields = (() => {
  const fold = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
  const prefix = /^\s*(?:\(\d{1,3}\)\s*|\d{1,2}[.)]\s+|[①-⑳]\s*)/;
  const labels = [
    ['ma', 'Mã hồ sơ', 'ma ho so|ma tham chieu|our ref(?:erence)?\\.?|file reference'],
    ['ten', 'Tên kiểu dáng', 'ten kieu dang(?: cong nghiep)?|(?:industrial )?design (?:name|title)|title of (?:the )?(?:industrial )?design'],
    ['sodon', 'Số đơn', 'so don(?: dang ky)?(?: kieu dang(?: cong nghiep)?)?|don (?:dang ky kieu dang(?: cong nghiep)? )?so|application (?:number|no\\.?)|apl\\.?\\s*no\\.?'],
    ['ngaynop', 'Ngày nộp đơn', 'ngay nop don|filing date|date of filing'],
    ['chudon', 'Người nộp đơn', 'nguoi nop don|chu don|applicant(?: name)?|name of applicant'],
    ['diachi', 'Địa chỉ người nộp đơn', 'dia chi (?:nguoi nop don|chu don)|address of applicant|applicant(?:[’\']s)? address'],
    ['locarno', 'Phân loại Locarno', 'phan loai(?: quoc te)?(?: (?:kieu dang(?: cong nghiep)?|theo (?:thoa uoc )?locarno|locarno|locano))?|international (?:industrial )?design classification|(?:locarno|locano)(?: (?:class(?:ification)?))?'],
    ['phuongan', 'Số phương án', 'so phuong an(?: kieu dang)?|number of (?:designs|variants)'],
    ['soanh', 'Số ảnh', 'so anh(?: chup)?(?:\\s*[/,]\\s*ban ve)?|number of (?:images|views)'],
    ['sobang', 'Số bằng', 'so bang(?: doc quyen)?|bang doc quyen kieu dang cong nghiep so|registration number|registration no\\.?'],
    ['ngaycap', 'Ngày cấp bằng', 'ngay cap(?: bang| van bang)?|grant date|registration date'],
    ['ngay_cnd', 'Ngày chấp nhận đơn', 'ngay chap nhan don(?: hop le)?'],
    ['ngay_congbo', 'Ngày công bố', 'ngay cong bo(?: don)?|publication date']
  ].map(([key, label, pattern]) => ({ key, label, re: new RegExp('^(?:' + pattern + ')(?:\\s*\\([^)]*\\))?(?:\\s*[:：/]\\s*|(?=\\s*(?:$|\\d)))') }));
  const byKey = new Map(labels.map(field => [field.key, field]));
  const dateKeys = new Set(['ngaynop', 'ngaycap', 'ngay_cnd', 'ngay_congbo']);
  const boundary = /^(?:nguoi nop don|chu don|applicant|tac gia|inventor|designer|dai dien|representative|ten day du|ho va ten|dia chi|address|dien thoai|telephone|email|quoc tich|nationality|nguon goc|phan loai|so don|ngay nop|ngay cap|ngay cong bo|ngay chap nhan|so bang|ten kieu dang|so phuong an|so anh|chu ky|signature|trang \d|page \d|yeu cau|tai lieu|kem theo|phi|to khai|kinh gui)\b/i;
  const numbers = /(?:^|[^\w/])([123]\s*[-–—]\s*\d{4}\s*[-–—]\s*\d{4,7}|(?:KH|LA|MM)\/[A-Z]+\/?\d{4}\/\d{3,8}|PCT\/[A-Z]{2}\d{4}\/\d{4,8})(?=$|[^\w/])/gi;
  const numberKey = value => value.replace(/[–—−]/g, '-').replace(/\s+/g, '').toUpperCase();
  const reference = /^\d+(?:[-.]\d+)*(?:\/\d+(?:[-.]\d+)*)?\s*\/\s*[A-Z]{2}\d+\s*\/\s*[A-Z]{2}$/i;
  const stamp = /^(?:dau nhan don|receiving stamp)\b/;
  const stampEnd = /^(?:nguon goc don|don tach|divisional application|industrial design resulting|title of industrial design|ten kieu dang|nguoi nop don|applicant\b)/;
  const stampOffice = /^(?:cuc so huu tri tue|national office of intellectual property)\s*[/：:]?$/;
  const stampNumber = /^(?:so don\s*[/：:]|apl\.?\s*no\.?\b)/;
  const vietnameseStamp = /^(?:ngay\s*[/：:]|cuc so huu tri tue\b)/;
  const continuation = {
    sodon: /^(?:apl\.?\s*no\.?|application (?:number|no\.?))\s*[:：]?\s*$/,
    ngaynop: /^(?:date|filing date|date of filing)\s*[:：]?\s*$/
  };

  function date(value, vietnamese) {
    let match = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(value);
    let year, month, day;
    if (match) {
      [, year, month, day] = match;
    } else {
      match = /\b(\d{1,2})\s*(?:[/.\-]|thang)\s*(\d{1,2})\s*(?:[/.\-]|nam)\s*(\d{4})\b/.exec(fold(value));
      if (!match) return '';
      [, day, month, year] = match;
      if (!vietnamese && +day <= 12 && +month <= 12 && +day !== +month) return '';
      if (!vietnamese && +month > 12 && +day <= 12) [day, month] = [month, day];
    }
    const iso = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
    const parsed = new Date(iso + 'T00:00:00Z');
    return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === iso ? iso : '';
  }

  function fieldValue(key, value, vietnamese) {
    if (key === 'ma') return reference.test(value) ? numberKey(value) : '';
    if (dateKeys.has(key)) return date(value, vietnamese);
    if (key === 'sobang') return /^(?:3[-–—]\d{4,9}(?:-\d{3})?|\d{3,9})$/.test(value) ? numberKey(value) : '';
    if (key === 'locarno') {
      const classes = value.replace(/^(?:cl\.|class(?:es)?|nhóm)\s*/i, '').trim();
      return /^\d{1,2}\s*[-.–—]\s*\d{2}(?:\s*[,;]\s*\d{1,2}\s*[-.–—]\s*\d{2})*$/.test(classes)
        ? classes.replace(/\s*[-.–—]\s*/g, '-').replace(/\s*([,;])\s*/g, '$1 ') : '';
    }
    if (key === 'phuongan' || key === 'soanh') return /^(\d{1,4})(?:\s+(?:phuong an|anh|ban ve|variants?|images?|views?))?$/.exec(fold(value))?.[1] || '';
    return /\p{L}/u.test(value) && value.length <= 1800 && !/^\[.*\]$/.test(value) ? value : '';
  }

  function parse(pages) {
    const found = new Map(labels.map(field => [field.key, new Map()]));
    for (const page of pages) {
      const source = page.lines.map(line => line.normalize('NFC').replace(/\s+/g, ' ').trim()).filter(Boolean);
      const lines = source.map(line => line.replace(prefix, ''));
      let section = '';
      let stampLine = -Infinity;
      let stampIsVietnamese = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i], low = fold(line);
        if (stamp.test(low)) {
          stampLine = i;
          stampIsVietnamese = /^dau nhan don\b/.test(low);
        } else if (stampOffice.test(low) &&
            lines.slice(i + 1, i + 9).some(candidate => stampNumber.test(fold(candidate)))) {
          // The stamp overlay can follow unrelated sections in PDF text order.
          stampLine = i;
          stampIsVietnamese ||= vietnameseStamp.test(low);
        }
        else if (stampEnd.test(low.replace(/^[☐☒✓]\s*/, ''))) stampLine = -Infinity;
        if (/^(?:yeu cau huong quyen uu tien|quyen uu tien|claim(?:ed)? priority|priority claim)\b/.test(low)) section = 'priority';
        else if (byKey.get('chudon').re.test(low)) section = 'applicant';
        else if (/^(?:tac gia|inventor|designer|dai dien|representative|tai lieu|phi|chu ky)\b/.test(low)) section = '';

        const candidates = labels.map(field => [field, field.re.exec(low)]);
        const inid = /^\((21|22|51)\)/.exec(source[i])?.[1];
        const codedField = byKey.get({ '21': 'sodon', '22': 'ngaynop', '51': 'locarno' }[inid]);
        if (codedField && !codedField.re.test(low)) candidates.push([codedField, ['']]);
        if (reference.test(line)) candidates.push([byKey.get('ma'), ['']]);
        const stampDate = i - stampLine <= 16 && i > stampLine
          ? /^(?:date\b\s*[:：]?\s*|ngay\s*[/：:]\s*(?:date\b\s*[:：]?\s*)?)/.exec(low) : null;
        if (stampDate && vietnameseStamp.test(low)) stampIsVietnamese = true;
        if (stampDate) candidates.push([byKey.get('ngaynop'), stampDate, stampIsVietnamese]);
        if (section === 'applicant') {
          candidates.push([byKey.get('chudon'), /^(?:ten day du|ho va ten|name)\s*[:：]\s*/.exec(low)]);
          candidates.push([byKey.get('diachi'), /^(?:dia chi|address)\s*[:：]\s*/.exec(low)]);
        }
        for (const [field, match, localDate] of candidates) {
          if (!match || section === 'priority') continue;
          let inline = line.slice(match[0].length).trim();
          // D03 prints a superscript footnote after the classification label.
          if (field.key === 'locarno' && /^\d{1,2}$/.test(inline) && /^[\d]{1,2}\s*[-.–—]\s*\d{2}/.test(lines[i + 1] || '')) inline = '';
          // A bare applicant heading introduces a section rather than a name.
          if (field.key === 'chudon' && section === 'applicant' && !inline && !/[:：]$/.test(line)) continue;
          let nextIndex = i + 1;
          if (continuation[field.key]?.test(fold(lines[nextIndex] || ''))) nextIndex++;
          const next = lines[nextIndex] || '';
          const nextValue = field.key === 'ngaynop' && stampDate
            ? next.replace(/^date\b\s*[:：]?\s*/i, '') : next;
          const value = inline || (!boundary.test(fold(nextValue)) && !labels.some(label => label.re.test(fold(nextValue))) ? nextValue : '');
          const values = field.key === 'sodon'
            ? [...value.matchAll(numbers)].map(match => numberKey(match[1]))
            : [fieldValue(field.key, value, localDate ?? (inid === '22' || /^ngay\b/.test(low)))].filter(Boolean);
          const options = found.get(field.key);
          for (const parsed of values) {
            if (!options.has(fold(parsed))) {
              const excerpt = source.slice(i, inline ? i + 1 : nextIndex + 1).join('\n');
              options.set(fold(parsed), { value: parsed, page: page.page, excerpt, ocr: Boolean(page.ocr) });
            }
          }
        }
      }
    }
    return labels.flatMap(({ key, label }) => {
      const options = [...found.get(key).values()];
      return options.length ? [{ key, label, options }] : [];
    });
  }

  function conflicts(fields, caseNumber) {
    const numbers = fields.find(field => field.key === 'sodon')?.options || [];
    return numbers.length > 1 || numbers.some(({ value }) => /^(?:[12]-|PCT\/)/i.test(value) ||
      (caseNumber.trim() && numberKey(value) !== numberKey(caseNumber)));
  }

  return { parse, conflicts };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = DesignPdfFields;

'use strict';
const DesignPdfReader = (() => {
  const base = '/kdcn/documents/vendor/';
  const pageLimit = 5;
  let ocrScript;

  function loadOcr() {
    if (!ocrScript) {
      ocrScript = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = base + 'ocr/tesseract.min.js';
        script.onload = () => resolve(globalThis.Tesseract);
        script.onerror = () => reject(Error('Không tải được bộ nhận dạng ảnh.'));
        document.head.append(script);
      }).catch(error => { ocrScript = null; throw error; });
    }
    return ocrScript;
  }

  function textLines(items) {
    const lines = [];
    let line = '';
    for (const item of items) {
      line += item.str ? item.str + ' ' : '';
      if (item.hasEOL) {
        if (line.trim()) lines.push(line.trim());
        line = '';
      }
    }
    if (line.trim()) lines.push(line.trim());
    return lines;
  }

  async function pageCanvas(page) {
    const size = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(2.2, 2200 / size.width, 3000 / size.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    return canvas;
  }

  async function read(file, { start = 1, forceOcr = false, signal, progress }) {
    let loading, worker;
    const dispose = () => {
      const resources = [];
      if (loading) { resources.push(loading.destroy()); loading = null; }
      if (worker) { resources.push(worker.terminate()); worker = null; }
      return Promise.allSettled(resources);
    };
    signal.addEventListener('abort', dispose, { once: true });
    try {
      const pdf = await import('/kdcn/documents/vendor/pdf/pdf.mjs');
      const data = new Uint8Array(await file.arrayBuffer());
      signal.throwIfAborted();
      pdf.GlobalWorkerOptions.workerSrc = base + 'pdf/pdf.worker.mjs';
      loading = pdf.getDocument({
        data, enableXfa: false, isEvalSupported: false, disableFontFace: true, maxImageSize: 40_000_000,
        cMapUrl: base + 'pdf/cmaps/', cMapPacked: true,
        standardFontDataUrl: base + 'pdf/standard_fonts/', wasmUrl: base + 'pdf/wasm/'
      });
      const document = await loading.promise;
      const end = Math.min(document.numPages, start + pageLimit - 1);
      const pages = [];
      for (let n = start; n <= end; n++) {
        signal.throwIfAborted();
        progress('Đang đọc trang ' + n + '/' + end + '…');
        const page = await document.getPage(n);
        const text = await page.getTextContent();
        let lines = textLines(text.items);
        const ocr = forceOcr || lines.join('').length < 35;
        if (ocr) {
          progress('Đang nhận dạng ảnh ở trang ' + n + '/' + end + '…');
          if (!worker) {
            const library = await loadOcr();
            signal.throwIfAborted();
            worker = await library.createWorker('vie+eng', 1, {
              workerPath: base + 'ocr/worker.min.js',
              corePath: base + 'ocr/core/tesseract-core-lstm.wasm.js',
              langPath: base + 'ocr/tessdata',
              gzip: false, workerBlobURL: false, cacheMethod: 'none'
            });
          }
          signal.throwIfAborted();
          const canvas = await pageCanvas(page);
          signal.throwIfAborted();
          const result = await worker.recognize(canvas);
          lines = result.data.text.split(/\r?\n/);
        }
        pages.push({ page: n, lines, ocr });
      }
      return { pages, start, end, total: document.numPages, forceOcr };
    } catch (error) {
      if (error.name === 'PasswordException') throw Error('PDF có mật khẩu. Dùng bản đã mở khóa để đọc.');
      throw error;
    } finally {
      signal.removeEventListener('abort', dispose);
      await dispose();
    }
  }

  return { read, pageLimit };
})();

'use strict';
const CaseAttachments = (() => {
  const MAX_FILE = 25 * 1024 * 1024;
  const MAX_TOTAL = 250 * 1024 * 1024;
  const types = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };
  const section = $('caseDocuments');
  const input = $('docFiles');
  let session;

  const endpoint = id => '/kdcn/api/cases/' + encodeURIComponent(id) + '/documents';
  const extension = name => name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  const sizeLabel = size => size >= 1024 * 1024
    ? (size / (1024 * 1024)).toLocaleString('vi-VN', { maximumFractionDigits: 1 }) + ' MB'
    : Math.max(1, Math.round(size / 1024)) + ' KB';

  function status(current, text, error = false) {
    if (current !== session) return;
    $('docStatus').textContent = text;
    $('docStatus').classList.toggle('doc-error', error);
  }

  function button(label, action, doc) {
    const control = el('button', label, 'btn');
    control.type = 'button';
    control.setAttribute('aria-label', label + ' ' + doc.name);
    control.addEventListener('click', action);
    return control;
  }

  function render() {
    const list = $('docList');
    clear(list);
    if (!session) return;
    const current = session;
    for (const doc of [...current.saved, ...current.queued]) {
      const row = el('li', undefined, 'doc-file');
      const detail = el('div', undefined, 'doc-file-detail');
      detail.append(el('span', doc.name, 'doc-file-name'), el('small', sizeLabel(doc.size) + ' · ' + (doc.id ? 'Đã lưu' : 'Chờ lưu'), 'muted'));
      const actions = el('div', undefined, 'doc-actions');
      if (extension(doc.name) === 'pdf') {
        const reading = current.reading;
        const read = reading?.doc === doc
          ? button('Dừng đọc', () => cancelRead(current), doc)
          : button('Đọc thông tin', () => readPdf(current, doc), doc);
        read.disabled = Boolean(reading && reading.doc !== doc);
        actions.append(read);
      }
      if (Object.hasOwn(types, extension(doc.name))) actions.append(button('Xem', () => viewFile(current, doc), doc));
      if (doc.id) actions.append(button('Tải về', () => downloadFile(current, doc), doc));
      actions.append(button('Gỡ', () => remove(current, doc), doc));
      row.append(detail, actions);
      list.append(row);
    }
  }

  function open(record) {
    const current = { id: record?.id, saved: [], queued: [] };
    session = current;
    input.value = '';
    clear($('docReview'));
    render();
    status(current, '');
    current.ready = current.id ? api(endpoint(current.id)).then(docs => {
      current.saved = docs;
      if (session === current) render();
    }).catch(error => status(current, 'Chưa tải được danh sách tệp. ' + error.message, true)) : Promise.resolve();
  }

  function close() {
    session?.reading?.controller.abort();
    session = null;
    input.value = '';
    clear($('docList'));
    clear($('docReview'));
    $('docStatus').textContent = '';
  }

  function choose(files) {
    const current = session;
    if (!current || saving) return;
    const problems = [];
    let total = [...current.saved, ...current.queued].reduce((sum, doc) => sum + doc.size, 0);
    for (const file of files) {
      if (!/\.(pdf|docx|png|jpe?g)$/i.test(file.name) || !file.size || file.size > MAX_FILE) {
        problems.push(file.name + ' · Chọn PDF, DOCX, JPG hoặc PNG có nội dung, tối đa 25 MB/tệp.');
      } else if (current.saved.length + current.queued.length >= 50 || total + file.size > MAX_TOTAL) {
        problems.push('Mỗi hồ sơ tối đa 50 tệp và tổng dung lượng 250 MB.');
        break;
      } else {
        current.queued.push({ file, name: file.name, size: file.size });
        total += file.size;
      }
    }
    render();
    status(current, problems.join('\n') || (current.queued.length ? 'Bấm Lưu để ghi các tệp đang chờ.' : ''), problems.length > 0);
  }

  async function blob(current, doc) {
    if (doc.file) return doc.file;
    const result = await fetch(endpoint(current.id) + '/' + doc.id, { headers: { 'X-KDCN-Token': meta.token } });
    if (!result.ok) throw Error((await result.json()).error || 'Chưa tải được tệp.');
    return result.blob();
  }

  function cancelRead(current) {
    current.reading?.controller.abort();
    current.reading = null;
    render();
    status(current, 'Đã dừng đọc PDF.');
  }

  async function readPdf(current, doc, start = 1, forceOcr = false) {
    if (saving || current !== session || current.reading) return;
    const job = { doc, controller: new AbortController() };
    const active = () => current === session && current.reading === job;
    current.reading = job;
    current.review = null;
    clear($('docReview'));
    render();
    status(current, 'Đang mở ' + doc.name + '…');
    try {
      const result = await DesignPdfReader.read(await blob(current, doc), {
        start, forceOcr, signal: job.controller.signal,
        progress: message => { if (active()) status(current, message); }
      });
      if (!active()) return;
      const fields = DesignPdfFields.parse(result.pages);
      current.review = { ...result, doc, fields };
      renderReview(current);
      status(current, fields.length ? '' : 'Chưa tìm thấy trường có thể điền ở các trang đã đọc.', !fields.length);
    } catch (error) {
      if (active()) status(current, 'Chưa đọc được PDF. ' + error.message, true);
    } finally {
      if (active()) {
        current.reading = null;
        render();
      }
    }
  }

  function pdfFieldTarget(field) {
    const target = $('k_' + field.key);
    if (!target || target.disabled || field.options.length !== 1 || target.value.trim() === field.options[0].value) return null;
    if (field.key === 'ma') {
      const reference = CaseReferences.parse(field.options[0].value);
      const country = CaseReferences.countryCode($('k_nuoc').value);
      if (!reference || (country && country !== reference.country)) return null;
    }
    return target;
  }

  function renderReview(current) {
    const panel = $('docReview');
    clear(panel);
    const review = current.review;
    if (!review) return;
    const { doc, fields, start, end, total, pages } = review;
    const conflict = DesignPdfFields.conflicts(fields, '');
    const differentNumber = !conflict && DesignPdfFields.conflicts(fields, $('k_sodon').value);
    panel.append(el('h3', 'Đối chiếu thông tin từ PDF'),
      el('p', doc.name + ' · Trang ' + (start === end ? start : start + '–' + end) + '/' + total, 'hintline'));
    if (conflict) panel.append(el('p', 'PDF có nhiều số đơn hoặc số đơn ngoài phạm vi KDCN. Kiểm tra lại tệp.', 'doc-review-error'));
    if (differentNumber) panel.append(el('p', 'Số đơn trong PDF khác số đang có. Chọn mục Số đơn nếu xác nhận cần thay.', 'doc-review-error'));
    const list = el('div', undefined, 'doc-review-fields');
    for (const field of fields) {
      const target = $('k_' + field.key);
      const available = pdfFieldTarget(field);
      const entry = el('div', undefined, 'doc-review-field');
      const label = el('label');
      const checkbox = el('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.pdfKey = field.key;
      checkbox.disabled = !available || conflict;
      checkbox.checked = !checkbox.disabled && !(differentNumber && field.key === 'sodon');
      label.append(checkbox, el('strong', field.label));
      if (target?.value.trim()) {
        const value = target.type === 'date' ? fmt(target.value) : target.value;
        label.append(el('small', 'Hiện tại · ' + value, 'muted'));
      }
      if (field.key === 'ma' && field.options.length === 1 && !available && target?.value.trim() !== field.options[0].value) {
        label.append(el('small', 'Cần đối chiếu quốc gia trong mã hồ sơ', 'muted'));
      }
      if (field.options.length > 1) label.append(el('small', 'Có nhiều giá trị', 'muted'));
      entry.append(label);
      for (const option of field.options) {
        const details = el('details');
        const source = 'Trang ' + option.page + (option.ocr ? ' · OCR' : '');
        details.append(el('summary', option.value + ' · ' + source), el('pre', option.excerpt));
        entry.append(details);
      }
      list.append(entry);
    }
    panel.append(list);
    const actions = el('div', undefined, 'doc-actions');
    const apply = el('button', 'Điền dữ liệu từ PDF', 'btn primary');
    apply.type = 'button';
    const syncApply = () => {
      apply.disabled = !list.querySelector('input:checked') ||
        (differentNumber && !list.querySelector('input[data-pdf-key="sodon"]:checked'));
    };
    syncApply();
    apply.addEventListener('click', () => applyFields(current));
    list.addEventListener('change', syncApply);
    if (fields.length) actions.append(apply);
    if (start > 1) actions.append(button('Đọc trang trước', () => readPdf(current, doc, Math.max(1, start - DesignPdfReader.pageLimit)), doc));
    if (end < total) actions.append(button('Đọc trang tiếp', () => readPdf(current, doc, end + 1), doc));
    if (pages.some(page => !page.ocr)) actions.append(button('Đọc lại bằng OCR', () => readPdf(current, doc, start, true), doc));
    panel.append(actions);
  }

  function applyFields(current) {
    if (saving || current !== session || !current.review) return;
    const { fields } = current.review;
    const checks = [...$('docReview').querySelectorAll('input[data-pdf-key]:checked:not(:disabled)')];
    if (DesignPdfFields.conflicts(fields, '') ||
        (DesignPdfFields.conflicts(fields, $('k_sodon').value) && !checks.some(checkbox => checkbox.dataset.pdfKey === 'sodon'))) {
      renderReview(current);
      return;
    }
    let count = 0;
    for (const checkbox of checks) {
      const field = fields.find(item => item.key === checkbox.dataset.pdfKey);
      const target = pdfFieldTarget(field);
      if (!target) continue;
      target.value = field.options[0].value;
      target.dispatchEvent(new Event('input', { bubbles: true }));
      count++;
    }
    renderReview(current);
    status(current, count ? 'Đã cập nhật ' + count + ' trường. Kiểm tra lại rồi bấm Lưu.' : 'Các trường đã chọn đã khớp dữ liệu từ PDF.');
  }

  async function viewFile(current, doc) {
    if (saving) return;
    const tab = window.open('about:blank', '_blank');
    if (!tab) return status(current, 'Trình duyệt đã chặn cửa sổ xem tệp.', true);
    tab.opener = null;
    try {
      const file = await blob(current, doc);
      const url = URL.createObjectURL(file.slice(0, file.size, types[extension(doc.name)]));
      if (!tab.closed) tab.location.replace(url);
      setTimeout(() => URL.revokeObjectURL(url), 120000);
    } catch (error) {
      tab.close();
      status(current, error.message, true);
    }
  }

  async function downloadFile(current, doc) {
    if (saving) return;
    try {
      const file = await blob(current, doc);
      download(file, doc.name, file.type);
    } catch (error) {
      status(current, error.message, true);
    }
  }

  async function remove(current, doc) {
    if (saving) return;
    if (doc.id && !confirm('Gỡ tệp “' + doc.name + '” khỏi hồ sơ?')) return;
    try {
      if (doc.id) {
        await api(endpoint(current.id) + '/' + doc.id, { method: 'DELETE' });
        current.saved = current.saved.filter(item => item.id !== doc.id);
      } else {
        current.queued = current.queued.filter(item => item !== doc);
      }
      if (session === current) {
        if (current.reading?.doc === doc) cancelRead(current);
        if (current.review?.doc === doc) {
          current.review = null;
          clear($('docReview'));
        }
        render();
        status(current, 'Đã gỡ tệp.');
      }
    } catch (error) {
      status(current, error.message, true);
    }
  }

  async function persist(id) {
    const current = session;
    if (!current?.queued.length) return true;
    current.id = id;
    await current.ready;
    const failures = [];
    for (const doc of current.queued) {
      status(current, 'Đang lưu ' + doc.name + '…');
      try {
        const saved = await api(endpoint(id), {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(doc.name) },
          body: doc.file
        });
        if (!current.saved.some(item => item.id === saved.id)) current.saved.push(saved);
        doc.saved = true;
      } catch (error) {
        failures.push(doc.name + ' · ' + error.message);
      }
    }
    current.queued = current.queued.filter(doc => !doc.saved);
    if (session === current) render();
    if (!failures.length) return true;
    status(current, 'Hồ sơ đã lưu. Bấm Lưu để thử lại các tệp còn chờ.\n' + failures.join('\n'), true);
    section.scrollIntoView({ block: 'nearest' });
    return false;
  }

  $('btnAttach').addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    choose(input.files);
    input.value = '';
  });
  for (const target of [section, $('btnAttach')]) {
    target.addEventListener('dragover', event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = saving ? 'none' : 'copy';
    });
    target.addEventListener('drop', event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      choose(event.dataTransfer.files);
    });
  }

  return { open, close, pending: () => Boolean(session?.queued.length), persist };
})();

'use strict';
// Retain the patent docket's table controls, with a separate KDCN preference key.
const headerRow = document.querySelector('#grid thead tr');
for (const [key, col, title, width, filterable] of COLUMNS) {
  const column = el('col');
  column.dataset.col = col;
  document.querySelector('#grid colgroup').append(column);
  const th = el('th');
  th.dataset.col = col;
  th.dataset.k = key;
  const sortButton = el('button', title, 'sortbtn');
  sortButton.type = 'button';
  sortButton.dataset.sort = key;
  sortButton.dataset.arrow = '';
  sortButton.addEventListener('click', () => {
    direction = sort === key ? -direction : 1;
    sort = key;
    apply();
  });
  th.append(sortButton);
  const secondarySort = {
    ten: ['chudon', 'người nộp đơn', 'line-applicant'],
    sodon: ['ngaynop', 'ngày nộp', 'line-filing-date'],
    sobang: ['ngaycap', 'ngày cấp', 'line-grant-date']
  }[key];
  if (secondarySort) {
    const [sortKey, label, className] = secondarySort;
    const secondaryButton = el('button', label, 'sortbtn ' + className);
    secondaryButton.type = 'button';
    secondaryButton.dataset.sort = sortKey;
    secondaryButton.addEventListener('click', () => {
      direction = sort === sortKey ? -direction : 1;
      sort = sortKey;
      apply();
    });
    th.append(secondaryButton);
  }
  if (filterable) {
    const filter = el('button', '▾', 'fnl');
    filter.type = 'button';
    filter.dataset.f = key;
    filter.title = 'Lọc cột này';
    filter.setAttribute('aria-label', 'Lọc cột ' + title);
    filter.setAttribute('aria-expanded', 'false');
    filter.addEventListener('click', () => openFilter(key, title, filter));
    th.append(filter);
  }
  headerRow.append(th);
}
centerColumnHeadings();
let storedWidths = [];
try {
  const currentWidths = localStorage.getItem('hd_kdcn_line_widths_title_stack');
  const filingWidths = localStorage.getItem('hd_kdcn_line_widths_filing_stack');
  const grantWidths = localStorage.getItem('hd_kdcn_line_widths_grant_stack');
  storedWidths = JSON.parse(currentWidths ?? filingWidths ?? grantWidths ??
    localStorage.getItem('hd_kdcn_line_widths_v1') ?? '[]');
  if (currentWidths === null && filingWidths === null && grantWidths === null && Array.isArray(storedWidths)) {
    if (storedWidths.length === 13) storedWidths.splice(6, 0, 140, 112);
    if (storedWidths.length === 15) storedWidths.splice(11, 1);
  }
} catch {}
// Merge earlier column widths so saved layouts keep the remaining columns aligned.
if (Array.isArray(storedWidths)) {
  if (storedWidths.length === 14) storedWidths.splice(7, 1);
  if (storedWidths.length === 13) storedWidths.splice(5, 1);
  if (storedWidths.length === 12) {
    const nameWidth = Number.isFinite(storedWidths[2]) ? storedWidths[2] : 310;
    const applicantWidth = Number.isFinite(storedWidths[6]) ? storedWidths[6] : 180;
    storedWidths[2] = nameWidth + applicantWidth;
    storedWidths.splice(6, 1);
  }
}
const widths = COLUMNS.map((c, i) => Number.isFinite(storedWidths?.[i]) ? Math.max(34, Math.min(1600, storedWidths[i])) : c[3]);
// Make the renamed heading readable for users with the old 52px country width.
if (widths[3] === 52) widths[3] = 88;

function applyWidths() {
  document.querySelectorAll('#grid col').forEach((c, i) => c.style.width = widths[i] + 'px');
  $('grid').style.width = widths.reduce((a, b) => a + b, 0) + 'px';
}

function saveWidths() {
  try {
    localStorage.setItem('hd_kdcn_line_widths_title_stack', JSON.stringify(widths));
  } catch {}
}
document.querySelectorAll('#grid th').forEach((th, i) => {
  const grip = el('span', undefined, 'rz');
  grip.tabIndex = 0;
  grip.role = 'separator';
  grip.setAttribute('aria-label', 'Chỉnh bề rộng cột ' + (i + 1));
  grip.setAttribute('aria-orientation', 'vertical');
  th.append(grip);
  grip.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    grip.setPointerCapture(event.pointerId);
    const start = event.clientX,
      width = widths[i];
    const move = e => {
      widths[i] = Math.max(34, Math.min(1600, width + e.clientX - start));
      applyWidths();
    };
    const finish = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', finish);
      grip.removeEventListener('pointercancel', finish);
      saveWidths();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', finish);
    grip.addEventListener('pointercancel', finish);
  });
  grip.addEventListener('keydown', event => {
    if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      widths[i] = Math.max(34, Math.min(1600, widths[i] + (event.key === 'ArrowRight' ? 10 : -10)));
      applyWidths();
      saveWidths();
    }
  });
});
applyWidths();
let filterButton = null;

function closeFilter() {
  if (filterButton) filterButton.setAttribute('aria-expanded', 'false');
  $('fdrop').hidden = true;
  filterButton = null;
}

function openFilter(key, title, button) {
  if (!state) return;
  if (filterButton === button) {
    closeFilter();
    return;
  }
  closeFilter();
  filterButton = button;
  button.setAttribute('aria-expanded', 'true');
  const popup = $('fdrop');
  clear(popup);
  popup.append(el('div', title, 'fh'));
  const options = el('div', undefined, 'filter-options');
  const values = [...new Set(state.cases.map(c => columnFilterValue(c, key)).filter(value => key !== 'nuoc' || value !== OTHER_COUNTRY))].sort((a, b) => a.localeCompare(b, 'vi', {
    numeric: true
  }));
  if (key === 'nuoc') values.push(OTHER_COUNTRY);
  const allLabel = el('label'),
    allCheck = el('input');
  allCheck.type = 'checkbox';
  allCheck.checked = !COLF.has(key);
  allCheck.id = 'filterAll';
  allLabel.append(allCheck, document.createTextNode('Chọn tất cả'));
  popup.append(allLabel);
  allCheck.addEventListener('change', () => options.querySelectorAll('input').forEach(n => n.checked = allCheck.checked));
  for (const value of values) {
    const label = el('label'),
      checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.value = value;
    checkbox.checked = !COLF.has(key) || COLF.get(key).has(value);
    label.append(checkbox, document.createTextNode(value || '(Trống)'));
    options.append(label);
  }
  popup.append(options);
  const actions = el('div', undefined, 'frow'),
    applyButton = el('button', 'Áp dụng', 'btn primary'),
    reset = el('button', 'Bỏ lọc', 'btn');
  applyButton.type = reset.type = 'button';
  applyButton.addEventListener('click', () => {
    const selected = new Set([...options.querySelectorAll('input:checked')].map(n => n.value));
    if (selected.size === values.length) COLF.delete(key);
    else COLF.set(key, selected);
    closeFilter();
    apply(true);
    button.focus();
  });
  reset.addEventListener('click', () => {
    COLF.delete(key);
    closeFilter();
    apply(true);
    button.focus();
  });
  actions.append(applyButton, reset);
  popup.append(actions);
  popup.hidden = false;
  popup.style.display = 'block';
  const rect = button.getBoundingClientRect();
  popup.style.left = Math.max(8, Math.min(rect.left, innerWidth - 280)) + 'px';
  popup.style.top = Math.min(rect.bottom + 6, innerHeight - 350) + 'px';
  options.querySelector('input')?.focus();
}
document.addEventListener('click', event => {
  if (filterButton && !$('fdrop').contains(event.target) && !event.target.closest('.fnl')) closeFilter();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && filterButton) {
    const b = filterButton;
    closeFilter();
    b.focus();
  }
});

// Case-window sizing below comes from the same patent docket reference.

const CASE_WINDOW_SIZE_KEY = 'hd_kdcn_case_window_size_v1';

function setCaseWindowSize(width, height, anchor) {
  const panel = $('panel'),
    gap = 12;
  const maxWidth = Math.max(1, innerWidth - gap * 2),
    maxHeight = Math.max(1, innerHeight - gap * 2);
  const left = anchor ? Math.max(gap, Math.min(anchor.x, innerWidth - gap - 1)) : null;
  const top = anchor ? Math.max(gap, Math.min(anchor.y, innerHeight - gap - 1)) : null;
  const availableWidth = anchor ? Math.max(1, innerWidth - left - gap) : maxWidth;
  const availableHeight = anchor ? Math.max(1, innerHeight - top - gap) : maxHeight;
  const actualWidth = Math.min(availableWidth, Math.max(Math.min(420, availableWidth), width));
  const actualHeight = Math.min(availableHeight, Math.max(Math.min(320, availableHeight), height));
  Object.assign(panel.style, {
    width: actualWidth + 'px',
    height: actualHeight + 'px',
    maxWidth: maxWidth + 'px',
    maxHeight: maxHeight + 'px',
    left: (anchor ? left : (innerWidth - actualWidth) / 2) + 'px',
    top: (anchor ? top : (innerHeight - actualHeight) / 2) + 'px',
    right: 'auto',
    bottom: 'auto',
    transform: 'none'
  });
  $('panelResize').setAttribute('aria-label', 'Đổi kích thước cửa sổ: ' + Math.round(actualWidth) + ' × ' + Math.round(actualHeight) + '. Dùng các phím mũi tên để chỉnh.');
}

function saveCaseWindowSize() {
  const box = $('panel').getBoundingClientRect();
  try {
    localStorage.setItem(CASE_WINDOW_SIZE_KEY, JSON.stringify({
      width: Math.round(box.width),
      height: Math.round(box.height)
    }));
  } catch {}
}

function restoreCaseWindowSize() {
  const box = $('panel').getBoundingClientRect();
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(CASE_WINDOW_SIZE_KEY) || 'null');
  } catch {}
  const valid = Number.isFinite(saved?.width) && Number.isFinite(saved?.height) && saved.width > 0 && saved.height > 0;
  setCaseWindowSize(valid ? saved.width : box.width, valid ? saved.height : box.height);
}
$('panelResize').addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  event.preventDefault();
  const grip = event.currentTarget,
    box = $('panel').getBoundingClientRect(),
    startX = event.clientX,
    startY = event.clientY;
  const oldSelection = document.body.style.userSelect;
  document.body.style.userSelect = 'none';
  grip.setPointerCapture(event.pointerId);
  const move = e => setCaseWindowSize(box.width + e.clientX - startX, box.height + e.clientY - startY, {
    x: box.x,
    y: box.y
  });
  const finish = () => {
    document.body.style.userSelect = oldSelection;
    grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', finish);
    grip.removeEventListener('pointercancel', finish);
    saveCaseWindowSize();
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', finish);
  grip.addEventListener('pointercancel', finish);
});
$('panelResize').addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const box = $('panel').getBoundingClientRect();
  setCaseWindowSize(box.width + (event.key === 'ArrowRight' ? 20 : event.key === 'ArrowLeft' ? -20 : 0), box.height + (event.key === 'ArrowDown' ? 20 : event.key === 'ArrowUp' ? -20 : 0), {
    x: box.x,
    y: box.y
  });
  saveCaseWindowSize();
});
window.addEventListener('resize', () => {
  if ($('panel').open) {
    const box = $('panel').getBoundingClientRect();
    setCaseWindowSize(box.width, box.height);
  }
}, {
  passive: true
});

const WORKSPACE_KEY = 'hd_kdcn_workspace_v1';
let workspaceSaveFrame = 0;

function readWorkspace() {
  try {
    return JSON.parse(localStorage.getItem(WORKSPACE_KEY));
  } catch {
    return null;
  }
}

function saveWorkspace() {
  if (!state) return;
  const wrap = $('gridWrap');
  const editor = $('panel').open && editing?.id ? {
    id: editing.id,
    top: $('panelBody').scrollTop,
    sections: [...$('panel').querySelectorAll('details[open][id]')].map(section => section.id)
  } : null;
  try {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({
      view, sort, direction,
      sortOrderVersion: SORT_ORDER_VERSION,
      search: $('search').value,
      status: $('fTT').value,
      country: $('fNuoc').value,
      filters: Object.fromEntries([...COLF].map(([key, values]) => [key, [...values]])),
      top: wrap.scrollTop,
      left: wrap.scrollLeft,
      pageTop: window.scrollY,
      editor
    }));
  } catch {}
}

function scheduleWorkspaceSave() {
  if (workspaceSaveFrame) return;
  workspaceSaveFrame = requestAnimationFrame(() => {
    workspaceSaveFrame = 0;
    saveWorkspace();
  });
}

function restoreListSettings(saved) {
  if ([...document.querySelectorAll('[data-view]')].some(button => button.dataset.view === saved.view)) view = saved.view;
  if (saved.sortOrderVersion === SORT_ORDER_VERSION && (['ngaynop', 'ngaycap', 'chudon'].includes(saved.sort) || COLUMNS.some(([key]) => key === saved.sort))) {
    sort = saved.sort;
    direction = saved.direction === -1 ? -1 : 1;
  }
  if (typeof saved.search === 'string') $('search').value = saved.search;
  for (const [id, value] of [['fTT', saved.status], ['fNuoc', saved.country]]) {
    const select = $(id);
    if ([...select.options].some(option => option.value === value)) select.value = value;
  }
  for (const [key, , , , filterable] of COLUMNS) {
    const values = saved.filters?.[key];
    if (filterable && Array.isArray(values)) COLF.set(key, new Set(values.filter(value => typeof value === 'string')));
  }
}

function restoreWorkspacePosition(saved) {
  const record = saved.editor && state.cases.find(c => c.id === saved.editor.id);
  if (record) {
    openRecord(record);
    const sections = new Set(Array.isArray(saved.editor.sections) ? saved.editor.sections : []);
    for (const section of $('panel').querySelectorAll('details[id]')) section.open = sections.has(section.id);
    $('panelBody').scrollTop = Number.isFinite(saved.editor.top) ? saved.editor.top : 0;
  }
  $('gridWrap').scrollTo(Number.isFinite(saved.left) ? saved.left : 0, Number.isFinite(saved.top) ? saved.top : 0);
  if (Number.isFinite(saved.pageTop)) window.scrollTo(0, saved.pageTop);
}

history.scrollRestoration = 'manual';
for (const target of [window, $('gridWrap'), $('panelBody')]) {
  target.addEventListener('scroll', scheduleWorkspaceSave, { passive: true });
}
$('panel').addEventListener('toggle', scheduleWorkspaceSave, true);
window.addEventListener('pagehide', saveWorkspace);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saveWorkspace();
});

load();

'use strict';
