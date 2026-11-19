'use strict';
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const RenewalRules = require('./public/ui/renewals');
const CountryRules = require('./public/ui/countries');
const APP_ID = 'havip-kdcn-v1';
const VERSION = '1.3.29';
const CASE_MARKS = { mau_nen: 'vang', chu_do: '1' };
const GROUPS = [
  ['Hồ sơ', [
    ['ten', 'Tên kiểu dáng'],
    ['ma', 'Mã HAVIP'],
    ['stt', 'STT nguồn'],
    ['makh', 'Mã khách hàng'],
    ['nuoc', 'Quốc gia'],
    ['sodon', 'Số đơn'],
    ['ngaynop', 'Ngày nộp đơn', 'date'],
    ['chudon', 'Chủ đơn'],
    ['diachi', 'Địa chỉ'],
    ['locarno', 'Phân loại Locarno'],
    ['phuongan', 'Số phương án'],
    ['soanh', 'Số ảnh'],
    ['lephi', 'Lệ phí nộp đơn']
  ]],
  ['Xử lý đơn', [
    ['duhoso', 'Ngày đủ hồ sơ', 'date'],
    ['han_cnd', 'Hạn chấp nhận đơn (nguồn)', 'date'],
    ['xnv_ht', 'Xét nghiệm viên hình thức'],
    ['ngay_cnd', 'Ngày chấp nhận đơn', 'date'],
    ['han_congbo', 'Hạn công bố (nguồn)', 'date'],
    ['ngay_congbo', 'Ngày công bố', 'date'],
    ['congbo', 'Thông tin công bố và báo cáo', 'textarea'],
    ['han_tdnd', 'Hạn thẩm định nội dung (nguồn)', 'date'],
    ['xnv_nd', 'Xét nghiệm viên nội dung'],
    ['ngay_tdnd', 'Ngày thẩm định nội dung', 'date']
  ]],
  ['Văn bằng và gia hạn', [
    ['ngaycap', 'Ngày cấp bằng', 'date'],
    ['sobang', 'Số bằng'],
    ['ketqua_gh1', 'Tình trạng gia hạn lần 1'],
    ['sodon_gh1', 'Số đơn gia hạn lần 1'],
    ['ngay_gh1', 'Ngày gia hạn lần 1', 'date'],
    ['ketqua_gh2', 'Tình trạng gia hạn lần 2'],
    ['sodon_gh2', 'Số đơn gia hạn lần 2'],
    ['ngay_gh2', 'Ngày gia hạn lần 2', 'date'],
    ['nhac_gh1', 'Ngày nhắc gia hạn lần 1 (nguồn)', 'date'],
    ['han_gh1', 'Hạn gia hạn lần 1 (nguồn)', 'date'],
    ['tinhtrang_gh1', 'Ghi chú gia hạn lần 1', 'textarea'],
    ['nhac_gh2', 'Ngày nhắc gia hạn lần 2 (nguồn)', 'date'],
    ['han_gh2', 'Hạn gia hạn lần 2 (nguồn)', 'date'],
    ['tinhtrang_gh2', 'Ghi chú gia hạn lần 2', 'textarea']
  ]],
  ['Ghi chú', [
    ['ghichu', 'Ghi chú', 'textarea'],
    ['review_note', 'Kết quả đối chiếu nguồn', 'textarea']
  ]],
];
const FIELDS = GROUPS.flatMap(g => g[1]);
const TEXT_KEYS = new Set(FIELDS.map(f => f[0]).concat('trangthai'));
const DATE_KEYS = new Set(FIELDS.filter(f => f[2] === 'date').map(f => f[0]));
const STATES = ['Chưa xác nhận', 'Đang theo dõi', 'Đã cấp bằng', 'Đang gia hạn', 'Hết hiệu lực', 'Đã kết thúc', 'Bị từ chối'];
const DEADLINE_STATES = ['Cần xác nhận', 'Theo dõi', 'Đã xử lý', 'Lịch sử', '', 'Đang mở', 'Đã kết thúc', 'Đang theo dõi'];

function fault(status, message) {
  return Object.assign(new Error(message), {
    status
  });
}

function isISO(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
}

function todayVN(now = new Date()) {
  return new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10);
}

function text(value, max = 20000) {
  if (typeof value !== 'string' || value.length > max) throw fault(400, 'Nội dung phải là chuỗi trong giới hạn ' + max + ' ký tự.');
  return value.normalize('NFC');
}

