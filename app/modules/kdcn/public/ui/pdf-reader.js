'use strict';
const DesignPdfReader = (() => {
  const base = '/documents/vendor/';
  const pageLimit = 5;
  let ocrScript;

  function loadOcr() {
    if (!ocrScript) {
      ocrScript = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = base + 'ocr/tesseract.min.js';
        script.onload = () => resolve(globalThis.Tesseract);
        script.onerror = () => reject(Error('Không tải được bộ nhận dạng ảnh.'));
        document.head.append(script);
      }).catch(error => { ocrScript = null; throw error; });
    }
    return ocrScript;
  }

  function textLines(items) {
    const lines = [];
    let line = '';
    for (const item of items) {
      line += item.str ? item.str + ' ' : '';
      if (item.hasEOL) {
        if (line.trim()) lines.push(line.trim());
        line = '';
      }
    }
    if (line.trim()) lines.push(line.trim());
    return lines;
  }

  async function pageCanvas(page) {
    const size = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(2.2, 2200 / size.width, 3000 / size.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    return canvas;
  }

  async function read(file, { start = 1, forceOcr = false, signal, progress }) {
    let loading, worker;
    const dispose = () => {
      const resources = [];
      if (loading) { resources.push(loading.destroy()); loading = null; }
      if (worker) { resources.push(worker.terminate()); worker = null; }
      return Promise.allSettled(resources);
    };
    signal.addEventListener('abort', dispose, { once: true });
    try {
      const pdf = await import('/documents/vendor/pdf/pdf.mjs');
      const data = new Uint8Array(await file.arrayBuffer());
      signal.throwIfAborted();
      pdf.GlobalWorkerOptions.workerSrc = base + 'pdf/pdf.worker.mjs';
      loading = pdf.getDocument({
        data, enableXfa: false, isEvalSupported: false, disableFontFace: true, maxImageSize: 40_000_000,
        cMapUrl: base + 'pdf/cmaps/', cMapPacked: true,
        standardFontDataUrl: base + 'pdf/standard_fonts/', wasmUrl: base + 'pdf/wasm/'
      });
      const document = await loading.promise;
      const end = Math.min(document.numPages, start + pageLimit - 1);
      const pages = [];
      for (let n = start; n <= end; n++) {
        signal.throwIfAborted();
        progress('Đang đọc trang ' + n + '/' + end + '…');
        const page = await document.getPage(n);
        const text = await page.getTextContent();
        let lines = textLines(text.items);
        const ocr = forceOcr || lines.join('').length < 35;
        if (ocr) {
          progress('Đang nhận dạng ảnh ở trang ' + n + '/' + end + '…');
          if (!worker) {
            const library = await loadOcr();
            signal.throwIfAborted();
            worker = await library.createWorker('vie+eng', 1, {
              workerPath: base + 'ocr/worker.min.js',
              corePath: base + 'ocr/core/tesseract-core-lstm.wasm.js',
              langPath: base + 'ocr/tessdata',
              gzip: false, workerBlobURL: false, cacheMethod: 'none'
            });
          }
          signal.throwIfAborted();
          const canvas = await pageCanvas(page);
          signal.throwIfAborted();
          const result = await worker.recognize(canvas);
          lines = result.data.text.split(/\r?\n/);
        }
        pages.push({ page: n, lines, ocr });
      }
      return { pages, start, end, total: document.numPages, forceOcr };
    } catch (error) {
      if (error.name === 'PasswordException') throw Error('PDF có mật khẩu. Dùng bản đã mở khóa để đọc.');
      throw error;
    } finally {
      signal.removeEventListener('abort', dispose);
      await dispose();
    }
  }

  return { read, pageLimit };
})();
