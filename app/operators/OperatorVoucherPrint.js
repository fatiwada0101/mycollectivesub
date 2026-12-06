'use client';

import { useState } from 'react';

const printerService = '000018f0-0000-1000-8000-00805f9b34fb';
const printerCharacteristic = '00002af1-0000-1000-8000-00805f9b34fb';
const voucherCode = /^AN[A-F0-9]{12}$/;

export function downloadOperatorFile(data, filename, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function voucherPdf(batch) {
  const [{ jsPDF }, { default: QRCode }] = await Promise.all([import('jspdf'), import('qrcode')]);
  const doc = new jsPDF({ format: 'a4', unit: 'mm' });
  for (const [index, code] of batch.codes.entries()) {
    if (index && index % 10 === 0) doc.addPage();
    const x = 12 + (index % 2) * 94;
    const y = 13 + Math.floor((index % 10) / 2) * 53;
    doc.roundedRect(x, y, 90, 48, 3, 3);
    doc.setFontSize(11);
    doc.text(doc.splitTextToSize(batch.title, 53).slice(0, 2), x + 5, y + 9);
    doc.setFontSize(9);
    doc.text('Wi-Fi username & password', x + 5, y + 27);
    doc.setFont('courier', 'bold');
    doc.text(code, x + 5, y + 35);
    doc.setFont('helvetica', 'normal');
    const image = await QRCode.toDataURL(code, { margin: 1, width: 160 });
    doc.addImage(image, 'PNG', x + 62, y + 12, 24, 24);
  }
  doc.save(`african-network-${batch.id.slice(0, 8)}.pdf`);
}

export default function OperatorVoucherPrint({ batch }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [service, setService] = useState(printerService);
  const [characteristic, setCharacteristic] = useState(printerCharacteristic);
  const codes = batch.codes.filter(code => voucherCode.test(code));

  async function bluetooth() {
    if (!navigator.bluetooth) { setStatus('Web Bluetooth is unavailable in this browser. Use PDF or network printing.'); return; }
    setBusy(true);
    setStatus('');
    let device;
    try {
      device = await navigator.bluetooth.requestDevice({ filters: [{ services: [service.trim()] }] });
      const gatt = await device.gatt.connect();
      const selectedService = await gatt.getPrimaryService(service.trim());
      const writer = await selectedService.getCharacteristic(characteristic.trim());
      const receipt = new TextEncoder().encode('\x1b@' + codes.map(code => `African Network Wi-Fi\nUsername and password\n${code}\n\n`).join('') + '\n\n');
      for (let offset = 0; offset < receipt.length; offset += 20) {
        const bytes = receipt.slice(offset, offset + 20);
        if (writer.properties.write) await writer.writeValueWithResponse(bytes);
        else await writer.writeValueWithoutResponse(bytes);
      }
      setStatus('Voucher data sent to printer.');
    } catch { setStatus('Could not send to this printer. Check the printer UUIDs and Bluetooth permissions.'); }
    finally { device?.gatt?.disconnect(); setBusy(false); }
  }

  return <details className="an-router-guide">
    <summary>QR, PDF, and thermal printing</summary>
    <div className="an-form-card">
      <div className="an-actions">
        <button type="button" disabled={busy} className="an-button an-button-secondary" onClick={async () => {
          setBusy(true);
          try { await voucherPdf(batch); setStatus('Voucher PDF downloaded.'); }
          catch { setStatus('Could not build the voucher PDF.'); }
          finally { setBusy(false); }
        }}>Download QR tickets (PDF)</button>
        <button type="button" disabled={!codes.length || busy} className="an-button an-button-secondary" onClick={bluetooth}>Print via Bluetooth</button>
      </div>
      <details><summary>Bluetooth printer settings</summary>
        <label>Printer service UUID<input value={service} onChange={event => setService(event.target.value)} maxLength={36} /></label>
        <label>Printer write characteristic UUID<input value={characteristic} onChange={event => setCharacteristic(event.target.value)} maxLength={36} /></label>
        <p>Use a compatible BLE ESC/POS printer. Bluetooth Classic printers need the computer or mobile device’s normal printing tools.</p>
      </details>
      <details><summary>Print to a network thermal printer</summary>
        <p>On a computer that can reach your printer, download the helper and codes, then run the command with your printer’s private IP.</p>
        <div className="an-actions"><a className="an-button an-button-secondary" href="/tools/print-wifi-vouchers.mjs" download>Download printer helper</a>
          <button type="button" disabled={!codes.length} className="an-button an-button-secondary" onClick={() => downloadOperatorFile(codes.join('\n'), 'voucher-codes.txt', 'text/plain')}>Download printer codes</button></div>
        <code>node print-wifi-vouchers.mjs 192.168.1.50 voucher-codes.txt</code>
      </details>
      {status && <p role="status">{status}</p>}
    </div>
  </details>;
}
