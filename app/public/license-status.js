'use strict';

(() => {
  const lockedPage = document.body.hasAttribute('data-license-screen');
  const banner = document.createElement('p');
  banner.className = 'license-grace';
  banner.setAttribute('role', 'status');
  banner.textContent = 'Đang dùng ân hạn mất mạng cho giấy phép.';
  let checking = false;

  async function update() {
    if (checking) return;
    checking = true;
    try {
      const response = await fetch('/license/status', { cache: 'no-store' });
      if (!response.ok) return;
      const state = await response.json();
      if (lockedPage && state.allowed === true) return location.replace('/');
      if (!lockedPage && state.allowed === false) return location.replace('/');
      if (!lockedPage && state.grace) {
        if (!banner.isConnected) document.body.prepend(banner);
      } else {
        banner.remove();
      }
    } catch {
      // A temporary client connection failure does not change the server's license decision.
    } finally {
      checking = false;
    }
  }

  update();
  setInterval(update, 15_000);
  window.addEventListener('pageshow', update);
})();
