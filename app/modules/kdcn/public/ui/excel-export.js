'use strict';
let excelExportConfig;
let excelExportBusy = false;

function showExcelExportMessage(message, error = false) {
  $('exportMessage').textContent = message;
  $('exportMessage').classList.toggle('error', error);
}

function updateExcelExportActions() {
  $('exportRun').disabled = excelExportBusy || !excelExportConfig?.exists;
  $('exportSelectSharedFolder').disabled = !excelExportConfig?.folder;
  $('exportFolder').setAttribute('aria-disabled', String(excelExportBusy || !excelExportConfig?.setup));
  $('exportClose').disabled = excelExportBusy;
}

async function excelExportAction(message, run) {
  excelExportBusy = true;
  updateExcelExportActions();
  showExcelExportMessage(message);
  try {
    await run();
  } catch (error) {
    showExcelExportMessage(error.message, true);
  } finally {
    excelExportBusy = false;
    updateExcelExportActions();
    if (!$('exportDialog').contains(document.activeElement)) $('exportClose').focus();
  }
}

function clearExcelExportResults() {
  $('exportResults').hidden = true;
  $('exportSkipped').hidden = true;
  $('exportSkipped').open = false;
  clear($('exportResults'));
  clear($('exportSkippedList'));
}

$('btnExport').addEventListener('click', () => {
  excelExportConfig = undefined;
  $('exportMaster').value = $('exportSharedFolder').value = '';
  $('exportSetup').hidden = true;
  clear($('exportSharedFiles'));
  clearExcelExportResults();
  $('exportDialog').showModal();
  excelExportAction('Đang tải đường dẫn từ máy chủ…', async () => {
    const config = await api('/api/export/config');
    excelExportConfig = config;
    $('exportMaster').value = config.path;
    $('exportSharedFolder').value = config.folder;
    $('exportSetup').hidden = !config.setup;
    if (config.path) $('exportSharedFiles').append(el('li', 'Theo dõi hồ sơ — ' + config.name));
    showExcelExportMessage(config.exists ? '' : 'Chưa truy cập được file Excel gốc trên máy chủ.', !config.exists);
  });
});

$('exportRun').addEventListener('click', () => {
  if ($('exportRun').disabled) return;
  const { path, name } = excelExportConfig;
  if (!confirm('Cập nhật và ghi vào file Excel dùng chung sau?\n\n' + path + '\n\nApp sẽ sao lưu file trước khi ghi.')) return;
  clearExcelExportResults();
  excelExportAction('Đang xuất Excel. Vui lòng đợi kết quả…', async () => {
    const result = await api('/api/export/run', { method: 'POST', body: JSON.stringify({ path }) });
    const count = value => Number(value).toLocaleString('vi');
    const line = name + ' — ' + count(result.updated) + ' ô đã ghi, ' + count(result.added) + ' dòng thêm, ' + count(result.skipped) + ' mục bỏ qua.';
    $('exportResults').append(el('li', line));
    if (result.backup) $('exportResults').append(el('li', 'Bản sao lưu nằm tại ' + result.backup));
    if (result.warning) $('exportResults').append(el('li', result.warning));
    $('exportResults').hidden = false;
    const fields = new Map(meta.groups.flatMap(([, list]) => list.map(([key, label]) => [key, label])));
    for (const item of result.details) $('exportSkippedList').append(el('li', [item.label, fields.get(item.field) || item.field, item.reason].filter(Boolean).join(' · ')));
    $('exportSkipped').hidden = result.details.length === 0;
    const message = result.updated || result.added ? 'Đã cập nhật file Excel trong thư mục dùng chung.' : 'Không có ô hoặc dòng cần ghi.';
    showExcelExportMessage(result.error || message, !!result.error);
  });
});

$('exportClose').addEventListener('click', () => $('exportDialog').close());
$('exportDialog').addEventListener('cancel', event => { if (excelExportBusy) event.preventDefault(); });
$('exportSelectSharedFolder').addEventListener('click', () => {
  $('exportSharedFolder').focus();
  $('exportSharedFolder').select();
  $('exportClientNote').textContent = 'Nhấn Ctrl+C để sao chép đường dẫn, rồi dán vào thanh địa chỉ File Explorer trên máy đang dùng.';
});
$('exportFolder').addEventListener('click', event => {
  if ($('exportFolder').getAttribute('aria-disabled') === 'true') return event.preventDefault();
  showExcelExportMessage('Đang yêu cầu Windows mở thư mục Excel trên máy này. Nếu chưa mở được, xem mục thiết lập một lần ở trên.');
});
