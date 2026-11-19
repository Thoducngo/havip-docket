'use strict';

// This projects the same row DOM used by the module, in an off-screen copy of the grid.
(() => {
  const button = document.getElementById('btnExport');
  const module = document.body.dataset.excelModule;
  if (!button || !['sc', 'kdcn'].includes(module)) return;
  const base = '/' + module + '/api/export/';

  function opaque(rgb) {
    const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(rgb);
    if (!match || match[4] === '0') return null;
    return match.slice(1, 4).map(value => Number(value).toString(16).padStart(2, '0')).join('').toUpperCase();
  }

  function font(css) {
    const family = css.fontFamily.split(',')[0].trim().replace(/^(['"])(.*)\1$/, '$2');
    return [family, Math.round(parseFloat(css.fontSize) * 75) / 100, opaque(css.color) || '222222',
      parseInt(css.fontWeight, 10) >= 600 || css.fontWeight === 'bold', css.fontStyle !== 'normal'];
  }

  function alignment(css) {
    return css.textAlign === 'center' ? 'center' : /(?:right|end)$/.test(css.textAlign) ? 'right' : 'left';
  }

  function styleCell(node, runs, fill) {
    const css = getComputedStyle(node);
    const bottom = parseFloat(css.borderBottomWidth) > 0 ? opaque(css.borderBottomColor) : null;
    const right = parseFloat(css.borderRightWidth) > 0 ? opaque(css.borderRightColor) : null;
    return { fill: fill ?? opaque(css.backgroundColor), bottom, right, align: alignment(css),
      runs: runs.length ? runs : [['', font(css)]] };
  }

  function textRuns(el) {
    const lines = [];
    let breakBefore = false;
    function visit(node, inherited, siblings, horizontalParent = false) {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent.replace(/[\t\n\f\r ]+/g, ' ').trim();
        if (text) {
          if (lines.length && (breakBefore || siblings)) lines.push([breakBefore ? '\n' : ' ', inherited]);
          lines.push([text, inherited]);
          breakBefore = false;
        }
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const css = getComputedStyle(node);
      if (css.display === 'none' || css.visibility !== 'visible') return;
      const block = !horizontalParent && ['block', 'flex', 'grid'].includes(css.display);
      const horizontal = css.display.includes('flex') && !css.flexDirection.startsWith('column');
      if (block) breakBefore = true;
      const current = font(css);
      let separate = siblings;
      for (const child of node.childNodes) {
        const count = lines.length;
        visit(child, current, separate, horizontal);
        if (lines.length > count) separate = true;
      }
      if (block) breakBefore = true;
    }
    const current = font(getComputedStyle(el));
    for (const child of el.childNodes) visit(child, current, lines.length > 0);
    return lines;
  }

  function exportCell(cell, rowFill) {
    const badge = cell.querySelector('.docket-deadline-chip > :is(.ok,.soon,.late), .badge');
    const badgeFill = badge && opaque(getComputedStyle(badge).backgroundColor);
    return styleCell(cell, textRuns(cell), badgeFill || opaque(getComputedStyle(cell).backgroundColor) || rowFill);
  }

  function exportHeader(cell, width) {
    const buttons = [...cell.querySelectorAll('.sortbtn')];
    const visibleLabel = buttons.length ? buttons.map(el => el.textContent.trim()).join('/') : cell.innerText.trim();
    return { width, ...styleCell(cell, [[visibleLabel, font(getComputedStyle(buttons[0] || cell))]]) };
  }

  function project(snapshot) {
    const grid = document.getElementById('grid');
    const wrapper = grid.parentElement;
    const headingsOnScreen = [...grid.tHead.rows[0].cells];
    const widths = headingsOnScreen.map(cell => cell.getBoundingClientRect().width);
    const sandbox = document.createElement('div');
    sandbox.className = wrapper.className;
    sandbox.style.cssText = 'position:fixed;left:-100000px;top:0;opacity:0;pointer-events:none;max-height:none;overflow:visible';
    sandbox.setAttribute('aria-hidden', 'true');
    sandbox.inert = true;
    const copy = grid.cloneNode(false);
    if (grid.getBoundingClientRect().width > 0) copy.style.width = grid.getBoundingClientRect().width + 'px';
    const sizing = grid.querySelector('colgroup');
    if (sizing) copy.append(sizing.cloneNode(true));
    copy.append(grid.tHead.cloneNode(true));
    const body = copy.createTBody();
    const source = window.docketTableRowsForExport(snapshot);
    body.append(...source);
    sandbox.append(copy);
    wrapper.after(sandbox);
    try {
      const headings = [...copy.tHead.rows[0].cells].map((cell, index) => exportHeader(cell,
        widths[index] || cell.getBoundingClientRect().width));
      const rows = [...body.rows].map(row => {
        const fill = opaque(getComputedStyle(row).backgroundColor);
        return { id: row.dataset.id, height: row.getBoundingClientRect().height,
          cells: [...row.cells].map(cell => exportCell(cell, fill)) };
      });
      return { stamp: snapshot.stamp, headingHeight: copy.tHead.rows[0].getBoundingClientRect().height, headings, rows };
    } finally {
      sandbox.remove();
    }
  }

  async function errorMessage(response) {
    try { return (await response.json()).error || 'Không xuất được bảng Excel.'; }
    catch { return 'Không xuất được bảng Excel.'; }
  }

  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const snapshotResponse = await fetch(base + 'table-snapshot', { cache: 'no-store' });
      if (!snapshotResponse.ok) throw new Error(await errorMessage(snapshotResponse));
      const snapshot = await snapshotResponse.json();
      const response = await fetch(base + 'table.xlsx', {
        method: 'POST',
        headers: DocketView.requestHeaders('POST', { 'Content-Type': 'application/json' }),
        body: JSON.stringify(project(snapshot)),
      });
      if (!response.ok) throw new Error(await errorMessage(response));
      const { ticket } = await response.json();
      if (typeof ticket !== 'string' || !/^[0-9a-f]{48}$/.test(ticket)) throw new Error('Đường tải Excel không hợp lệ.');
      window.location.assign(base + 'table.xlsx?ticket=' + ticket);
    } catch (error) {
      toast(DocketView.notice(error.message));
    } finally {
      button.disabled = false;
    }
  });
  button.disabled = false;
})();
