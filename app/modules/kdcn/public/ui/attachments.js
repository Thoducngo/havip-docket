'use strict';
const CaseAttachments = (() => {
  const MAX_FILE = 25 * 1024 * 1024;
  const MAX_TOTAL = 250 * 1024 * 1024;
  const types = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };
  const section = $('caseDocuments');
  const input = $('docFiles');
  let session;

  const endpoint = id => '/api/cases/' + encodeURIComponent(id) + '/documents';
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
