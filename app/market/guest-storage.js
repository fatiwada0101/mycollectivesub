const tokenKey = 'african-network:market-guest:v1';
const cacheKey = 'african-network:market-orders:v1';
const tokenPattern = /^[a-f\d]{64}$/;
let database;
let tokenRequest;

function openDatabase() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('african-network-market', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('checkout');
    request.onsuccess = () => resolve(request.result);
    request.onerror = request.onblocked = () => reject(new Error('IndexedDB is unavailable.'));
  });
  return database;
}

async function read(key) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction('checkout').objectStore('checkout').get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function write(key, value) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('checkout', 'readwrite');
    transaction.objectStore('checkout').put(value, key);
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
  });
}

function localRead(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function localWrite(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

function createToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), value => value.toString(16).padStart(2, '0')).join('');
}

async function durableToken() {
  const local = localRead(tokenKey);
  try {
    const db = await openDatabase();
    const generated = await new Promise((resolve, reject) => {
      const transaction = db.transaction('checkout', 'readwrite');
      const store = transaction.objectStore('checkout');
      const request = store.get(tokenKey);
      let selected;
      request.onsuccess = () => {
        selected = tokenPattern.test(local || '') ? local : tokenPattern.test(request.result || '') ? request.result : createToken();
        store.put(selected, tokenKey);
      };
      transaction.oncomplete = () => resolve(selected);
      transaction.onabort = () => reject(transaction.error);
    });
    localWrite(tokenKey, generated);
    return generated;
  } catch {
    const current = localRead(tokenKey);
    if (tokenPattern.test(current || '')) return current;
    const generated = createToken();
    if (localWrite(tokenKey, generated)) return generated;
    throw new Error('Enable browser storage before buying a guest voucher.');
  }
}

export function marketGuestToken() {
  tokenRequest ??= durableToken().catch(error => { tokenRequest = null; throw error; });
  return tokenRequest;
}

export async function cachedMarketOrders() {
  try { return (await read(cacheKey)) || []; }
  catch {
    try { return JSON.parse(localRead(cacheKey) || '[]'); } catch { return []; }
  }
}

export async function rememberMarketOrders(orders) {
  // Retain the voucher and its status. Payment links and transfer references are fetched on demand.
  const snapshot = orders.filter(order => order.browser_order).map(({ checkout_url, transfer_reference, bank_account, ...order }) => order);
  try { await write(cacheKey, snapshot); }
  catch { localWrite(cacheKey, JSON.stringify(snapshot)); }
}
