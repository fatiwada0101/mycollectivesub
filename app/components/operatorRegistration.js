export const operatorBilling = {
  NG: { country: 'Nigeria', currency: 'NGN', amount: 9900, method: 'Flutterwave' },
  NE: {
    country: 'Niger',
    currency: 'XOF',
    amount: 9900,
    method: 'Manual verification',
    recipients: [
      { method: 'MyNITA', name: 'African Network', number: '+2279015699745' },
      { method: 'Amanata', name: 'African Network', number: '+2277067655061' },
    ],
  },
};

export function monthlyFee(country, amount = operatorBilling[country].amount) {
  return country === 'NE'
    ? `${Number(amount).toLocaleString('en-GB')} F CFA`
    : `₦${Number(amount).toLocaleString('en-NG')}`;
}

// These city centres are used only to suggest a search area on the buyer's device.
export const marketCities = [
  { country: 'NG', name: 'Abuja', lat: 9.08, lon: 7.49 },
  { country: 'NG', name: 'Ibadan', lat: 7.38, lon: 3.90 },
  { country: 'NG', name: 'Kano', lat: 12.00, lon: 8.52 },
  { country: 'NG', name: 'Katsina', lat: 12.99, lon: 7.60 },
  { country: 'NG', name: 'Lagos', lat: 6.52, lon: 3.38 },
  { country: 'NG', name: 'Port Harcourt', lat: 4.82, lon: 7.05 },
  { country: 'NE', name: 'Agadez', lat: 16.97, lon: 7.99 },
  { country: 'NE', name: 'Maradi', lat: 13.50, lon: 7.10 },
  { country: 'NE', name: 'Niamey', lat: 13.51, lon: 2.11 },
  { country: 'NE', name: 'Tahoua', lat: 14.89, lon: 5.27 },
  { country: 'NE', name: 'Zinder', lat: 13.81, lon: 8.99 },
];

export function closestMarketCity(latitude, longitude) {
  let match = null;
  let nearestDistance = 60;
  const radians = Math.PI / 180;
  for (const city of marketCities) {
    const dLat = (latitude - city.lat) * radians;
    const dLon = (longitude - city.lon) * radians;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(latitude * radians) * Math.cos(city.lat * radians) * Math.sin(dLon / 2) ** 2;
    const distance = 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
    if (distance < nearestDistance) {
      match = city;
      nearestDistance = distance;
    }
  }
  return match;
}

const draftFields = {
  businessName: 100,
  email: 160,
  city: 90,
  description: 300,
  routerName: 100,
  deviceAddress: 253,
  model: 100,
  serial: 100,
};

function isDeviceAddress(value) {
  if (!value || /[\s/\\?#@]/.test(value)) return false;
  if (value.includes(':') && !/^\[[\da-f:.]+\]$/i.test(value)) return false;
  try {
    const address = new URL(`http://${value}`);
    return Boolean(address.hostname) && !address.port && !address.username && !address.password;
  } catch {
    return false;
  }
}

export function operatorRegistration(data) {
  if (!data || !['NG', 'NE'].includes(data.country)) throw new Error('Select Nigeria or Niger.');
  const details = Object.fromEntries(
    Object.entries(draftFields).map(([field, maxLength]) => [field, typeof data[field] === 'string' ? data[field].trim().slice(0, maxLength) : '']),
  );
  if (!details.businessName || !details.city || !details.routerName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.email)) {
    throw new Error('Enter a business name, valid email, city and router name.');
  }
  if (details.deviceAddress && !isDeviceAddress(details.deviceAddress)) {
    throw new Error('Enter a router IP address or hostname without a URL or port.');
  }
  return { ...details, country: data.country, optedIn: data.optedIn === true };
}
