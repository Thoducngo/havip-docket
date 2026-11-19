'use strict';

const DocketView = (() => {
  function format(iso) {
    return iso.split('-').reverse().join('/');
  }

  function deadline(period, iso, days, upcomingDays) {
    const chip = document.createElement('span');
    chip.className = 'docket-deadline-chip';
    const tone = days < 0 ? 'late' : days <= upcomingDays ? 'soon' : 'ok';
    const labels = { late: 'Quá hạn', soon: 'Sắp đến hạn', ok: 'Chưa đến hạn' };
    for (const [text, segment] of [[period, 'period'], [format(iso), 'date'], [labels[tone], tone]]) {
      if (segment === 'period' && !text) continue;
      const node = document.createElement('span');
      node.className = segment;
      node.textContent = text;
      chip.append(node);
    }
    return chip;
  }

  // Project policy: filing years through 2025 are displayed as published, without inferring publication dates.
  function publishedThrough2025(filedOn, applicationNumber) {
    const date = String(filedOn ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date + 'T00:00:00Z')) &&
        new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) === date) {
      return date <= '2025-12-31';
    }
    const years = String(applicationNumber ?? '').trim().split(/[-/,;\s]+/).filter(part => /^(?:19|20)\d{2}$/.test(part));
    return years.length > 0 && years.every(year => Number(year) <= 2025);
  }

  const dataMode = document.querySelector('meta[name="havip-data-mode"]')?.content || 'snapshot';
  function requestHeaders(method, headers) {
    return method && method !== 'GET' && dataMode !== 'snapshot' ? { ...headers, 'X-Docket-Data-Mode': dataMode } : headers;
  }

  const currentMode = document.getElementById('docket-data-mode');
  if (currentMode) currentMode.textContent = dataMode === 'snapshot' ? 'Bản sao thử nghiệm' : 'Máy đã kích hoạt, không cần nhập lại key.';
  return { format, deadline, requestHeaders, publishedThrough2025 };
})();

