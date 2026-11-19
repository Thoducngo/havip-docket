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
const COLUMNS = [
  ['source_row', 'stt_goc', 'STT', 40],
  ['ma_ho_so', 'ma_ho_so', 'Mã hồ sơ', 128],
  ['ten', 'ten', 'Tên kiểu dáng', 310],
  ['nuoc', 'nuoc', 'Quốc gia', 88, true],
  ['sodon', 'sodon', 'Số đơn', 140],
  ['ngaynop', 'ngaynop_iso', 'Ngày nộp', 88],
  ['sobang', 'sobang', 'Số bằng', 140],
  ['ngaycap', 'ngaycap_iso', 'Ngày cấp bằng', 112],
  ['chudon', 'chudon', 'Người nộp', 180],
  ['trangthai', 'trangthai', 'Trạng thái', 100, true],
  ['congbo', 'line_publication', 'Công bố', 148],
  ['renewal_status', 'danopden', 'Hiệu lực văn bằng', 180, true],
  ['next_date', 'han_gan_iso', 'Deadline tiếp theo', 178],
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
    headers: {
      'Content-Type': 'application/json',
      'X-KDCN-Token': meta?.token || '',
      ...options.headers
    }
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Không thực hiện được yêu cầu.');
  return result;
}

function days(date) {
  return date ? Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(meta.today + 'T00:00:00Z')) / 86400000) : null;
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
    meta = await api('/api/bootstrap');
    if (firstLoad) {
      $('version').textContent = 'v' + UI_VERSION;
      for (const s of meta.states) $('fTT').append(el('option', s));
    }
    const nextState = await api('/api/state');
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

function prepareRecord(record) {
  CaseReferences.decorate(record);
  record.renewal_column = RenewalColumns.project(record, meta.today);
  record.renewal_status = [fmt(record.renewal_column.date), record.renewal_column.label].filter(Boolean).join(' · ');
  record.next_work_label = record.renewal?.reminders_stopped ? '' : nextWorkLabel(record.next_label || '');
}

function apply(resetPage = false, changedRecord = null) {
  if (!state) return;
  const oldIndex = changedRecord ? filtered.findIndex(record => record.id === changedRecord.id) : -1;
  if (changedRecord) prepareRecord(changedRecord);
  else state.cases.forEach(prepareRecord);
  if (resetPage) page = 0;
  const terms = $('search').value.split(';').map(term => norm(term.trim())).filter(Boolean),
    status = $('fTT').value,
    country = $('fNuoc').value;
  filtered = state.cases.filter(c => {
    if (!inView(c) || (status && c.trangthai !== status)) return false;
    if (country && (country === '__empty' ? c.nuoc : c.nuoc !== country)) return false;
    if (![...COLF].every(([key, values]) => values.has(columnFilterValue(c, key)))) return false;
    if (!terms.length) return true;
    const searchable = norm([c.ten, c.ma, c.ma_ho_so, c.makh, c.sodon, c.sobang, c.chudon, c.locarno, c.ghichu].join(' '));
    return terms.every(term => searchable.includes(term));
  });
  filtered.sort((a, b) => {
    const av = sort === 'renewal_status' ? a.renewal_column.date : a[sort] ?? '',
      bv = sort === 'renewal_status' ? b.renewal_column.date : b[sort] ?? '';
    if (av === '' && bv !== '') return 1;
    if (bv === '' && av !== '') return -1;
    return direction * String(av).localeCompare(String(bv), 'vi', {
      numeric: true
    }) || a.id.localeCompare(b.id);
  });
  renderTable(changedRecord, oldIndex);
  document.querySelectorAll('[data-view]').forEach(b => {
    b.classList.toggle('on', b.dataset.view === view);
    b.setAttribute('aria-pressed', b.dataset.view === view);
  });
  scheduleWorkspaceSave();
}