function cleanDeadline(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw fault(400, 'Công việc không hợp lệ.');
  const result = {};
  const trackingKeys = ['kind', 'stage', 'application_number', 'filed_on', 'raw_date'];
  for (const key of Object.keys(row))
    if (!['id', 'label', 'date', 'status', 'note', 'source', 'basis', ...trackingKeys].includes(key)) throw fault(400, 'Trường công việc không hợp lệ.');
  for (const key of ['label', 'date', 'status', 'note', 'source', 'basis']) result[key] = text(row[key] ?? '', key === 'note' ? 20000 : 2000);
  result.id = row.id ? text(row.id, 100) : crypto.randomUUID();
  if (!result.label.trim() || !DEADLINE_STATES.includes(result.status)) throw fault(400, 'Nhập tên và trạng thái công việc hợp lệ.');
  if (result.date && !isISO(result.date)) throw fault(400, 'Ngày công việc không hợp lệ.');
  if (trackingKeys.some(k => Object.hasOwn(row, k))) {
    if (row.kind !== 'renewal' || !['1', '2'].includes(row.stage)) throw fault(400, 'Chọn lần gia hạn 1 hoặc 2 cho dòng theo dõi.');
    for (const key of trackingKeys) result[key] = text(row[key] ?? '', 2000);
    if (result.filed_on && !isISO(result.filed_on)) throw fault(400, 'Ngày nộp gia hạn không hợp lệ.');
  }
  if (RenewalRules.isOpenStatus(result.status) && (!result.date || !result.basis.trim())) throw fault(400, 'Công việc đang mở/theo dõi cần ngày hạn và căn cứ đã kiểm tra.');
  return result;
}

function cleanRecord(input, old = {}, { fromStorage = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fault(400, 'Hồ sơ không hợp lệ.');
  const result = {
    ...Object.fromEntries([...TEXT_KEYS].map(k => [k, ''])),
    trangthai: 'Chưa xác nhận',
    reviewed: false,
    archived: false,
    deadlines: [],
    ...old
  };
  for (const [key, value] of Object.entries(input)) {
    if (TEXT_KEYS.has(key)) {
      if (!fromStorage && key === 'han_tdnd' && value !== (old[key] || '')) throw fault(400, 'Trường hạn thẩm định nội dung chỉ dùng để đối chiếu dữ liệu nguồn.');
      result[key] = text(value, key === 'ten' ? 2000 : 20000);
      if (DATE_KEYS.has(key) && value && !isISO(value)) throw fault(400, 'Ngày ở trường ' + key + ' không hợp lệ.');
    } else if (Object.hasOwn(CASE_MARKS, key)) {
      if (value !== '' && value !== CASE_MARKS[key]) throw fault(400, 'Giá trị đánh dấu màu không hợp lệ.');
      result[key] = value;
    } else if (['reviewed', 'archived'].includes(key)) {
      if (typeof value !== 'boolean') throw fault(400, 'Giá trị đánh dấu không hợp lệ.');
      result[key] = value;
    } else if (key === 'deadlines') {
      if (!Array.isArray(value) || value.length > 300) throw fault(400, 'Tối đa 300 công việc cho một hồ sơ.');
      result.deadlines = value.map(cleanDeadline);
      if (!fromStorage) {
        const previous = (old.deadlines || []).filter(RenewalRules.isSourceOnlyTask);
        const sourceOnly = result.deadlines.filter(RenewalRules.isSourceOnlyTask);
        if (!isDeepStrictEqual(previous, sourceOnly)) {
          throw fault(400, 'KDCN chỉ lưu các mục thẩm định nội dung và duy trì đã có trong dữ liệu nguồn để đối chiếu.');
        }
      }
      if (new Set(result.deadlines.map(d => d.id)).size !== result.deadlines.length) throw fault(400, 'Mã công việc bị trùng.');
    } else throw fault(400, 'Trường không được sửa: ' + key);
  }
  if (!result.ten.trim()) throw fault(400, 'Nhập tên kiểu dáng trước khi lưu.');
  if (!STATES.includes(result.trangthai)) throw fault(400, 'Trạng thái hồ sơ không hợp lệ.');
  for (const key of ['ketqua_gh1', 'ketqua_gh2']) {
    result[key] ||= 'Chưa xác nhận';
    if (!RenewalRules.STATES.includes(result[key])) throw fault(400, 'Kết quả gia hạn không hợp lệ.');
  }
  const recordWithCountry = CountryRules.withDefault(result);
  if (RenewalRules.isVietnam(recordWithCountry) && result.ketqua_gh1 !== 'Đã gia hạn' && ['Đang xử lý gia hạn', 'Đã gia hạn'].includes(result.ketqua_gh2)) throw fault(400, 'Cần xác nhận đã gia hạn lần 1 trước khi ghi nhận gia hạn lần 2.');
  const previousDeadlines = new Map((old.deadlines || []).map(row => [row.id, row]));
  for (const row of result.deadlines) {
    // Keep dates already stored under the former schedule so older backups remain readable.
    const previous = fromStorage ? row : previousDeadlines.get(row.id);
    const message = RenewalRules.trackingDateError(recordWithCountry, row, previous);
    if (message) throw fault(400, message);
  }
  return result;
}

function compute(record, today = todayVN()) {
  const pending = (record.deadlines || []).filter(RenewalRules.needsDeadlineConfirmation);
  const renewal = RenewalRules.plan(CountryRules.withDefault(record), today);
  const manual = (record.deadlines || []).filter(d => d.kind !== 'renewal' && RenewalRules.isOpenStatus(d.status) && isISO(d.date) && (!(renewal.applies || renewal.reminders_stopped) || !RenewalRules.isRenewalTask(d)));
  const renewalDeadlines = renewal.tasks.filter(task => !task.reminder);
  const active = (record.archived || RenewalRules.CLOSED_STATES.includes(record.trangthai)) ? [] : [...manual, ...renewalDeadlines].sort((a, b) => a.date.localeCompare(b.date));
  return {
    ...record,
    renewal,
    renewal_state: renewal.label,
    renewal_maximum: renewal.dates.maximum,
    renewal_tracking: JSON.stringify((record.deadlines || []).filter(d => d.kind === 'renewal')),
    active_deadlines: active,
    next_date: active[0]?.date || '',
    next_label: active[0]?.label || '',
    pending_count: pending.length + Number(renewal.needs_confirmation),
    pending_date: pending.map(d => d.date).filter(isISO).sort()[0] || '',
    has_renewal: active.some(d => /gia hạn/i.test(d.label))
  };
}

function csv(value) {
  let s = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+@-]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

function cleanLog(item, audit = false) {
  if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.at !== 'string' || !Number.isFinite(Date.parse(item.at))) throw fault(400, 'Mục nhật ký không hợp lệ.');
  const result = {
    at: text(item.at, 100),
    action: text(item.action, 500)
  };
  if (!result.action.trim()) throw fault(400, 'Nhật ký thiếu nội dung thao tác.');
  if (audit) {
    if (!Number.isSafeInteger(item.revision) || item.revision < 1) throw fault(400, 'Phiên bản nhật ký không hợp lệ.');
    result.revision = item.revision;
    result.caseId = text(item.caseId ?? '', 100);
  } else if (item.fields !== undefined) {
    if (!Array.isArray(item.fields) || item.fields.length > 100) throw fault(400, 'Danh sách trường trong nhật ký không hợp lệ.');
    result.fields = item.fields.map(k => text(k, 100));
  }
  return result;
}

