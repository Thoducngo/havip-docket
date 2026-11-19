'use strict';
(() => {
  const button = document.getElementById('btnExport');
  const dialog = document.getElementById('exportDialog');
  if (!button || !dialog) return;
  const notice = document.createElement('p');
  notice.textContent = 'Xuất Excel gốc chỉ chạy trên bản PC';
  const close = document.createElement('button');
  close.className = 'btn';
  close.type = 'button';
  close.textContent = 'Đóng';
  close.addEventListener('click', () => dialog.close());
  dialog.removeAttribute('aria-labelledby');
  dialog.setAttribute('aria-label', 'Xuất Excel gốc');
  dialog.replaceChildren(notice, close);
  button.addEventListener('click', () => dialog.showModal());
})();
