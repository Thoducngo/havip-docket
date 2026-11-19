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