function validateState(value, sourceHash, validatedCases) {
  if (!value || value.appId !== APP_ID || value.schema !== 1 || value.source_hash !== sourceHash || !Number.isSafeInteger(value.revision) || value.revision < 1 || !Array.isArray(value.cases) || value.cases.length > 20000 || !Array.isArray(value.audit) || value.audit.length > 10000) throw fault(400, 'Bản dữ liệu không đúng ứng dụng, nguồn hoặc phiên bản hỗ trợ.');
  const ids = new Set();
  const cases = value.cases.map((c, index) => {
    if (!c || typeof c.id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(c.id) || ids.has(c.id) || !Number.isSafeInteger(c.rev) || c.rev < 1) throw fault(400, 'Mã hoặc phiên bản hồ sơ không hợp lệ.');
    ids.add(c.id);
    // Only the store may supply rows from its unchanged, validated snapshot.
    if (c === validatedCases?.[index]) return c;
    const editable = Object.fromEntries(Object.entries(c).filter(([k]) => TEXT_KEYS.has(k) || Object.hasOwn(CASE_MARKS, k) || ['archived', 'reviewed', 'deadlines'].includes(k)));
    const clean = cleanRecord(editable, {}, { fromStorage: true });
    if (!Number.isInteger(c.source_row ?? 0) || (c.source_row ?? 0) < 0 || !Array.isArray(c.history ?? []) || (c.history ?? []).length > 500) throw fault(400, 'Thông tin nguồn hoặc lịch sử hồ sơ không hợp lệ.');
    const strings = key => {
      if (!Array.isArray(c[key] ?? []) || (c[key] ?? []).length > 500) throw fault(400, 'Thông tin đối chiếu không hợp lệ.');
      return (c[key] ?? []).map(v => text(v));
    };
    return {
      ...clean,
      id: c.id,
      rev: c.rev,
      source_row: c.source_row ?? 0,
      source_inherited: strings('source_inherited'),
      issues: strings('issues'),
      history: (c.history ?? []).map(item => cleanLog(item))
    };
  });
  // History and audit are displayed only as text. Cap serialized content as well as counts.
  if (JSON.stringify(value.audit).length > 2000000 || cases.some(c => JSON.stringify(c.history).length > 500000)) throw fault(400, 'Nhật ký dữ liệu quá lớn.');
  const result = {
    appId: APP_ID,
    schema: 1,
    revision: value.revision,
    source_hash: sourceHash,
    cases,
    audit: value.audit.map(item => cleanLog(item, true))
  };
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > 32 * 1024 * 1024) throw fault(400, 'Dữ liệu vượt giới hạn 32 MB của bản này. Xuất sao lưu và liên hệ hỗ trợ mở rộng dung lượng.');
  return result;
}
module.exports = {
  APP_ID,
  VERSION,
  CASE_MARKS,
  GROUPS,
  FIELDS,
  STATES,
  DEADLINE_STATES,
  TEXT_KEYS,
  cleanRecord,
  validateState,
  compute,
  isISO,
  todayVN,
  csv,
  fault
};
