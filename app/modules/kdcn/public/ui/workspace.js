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
let storedWidths = [];
try {
  storedWidths = JSON.parse(localStorage.getItem('hd_kdcn_line_widths_v1') || '[]');
} catch {}
// Insert the new grant columns without shifting the widths of existing columns.
if (Array.isArray(storedWidths) && storedWidths.length === 13) {
  storedWidths.splice(6, 0, 140, 112);
}
if (Array.isArray(storedWidths) && storedWidths.length === 15) {
  storedWidths.splice(11, 1);
  try {
    localStorage.setItem('hd_kdcn_line_widths_v1', JSON.stringify(storedWidths));
  } catch {}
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
    localStorage.setItem('hd_kdcn_line_widths_v1', JSON.stringify(widths));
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
  if (saved.sortOrderVersion === SORT_ORDER_VERSION && COLUMNS.some(([key]) => key === saved.sort)) {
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
