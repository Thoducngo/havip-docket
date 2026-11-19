'use strict';
const DesignPdfFields = (() => {
  const fold = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
  const prefix = /^\s*(?:\(\d{1,3}\)\s*|\d{1,2}[.)]\s+|[①-⑳]\s*)/;
  const labels = [
    ['ma', 'Mã hồ sơ', 'ma ho so|ma tham chieu|our ref(?:erence)?\\.?|file reference'],
    ['ten', 'Tên kiểu dáng', 'ten kieu dang(?: cong nghiep)?|(?:industrial )?design (?:name|title)|title of (?:the )?(?:industrial )?design'],
    ['sodon', 'Số đơn', 'so don(?: dang ky)?(?: kieu dang(?: cong nghiep)?)?|don (?:dang ky kieu dang(?: cong nghiep)? )?so|application (?:number|no\\.?)|apl\\.?\\s*no\\.?'],
    ['ngaynop', 'Ngày nộp đơn', 'ngay nop don|filing date|date of filing'],
    ['chudon', 'Người nộp đơn', 'nguoi nop don|chu don|applicant(?: name)?|name of applicant'],
    ['diachi', 'Địa chỉ người nộp đơn', 'dia chi (?:nguoi nop don|chu don)|address of applicant|applicant(?:[’\']s)? address'],
    ['locarno', 'Phân loại Locarno', 'phan loai(?: quoc te)?(?: (?:kieu dang(?: cong nghiep)?|theo (?:thoa uoc )?locarno|locarno|locano))?|international (?:industrial )?design classification|(?:locarno|locano)(?: (?:class(?:ification)?))?'],
    ['phuongan', 'Số phương án', 'so phuong an(?: kieu dang)?|number of (?:designs|variants)'],
    ['soanh', 'Số ảnh', 'so anh(?: chup)?(?:\\s*[/,]\\s*ban ve)?|number of (?:images|views)'],
    ['sobang', 'Số bằng', 'so bang(?: doc quyen)?|bang doc quyen kieu dang cong nghiep so|registration number|registration no\\.?'],
    ['ngaycap', 'Ngày cấp bằng', 'ngay cap(?: bang| van bang)?|grant date|registration date'],
    ['ngay_cnd', 'Ngày chấp nhận đơn', 'ngay chap nhan don(?: hop le)?'],
    ['ngay_congbo', 'Ngày công bố', 'ngay cong bo(?: don)?|publication date']
  ].map(([key, label, pattern]) => ({ key, label, re: new RegExp('^(?:' + pattern + ')(?:\\s*\\([^)]*\\))?(?:\\s*[:：/]\\s*|(?=\\s*(?:$|\\d)))') }));
  const byKey = new Map(labels.map(field => [field.key, field]));
  const dateKeys = new Set(['ngaynop', 'ngaycap', 'ngay_cnd', 'ngay_congbo']);
  const boundary = /^(?:nguoi nop don|chu don|applicant|tac gia|inventor|designer|dai dien|representative|ten day du|ho va ten|dia chi|address|dien thoai|telephone|email|quoc tich|nationality|nguon goc|phan loai|so don|ngay nop|ngay cap|ngay cong bo|ngay chap nhan|so bang|ten kieu dang|so phuong an|so anh|chu ky|signature|trang \d|page \d|yeu cau|tai lieu|kem theo|phi|to khai|kinh gui)\b/i;
  const numbers = /(?:^|[^\w/])([123]\s*[-–—]\s*\d{4}\s*[-–—]\s*\d{4,7}|(?:KH|LA|MM)\/[A-Z]+\/?\d{4}\/\d{3,8}|PCT\/[A-Z]{2}\d{4}\/\d{4,8})(?=$|[^\w/])/gi;
  const numberKey = value => value.replace(/[–—−]/g, '-').replace(/\s+/g, '').toUpperCase();
  const reference = /^\d+(?:[-.]\d+)*(?:\/\d+(?:[-.]\d+)*)?\s*\/\s*[A-Z]{2}\d+\s*\/\s*[A-Z]{2}$/i;
  const stamp = /^(?:dau nhan don|receiving stamp)\b/;
  const stampEnd = /^(?:nguon goc don|don tach|divisional application|industrial design resulting|title of industrial design|ten kieu dang|nguoi nop don|applicant\b)/;
  const stampOffice = /^(?:cuc so huu tri tue|national office of intellectual property)\s*[/：:]?$/;
  const stampNumber = /^(?:so don\s*[/：:]|apl\.?\s*no\.?\b)/;
  const vietnameseStamp = /^(?:ngay\s*[/：:]|cuc so huu tri tue\b)/;
  const continuation = {
    sodon: /^(?:apl\.?\s*no\.?|application (?:number|no\.?))\s*[:：]?\s*$/,
    ngaynop: /^(?:date|filing date|date of filing)\s*[:：]?\s*$/
  };

  function date(value, vietnamese) {
    let match = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(value);
    let year, month, day;
    if (match) {
      [, year, month, day] = match;
    } else {
      match = /\b(\d{1,2})\s*(?:[/.\-]|thang)\s*(\d{1,2})\s*(?:[/.\-]|nam)\s*(\d{4})\b/.exec(fold(value));
      if (!match) return '';
      [, day, month, year] = match;
      if (!vietnamese && +day <= 12 && +month <= 12 && +day !== +month) return '';
      if (!vietnamese && +month > 12 && +day <= 12) [day, month] = [month, day];
    }
    const iso = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
    const parsed = new Date(iso + 'T00:00:00Z');
    return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === iso ? iso : '';
  }

  function fieldValue(key, value, vietnamese) {
    if (key === 'ma') return reference.test(value) ? numberKey(value) : '';
    if (dateKeys.has(key)) return date(value, vietnamese);
    if (key === 'sobang') return /^(?:3[-–—]\d{4,9}(?:-\d{3})?|\d{3,9})$/.test(value) ? numberKey(value) : '';
    if (key === 'locarno') {
      const classes = value.replace(/^(?:cl\.|class(?:es)?|nhóm)\s*/i, '').trim();
      return /^\d{1,2}\s*[-.–—]\s*\d{2}(?:\s*[,;]\s*\d{1,2}\s*[-.–—]\s*\d{2})*$/.test(classes)
        ? classes.replace(/\s*[-.–—]\s*/g, '-').replace(/\s*([,;])\s*/g, '$1 ') : '';
    }
    if (key === 'phuongan' || key === 'soanh') return /^(\d{1,4})(?:\s+(?:phuong an|anh|ban ve|variants?|images?|views?))?$/.exec(fold(value))?.[1] || '';
    return /\p{L}/u.test(value) && value.length <= 1800 && !/^\[.*\]$/.test(value) ? value : '';
  }

  function parse(pages) {
    const found = new Map(labels.map(field => [field.key, new Map()]));
    for (const page of pages) {
      const source = page.lines.map(line => line.normalize('NFC').replace(/\s+/g, ' ').trim()).filter(Boolean);
      const lines = source.map(line => line.replace(prefix, ''));
      let section = '';
      let stampLine = -Infinity;
      let stampIsVietnamese = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i], low = fold(line);
        if (stamp.test(low)) {
          stampLine = i;
          stampIsVietnamese = /^dau nhan don\b/.test(low);
        } else if (stampOffice.test(low) &&
            lines.slice(i + 1, i + 9).some(candidate => stampNumber.test(fold(candidate)))) {
          // The stamp overlay can follow unrelated sections in PDF text order.
          stampLine = i;
          stampIsVietnamese ||= vietnameseStamp.test(low);
        }
        else if (stampEnd.test(low.replace(/^[☐☒✓]\s*/, ''))) stampLine = -Infinity;
        if (/^(?:yeu cau huong quyen uu tien|quyen uu tien|claim(?:ed)? priority|priority claim)\b/.test(low)) section = 'priority';
        else if (byKey.get('chudon').re.test(low)) section = 'applicant';
        else if (/^(?:tac gia|inventor|designer|dai dien|representative|tai lieu|phi|chu ky)\b/.test(low)) section = '';

        const candidates = labels.map(field => [field, field.re.exec(low)]);
        const inid = /^\((21|22|51)\)/.exec(source[i])?.[1];
        const codedField = byKey.get({ '21': 'sodon', '22': 'ngaynop', '51': 'locarno' }[inid]);
        if (codedField && !codedField.re.test(low)) candidates.push([codedField, ['']]);
        if (reference.test(line)) candidates.push([byKey.get('ma'), ['']]);
        const stampDate = i - stampLine <= 16 && i > stampLine
          ? /^(?:date\b\s*[:：]?\s*|ngay\s*[/：:]\s*(?:date\b\s*[:：]?\s*)?)/.exec(low) : null;
        if (stampDate && vietnameseStamp.test(low)) stampIsVietnamese = true;
        if (stampDate) candidates.push([byKey.get('ngaynop'), stampDate, stampIsVietnamese]);
        if (section === 'applicant') {
          candidates.push([byKey.get('chudon'), /^(?:ten day du|ho va ten|name)\s*[:：]\s*/.exec(low)]);
          candidates.push([byKey.get('diachi'), /^(?:dia chi|address)\s*[:：]\s*/.exec(low)]);
        }
        for (const [field, match, localDate] of candidates) {
          if (!match || section === 'priority') continue;
          let inline = line.slice(match[0].length).trim();
          // D03 prints a superscript footnote after the classification label.
          if (field.key === 'locarno' && /^\d{1,2}$/.test(inline) && /^[\d]{1,2}\s*[-.–—]\s*\d{2}/.test(lines[i + 1] || '')) inline = '';
          // A bare applicant heading introduces a section rather than a name.
          if (field.key === 'chudon' && section === 'applicant' && !inline && !/[:：]$/.test(line)) continue;
          let nextIndex = i + 1;
          if (continuation[field.key]?.test(fold(lines[nextIndex] || ''))) nextIndex++;
          const next = lines[nextIndex] || '';
          const nextValue = field.key === 'ngaynop' && stampDate
            ? next.replace(/^date\b\s*[:：]?\s*/i, '') : next;
          const value = inline || (!boundary.test(fold(nextValue)) && !labels.some(label => label.re.test(fold(nextValue))) ? nextValue : '');
          const values = field.key === 'sodon'
            ? [...value.matchAll(numbers)].map(match => numberKey(match[1]))
            : [fieldValue(field.key, value, localDate ?? (inid === '22' || /^ngay\b/.test(low)))].filter(Boolean);
          const options = found.get(field.key);
          for (const parsed of values) {
            if (!options.has(fold(parsed))) {
              const excerpt = source.slice(i, inline ? i + 1 : nextIndex + 1).join('\n');
              options.set(fold(parsed), { value: parsed, page: page.page, excerpt, ocr: Boolean(page.ocr) });
            }
          }
        }
      }
    }
    return labels.flatMap(({ key, label }) => {
      const options = [...found.get(key).values()];
      return options.length ? [{ key, label, options }] : [];
    });
  }

  function conflicts(fields, caseNumber) {
    const numbers = fields.find(field => field.key === 'sodon')?.options || [];
    return numbers.length > 1 || numbers.some(({ value }) => /^(?:[12]-|PCT\/)/i.test(value) ||
      (caseNumber.trim() && numberKey(value) !== numberKey(caseNumber)));
  }

  return { parse, conflicts };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = DesignPdfFields;