const activationForm = document.getElementById('activate');
if (activationForm) {
  activationForm.addEventListener('submit', async event => {
    event.preventDefault();
    const input = document.getElementById('key');
    const message = document.getElementById('activation-error');
    const submit = activationForm.querySelector('button');
    const body = JSON.stringify({ key: input.value });
    input.value = '';
    message.hidden = true;
    submit.disabled = true;
    try {
      const response = await fetch('/activation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      const result = await response.json();
      if (!response.ok) throw Error(result.error);
      location.replace('/');
    } catch (error) {
      message.textContent = error.message;
      message.hidden = false;
      input.focus();
    } finally {
      submit.disabled = false;
    }
  });
}


const resetActivationButton = document.getElementById('reset-activation');
if (resetActivationButton) {
  resetActivationButton.addEventListener('click', async () => {
    if (resetActivationButton.disabled) return;
    const message = document.getElementById('reset-activation-error');
    message.hidden = true;
    resetActivationButton.disabled = true;
    try {
      const response = await fetch('/activation/reset', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      if (response.status === 401) { location.replace('/'); return; }
      if (!response.ok) throw Error('Reset failed');
      location.replace('/');
    } catch {
      message.textContent = 'Chưa đặt lại được kích hoạt. Vui lòng thử lại.';
      message.hidden = false;
      resetActivationButton.disabled = false;
    }
  });
}

if (document.querySelector('.docket-chooser')) {
  (async () => {
    try {
      const response = await fetch('/dockets');
      if (response.status === 401) { location.replace('/'); return; }
      if (!response.ok) throw Error();
      const dockets = await response.json();
      for (const id of ['sc', 'kdcn']) {
        const { count, next } = dockets[id];
        const card = document.getElementById(id);
        const value = card.querySelector('.docket-count-value');
        if (value) value.textContent = count.toLocaleString('vi-VN');
        else card.querySelector('.docket-count').textContent = count.toLocaleString('vi-VN') + ' hồ sơ';
        card.querySelector('.docket-near').textContent = next
          ? 'Hạn gần nhất · ' + DocketView.format(next.date) + ' — ' + next.label
          : 'Chưa có hạn sắp tới';
      }
    } catch {
      const message = document.getElementById('docket-error');
      message.textContent = 'Chưa tải được tổng số hồ sơ và hạn gần nhất.';
      message.hidden = false;
    }
  })();
}

function hasPairedValue(value) {
  const text = String(value ?? '').trim();
  return text !== '' && !/^[-–—]+$/.test(text);
}

function emptyValueBadge() {
  const badge = document.createElement('span');
  badge.className = 'badge line-neutral empty-value-badge';
  badge.textContent = 'Chưa có';
  return badge;
}

function grantLines(number, date) {
  const lines = document.createDocumentFragment();
  if (!hasPairedValue(number) && !hasPairedValue(date)) {
    lines.append(emptyValueBadge());
    return lines;
  }
  for (const [name, value] of [['number', number], ['date', date]]) {
    const line = document.createElement('span');
    line.className = 'line-grant-' + name;
    if (hasPairedValue(value)) line.textContent = value;
    else line.append(emptyValueBadge());
    lines.append(line);
  }
  return lines;
}

function filingDateLine(date) {
  const line = document.createElement('span');
  line.className = 'line-filing-date';
  if (hasPairedValue(date)) line.textContent = date;
  else line.append(emptyValueBadge());
  return line;
}

function applicationLines(number, date) {
  const lines = document.createDocumentFragment();
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'line-application';
  if (hasPairedValue(number)) button.textContent = number;
  else button.append(emptyValueBadge());
  lines.append(button);
  if (hasPairedValue(number) || hasPairedValue(date)) lines.append(filingDateLine(date));
  return lines;
}

function centerColumnHeadings() {
  for (const th of document.querySelectorAll('#grid th[data-k]')) {
    const buttons = Array.from(th.querySelectorAll('.sortbtn'));
    const heading = document.createElement('span');
    heading.className = 'column-heading';
    const paired = buttons.length === 2;
    if (paired && th.dataset.col === 'ten') buttons[1].textContent = 'người nộp đơn';
    if (paired) {
      const divider = document.createElement('span');
      divider.textContent = '/';
      divider.setAttribute('aria-hidden', 'true');
      heading.classList.add('column-heading-pair');
      heading.append(buttons[0], divider, buttons[1]);
    } else {
      heading.append(...buttons);
    }
    th.title = buttons.map(button => button.textContent).join(paired ? '/' : ' / ');
    th.prepend(heading);
  }
}

window.addEventListener('keydown', event => {
  const search = document.getElementById('search');
  if (search && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    search.focus();
    search.select();
    return;
  }
  if (!document.querySelector('.docket-chooser') || event.ctrlKey || event.altKey || event.metaKey) return;
  const module = { '1': 'sc', '2': 'kdcn' }[event.key];
  if (module) {
    event.preventDefault();
    document.getElementById(module).click();
  }
});

DocketView.notice = message => String(message ?? '')
  .replace('Tải tệp bị ngắt. Anh bấm Lưu để thử lại.', 'Tải tệp bị ngắt. Bấm Lưu để thử lại.')
  .replace('Máy chủ đang nhận tài liệu. Anh thử Lưu lại sau ít giây.', 'Máy chủ đang nhận tài liệu. Thử lưu lại sau ít giây.')
  .replace('App đang nhận tài liệu. Anh thử lưu lại sau ít giây.', 'App đang nhận tài liệu. Thử lưu lại sau ít giây.');

window.DocketDates = (() => {
  const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const controls = new WeakMap();

  function validISO(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
    const date = new Date(iso + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso;
  }

  function format(iso) {
    return validISO(iso) ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4) : '';
  }

  function parse(text, original = '') {
    const entered = text.trim();
    if (!entered) return '';
    if (validISO(entered)) return entered;
    const match = /^(\d{1,2})[/.](\d{1,2})[/.](\d{2}|\d{4})$/.exec(entered);
    if (!match) return null;
    let year = Number(match[3]);
    if (match[3].length === 2) {
      // Preserve the existing century when changing a day or month.
      year = validISO(original) && original.slice(2, 4) === match[3]
        ? Number(original.slice(0, 4)) : year + (year >= 70 ? 1900 : 2000);
    }
    const iso = String(year).padStart(4, '0') + '-' + match[2].padStart(2, '0') + '-' + match[1].padStart(2, '0');
    return validISO(iso) ? iso : null;
  }

  function decorate(input) {
    const existing = controls.get(input);
    if (existing) {
      if (input.parentElement !== existing.wrapper) {
        input.replaceWith(existing.wrapper);
        existing.wrapper.append(input);
      }
      existing.state();
      return;
    }
    const wrapper = document.createElement('span');
    wrapper.className = 'havip-date-control';
    const display = document.createElement('input');
    display.type = 'text';
    display.id = input.id + '_display';
    display.className = input.className + ' havip-date-display';
    display.placeholder = 'dd/mm/yyyy';
    display.inputMode = 'numeric';
    display.maxLength = 10;
    display.autocomplete = 'off';
    display.spellcheck = false;
    display.tabIndex = input.tabIndex;
    display.title = input.title || 'Nhập ngày theo dạng dd/mm/yyyy';
    const labels = [...input.labels];
    for (const label of labels) if (!label.id) label.id = input.id + '_label';
    if (labels.length) display.setAttribute('aria-labelledby', labels.map(label => label.id).join(' '));
    else display.setAttribute('aria-label', input.getAttribute('aria-label') || 'Ngày');
    const calendar = document.createElement('button');
    calendar.type = 'button';
    calendar.className = 'havip-date-calendar';
    calendar.textContent = '▦';
    calendar.setAttribute('aria-label', 'Chọn ngày');
    calendar.title = 'Chọn ngày';
    input.replaceWith(wrapper);
    wrapper.append(input, display, calendar);
    input.classList.add('havip-date-native');
    input.tabIndex = -1;
    input.setAttribute('aria-hidden', 'true');
    let reference = value.get.call(input);
    let fromDisplay = false;

    function state() {
      display.disabled = input.disabled;
      display.readOnly = input.readOnly;
      display.required = input.required;
      calendar.disabled = input.disabled || input.readOnly;
    }
    function render() {
      if (fromDisplay) return;
      const iso = value.get.call(input);
      if (iso) reference = iso;
      display.value = format(iso);
      display.setCustomValidity('');
      input.setCustomValidity('');
    }
    Object.defineProperty(input, 'value', {
      configurable: true,
      get() { return value.get.call(this); },
      set(iso) { value.set.call(this, iso); render(); }
    });
    function edit(type) {
      const iso = parse(display.value, reference);
      fromDisplay = true;
      try {
        value.set.call(input, iso || '');
        const message = iso === null ? 'Nhập ngày hợp lệ theo dạng dd/mm/yyyy.' : '';
        input.setCustomValidity(message);
        display.setCustomValidity(message);
        input.dispatchEvent(new Event(type, { bubbles: true }));
      } finally { fromDisplay = false; }
    }
    display.addEventListener('input', () => edit('input'));
    display.addEventListener('change', () => edit('change'));
    display.addEventListener('blur', () => {
      if (input.validity.valid && display.validity.valid) render();
    });
    input.addEventListener('input', render);
    input.addEventListener('change', render);
    input.addEventListener('focus', event => {
      if (event.relatedTarget !== calendar) display.focus();
    });
    calendar.addEventListener('click', () => {
      if (typeof input.showPicker === 'function') input.showPicker();
      else display.focus();
    });
    controls.set(input, { wrapper, state });
    state();
    render();
  }

  function refresh(root) {
    root.querySelectorAll('input[type="date"]').forEach(decorate);
  }
  function start() {
    const panel = document.getElementById('panel');
    if (!panel) return;
    refresh(panel);
    new MutationObserver(changes => {
      if (changes.some(change => change.type === 'childList')) refresh(panel);
      else for (const change of changes) controls.get(change.target)?.state();
    }).observe(panel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'readonly', 'required', 'min', 'max'] });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
  return { format, parse, refresh, hasInvalid: root => Boolean(root?.querySelector('.havip-date-display:invalid')) };
})();


(() => {
  function showDesignCredit() {
    if (document.querySelector('.design-credit')) return;
    const credit = document.createElement('p');
    credit.className = 'design-credit';
    credit.textContent = 'Design by Thod.ngo';
    const title = document.querySelector('.docket-workbar h1');
    if (title) {
      const block = document.createElement('div');
      block.className = 'docket-title-block';
      title.replaceWith(block);
      block.append(title, credit);
      return;
    }
    document.querySelector('.docket-chooser')?.append(credit);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showDesignCredit, { once: true });
  else showDesignCredit();
})();
