import { createConnection, isIPv4 } from 'node:net';
import { readFile, stat } from 'node:fs/promises';

const [host, file] = process.argv.slice(2);
const privatePrinter = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/;
if (!host || !isIPv4(host) || !privatePrinter.test(host) || !file) {
  throw new Error('Usage: node print-wifi-vouchers.mjs PRIVATE_PRINTER_IP voucher-codes.txt');
}
if ((await stat(file)).size > 700) throw new Error('Use a voucher codes file downloaded from the workspace.');
const codes = (await readFile(file, 'utf8')).trim().split(/\r?\n/);
if (codes.length > 25 || codes.some(code => !/^AN[A-F0-9]{12}$/.test(code))) throw new Error('Voucher file contains invalid codes.');
const data = '\x1b@' + codes.map(code => `African Network Wi-Fi\nUsername and password\n${code}\n\n`).join('') + '\n\n';
await new Promise((resolve, reject) => {
  const client = createConnection({ host, port: 9100 });
  client.setTimeout(8000, () => client.destroy(new Error('Printer connection timed out.')));
  client.once('error', reject);
  client.once('connect', () => client.end(data));
  client.once('close', hadError => { if (!hadError) resolve(); });
});
console.log(`Sent ${codes.length} vouchers to the printer.`);
