'use strict';
// Shared by the browser and server so defaults remain consistent.
const CountryRules = (() => {
  function isVietnamApplication(value) {
    return /^3-20\d{2}-\d+(?=$|[\s,;/])/.test(String(value ?? '').trim());
  }
  function withDefault(record) {
    return !String(record.nuoc ?? '').trim() && isVietnamApplication(record.sodon)
      ? { ...record, nuoc: 'Việt Nam' }
      : record;
  }
  return { isVietnamApplication, withDefault };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = CountryRules;