function renderRow(c, index) {
  const row = el('tr');
  row.classList.toggle('myellow', c.mau_nen === CASE_MARKS.mau_nen || c.renewal?.reminders_stopped || c.trangthai === 'Hết hiệu lực' || c.renewal_column.expired);
  row.classList.toggle('mred', c.chu_do === CASE_MARKS.chu_do);
  row.dataset.id = c.id;
  row.tabIndex = 0;
  row.setAttribute('aria-label', 'Mở hồ sơ ' + (c.ma_ho_so || c.ma || c.ten));
  for (const [key, col] of COLUMNS) {
    const td = el('td');
    td.dataset.col = col;
    let value = c[key] || '';
    if (key === 'source_row') value = String(index + 1);
    if (key === 'ngaynop') value = fmt(c.ngaynop) || 'Chưa cập nhật';
    if (key === 'ngaycap') value = fmt(c.ngaycap) || 'Chưa cập nhật';
    if (key === 'nuoc') value = ({
      'Việt Nam': 'VN',
      'Campuchia': 'KH',
      'Lào': 'LA',
      'Myanmar': 'MM'
    } [c.nuoc] || c.nuoc || '—');
    td.title = String(value);
    if (key === 'ma_ho_so') {
      td.title = [value, c.ma_ho_so_note].filter(Boolean).join(' · ');
      td.append(el('span', value || 'Chưa có mã', 'line-ref'));
      if (!c.ma_ho_so_complete || c.ma_ho_so_conflict) {
        const warning = el('span', '!', 'code-warning');
        warning.setAttribute('aria-label', 'Mã cần kiểm tra');
        td.append(warning);
      }
    } else if (key === 'ten') td.append(el('span', value || 'Chưa có tên', 'line-name'));
    else if (key === 'sodon') {
      const b = el('button', value || 'Chưa có số đơn', 'line-application');
      b.type = 'button';
      td.append(b);
    } else if (key === 'trangthai') td.append(el('span', value, 'badge ' + ({
      'Đang theo dõi': 'b-follow',
      'Đã cấp bằng': 'b-grant',
      'Đang gia hạn': 'b-duytri',
      'Hết hiệu lực': 'b-end',
      'Đã kết thúc': 'b-end',
      'Bị từ chối': 'b-rej'
    } [value] || 'b-warn')));
    else if (key === 'congbo') {
      const published = DocketView.publishedThrough2025(c.ngaynop, c.sodon) || GrantNumbers.hasGrant(c, meta.today), label = published ? 'Đã công bố' : value ? 'Có dữ liệu nguồn' : 'Chưa cập nhật';
      td.append(el('span', label, 'badge ' + (published ? 'line-green' : 'line-neutral')));
      td.title = [label, value].filter(Boolean).join(' · ');
    }
    else if (key === 'renewal_status') {
      const r = c.renewal_column, b = el('button', undefined, 'line-renewal'); b.type = 'button';
      const line = el('span', undefined, 'line-maintenance');
      if (r.date) {
        const date = el('span', fmt(r.date), 'line-maintenance-date'); date.dataset.date = r.date;
        line.append(date);
      }
      line.append(el('span', r.label, 'badge ' + r.tone));
      b.append(line); b.setAttribute('aria-label', 'Xem hiệu lực văn bằng: ' + value);
      td.title = value + ' · ' + r.title; td.append(b);
    }
    else if (key === 'next_date') {
      if (c.renewal?.reminders_stopped) {
        td.textContent = 'Dừng nhắc gia hạn';
        td.title = 'Dừng nhắc gia hạn theo mã hồ sơ VN283/VN';
      } else if (c.next_date) {
        const b = el('button', undefined, 'line-deadline');
        b.type = 'button';
        const delta = days(c.next_date), label = fmt(c.next_date) + ' · ' + (delta < 0 ? 'quá ' + Math.abs(delta) + ' ngày' : delta === 0 ? 'hôm nay' : 'còn ' + delta + ' ngày');
        b.append(el('span', label, 'badge ' + (delta < 0 ? 'b-over' : delta <= UPCOMING_DAYS ? 'b-warn' : 'b-ok')));
        b.setAttribute('aria-label', 'Xem công việc: ' + c.next_label + ' · ' + label);
        td.title = c.next_label + ' · ' + label;
        td.append(b);
      } else {
        const label = c.archived ? 'Đã lưu trữ' : c.renewal_column.expired ? 'Dừng nhắc gia hạn' : ['Đã kết thúc', 'Bị từ chối'].includes(c.trangthai) ? 'Dừng theo dõi' : c.pending_count ? '—' : 'Chưa có hạn';
        td.append(el('span', label, 'muted')); td.title = label;
      }
    } else if (key === 'next_work_label' && value) {
      const b = el('button', undefined, 'line-next-work');
      b.type = 'button';
      const tone = /^Nộp gia hạn lần [12]$/.test(value) ? 'line-blue' : 'line-neutral';
      b.append(el('span', value, 'badge ' + tone));
      td.title = c.next_label;
      td.append(b);
    } else td.textContent = value || '—';
    row.append(td);
  }
  row.addEventListener('click', event => {
    openRecord(c);
    if (event.target.closest('.line-renewal')) {
      const stage = c.renewal_column.stageNumber;
      if (stage) {
        $('renewalCard' + stage).scrollIntoView({ block: 'center' });
        const result = $('k_ketqua_gh' + stage); if (!result.disabled) result.focus({ preventScroll: true });
      } else tab('renewal');
    }
    if (event.target.closest('.line-deadline, .line-next-work')) openDeadline(c);
  });
  row.addEventListener('keydown', event => {
    if (event.target === row && ['Enter', ' '].includes(event.key)) {
      event.preventDefault();
      openRecord(c);
    }
  });
  return row;
}

