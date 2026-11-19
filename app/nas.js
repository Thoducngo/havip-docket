'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { networkInterfaces } = require('node:os');
const { createApp } = require('./server');
const { createLicense } = require('./online-license');

const host = process.env.DOCKET_HOST;
const subnet = process.env.DOCKET_SUBNET;
const port = Number(process.env.DOCKET_PORT || 19001);
if (!process.env.DOCKET_RUNTIME || !Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('Thiếu thư mục dữ liệu hoặc cổng app không hợp lệ.');
}
if (Boolean(host) !== Boolean(subnet)) throw new Error('Cần cấu hình cả địa chỉ NAS và dải mạng nội bộ.');
if (host && !Object.values(networkInterfaces()).flat().some(item => item.address === host && !item.internal)) {
  throw new Error('Địa chỉ đã cấu hình không có trên máy chủ.');
}
const runtime = path.resolve(process.env.DOCKET_RUNTIME);
const enabled = process.env.LICENSE_ENABLED !== 'false';
const required = ['records/kdcn/source.json', 'records/kdcn/report.json'];
if (!enabled) required.push('activation.json');
for (const file of required) {
  if (!fs.statSync(path.join(runtime, file), { throwIfNoEntry: false })?.isFile()) throw new Error('Thiếu cấu hình hoặc dữ liệu đối chiếu.');
}
if (process.env.DOCKET_DISABLE_ORIGINAL_EXCEL !== 'true') throw new Error('Cần tắt xuất Excel gốc trên NAS.');

async function main() {
  const onlineLicense = enabled ? createLicense({ runtime }) : undefined;
  const server = createApp({
    activationFile: path.join(runtime, 'activation.json'),
    dataDir: path.join(runtime, 'session'),
    productionDataDir: path.join(runtime, 'records'),
    lan: host ? { address: host, subnet } : undefined,
    nasMode: true,
    disableOriginalExcel: true,
    onlineLicense,
    backupArchive: process.env.DOCKET_BACKUP_ARCHIVE,
  });
  if (onlineLicense) {
    server.once('close', onlineLicense.close);
    await onlineLicense.start();
  }
  server.listen(port, host ? '0.0.0.0' : '127.0.0.1', () => {
    console.log('HAVIP Docket đang chạy tại ' + (host || '127.0.0.1') + ':' + port);
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => server.close());
}

main().catch(error => {
  console.error('Không thể khởi động Havip Docket NAS.', error.code || error.message);
  process.exitCode = 1;
});
