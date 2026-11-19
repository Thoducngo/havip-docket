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