function renderTable(changedRecord, oldIndex) {
  const wrap = $('gridWrap');
  const top = wrap.scrollTop, left = wrap.scrollLeft;
  const body = $('tb');
  if (!changedRecord) {
    visibleRows.clear();
    const fragment = document.createDocumentFragment();
    for (const [index, record] of filtered.entries()) {
      const row = renderRow(record, index);
      visibleRows.set(record.id, row);
      fragment.append(row);
    }
    body.replaceChildren(fragment);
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
        const cell = visibleRows.get(filtered[index].id).querySelector('[data-col="stt_goc"]');
        const number = String(index + 1);
        if (cell.textContent !== number) cell.title = cell.textContent = number;
      }
    }
  }
  $('empty').hidden = filtered.length > 0;
  $('rcount').textContent = filtered.length.toLocaleString('vi-VN') + ' hồ sơ phù hợp / ' + state.cases.length.toLocaleString('vi-VN') + ' hồ sơ đã nhập';
  wrap.scrollTop = top;
  wrap.scrollLeft = left;
  for (const b of document.querySelectorAll('[data-sort]')) {
    b.parentElement.setAttribute('aria-sort', b.dataset.sort === sort ? (direction === 1 ? 'ascending' : 'descending') : 'none');
    b.dataset.arrow = b.dataset.sort === sort ? (direction === 1 ? '↑' : '↓') : '';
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
    'sodon', 'sobang',
    'ngaynop', 'ngaycap',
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
    appendFields(grid, ['ketqua_gh' + n, 'sodon_gh' + n, 'ngay_gh' + n, 'tinhtrang_gh' + n], { ['sodon_gh' + n]: 'Số đơn gia hạn', ['ngay_gh' + n]: 'Ngày gia hạn', ['tinhtrang_gh' + n]: 'Ghi chú' });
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
  for (const task of record?.deadlines || []) task.kind === 'renewal' ? addRenewalTracking(task) : addTask(task);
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
  $('noTasks').hidden = $('tasks').children.length > 0;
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
  const tasks = el('div');
  tasks.id = 'automaticRenewalTasks';
  for (const task of plan.tasks) tasks.append(el('p', task.label + ': ' + fmt(task.date), 'hintline'));
  target.append(tasks);
}

function renderPendingConfirmations(draft, plan) {
  const panel = $('pendingConfirmation'), items = $('pendingConfirmationItems');
  const tasks = [...draft.deadlines, ...Array.from($('tasks').children, readTaskRow)]
    .filter(RenewalRules.needsDeadlineConfirmation);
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
}
async function getSource() {
  if (!sourceCache) sourceCache = await api('/api/source');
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
    const detail = await api('/api/cases/' + encodeURIComponent(record.id) + '/history');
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
    const result = await api('/api/cases/' + id, {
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
    const record = getForm();
    if (!editing || !CaseAttachments.pending() || JSON.stringify(record) !== baseline) {
      const result = await api(editing ? '/api/cases/' + editing.id : '/api/cases', {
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
    const b = await api('/api/backup');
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
    state = await api('/api/restore', {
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
$('search').addEventListener('input', () => apply(true));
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
