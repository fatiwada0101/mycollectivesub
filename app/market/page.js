'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRightIcon, GlobeIcon, ReceiptIcon, SearchIcon, TicketIcon, WifiIcon } from '../components/Icons';
import { PlatformFooter, PlatformHeader } from '../components/PlatformShell';
import { closestMarketCity, marketCities, monthlyFee, operatorBilling } from '../components/operatorRegistration';
import { haptic } from '../../lib/haptics';

export default function MarketPage() {
  const [country, setCountry] = useState('NG');
  const [city, setCity] = useState('');
  const [area, setArea] = useState({ country: 'NG', city: '' });
  const [locating, setLocating] = useState(false);
  const [message, setMessage] = useState('');
  const [catalog, setCatalog] = useState({ loading: true, offers: [] });
  const [retry, setRetry] = useState(0);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('');
  const locationAttempt = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    setCatalog({ loading: true, offers: [] });
    const params = new URLSearchParams(area);
    fetch(`/api/market?${params}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('The voucher market could not be loaded.');
        const payload = await response.json();
        if (!controller.signal.aborted) setCatalog({ ...payload, loading: false });
      }).catch(error => { if (!controller.signal.aborted) setCatalog({ loading: false, offers: [], error: error.message }); });
    return () => controller.abort();
  }, [area, retry]);

  function useManualArea(nextCountry, nextCity) {
    haptic();
    locationAttempt.current++;
    setLocating(false);
    setArea({ country: nextCountry, city: nextCity });
    setMessage('');
  }

  function applyFilters(event) {
    event.preventDefault();
    useManualArea(country, city.trim());
  }

  function useLocation() {
    haptic();
    if (!navigator.geolocation) {
      setMessage('Location is unavailable. Choose your country and city instead.');
      return;
    }
    setLocating(true);
    setMessage('');
    const attempt = ++locationAttempt.current;
    function receiveLocation({ coords }) {
      if (attempt !== locationAttempt.current) return;
      const match = closestMarketCity(coords.latitude, coords.longitude);
      setLocating(false);
      if (!match || coords.accuracy > 20000) {
        setMessage('Your location is too broad to select a city reliably. Choose your country and city below.');
        return;
      }
      setCountry(match.country);
      haptic('success');
      setCity(match.name);
      setArea({ country: match.country, city: match.name });
      setMessage(`Closest supported city: ${match.name}, ${operatorBilling[match.country].country}. You can change it below.`);
    }
    function unavailable() {
      if (attempt !== locationAttempt.current) return;
      setLocating(false);
      setMessage('We could not access your location. Enter your city to continue.');
    }
    navigator.geolocation.getCurrentPosition(receiveLocation, problem => {
      if (attempt !== locationAttempt.current) return;
      if (problem.code === 1) unavailable();
      else navigator.geolocation.getCurrentPosition(receiveLocation, unavailable, { timeout: 4500, maximumAge: 120000 });
    }, { enableHighAccuracy: true, timeout: 6500, maximumAge: 0 });
  }

  const countryName = operatorBilling[area.country].country;
  const place = area.city ? `${area.city}, ${countryName}` : countryName;
  const suggestedCities = marketCities.filter(item => item.country === country);
  const offers = catalog.offers.filter(offer => `${offer.title} ${offer.network}`.toLowerCase().includes(search.trim().toLowerCase()));
  if (sort === 'low') offers.sort((a, b) => a.price - b.price);
  if (sort === 'high') offers.sort((a, b) => b.price - a.price);

  return (
    <div className="an-site">
      <PlatformHeader />
      <main className="an-container an-inner-page an-market-native">
        <section className="an-market-intro" aria-labelledby="market-title">
          <div>
            <h1 id="market-title">Wi-Fi voucher market</h1>
            <p>Find prepaid Wi-Fi for your area. Buy as a guest and get your code after payment clears.</p>
          </div>
          <Link href="/market/checkout" className="an-button an-button-secondary" onClick={() => haptic()}><ReceiptIcon size={19} /> My orders</Link>
        </section>
        <form className="an-card an-location-bar" onSubmit={applyFilters}>
          <div className="an-market-location-heading"><GlobeIcon size={20} /><h2>Find Wi-Fi near you</h2></div>
          <label>Country
            <select aria-label="Country" value={country} onChange={event => { setCountry(event.target.value); setCity(''); useManualArea(event.target.value, ''); }}>
              <option value="NG">Nigeria</option>
              <option value="NE">Niger</option>
            </select>
          </label>
          <label>City or area
            <input value={city} onChange={event => {
              setCity(event.target.value);
              if (locating) { locationAttempt.current++; setLocating(false); }
            }} placeholder={country === 'NE' ? 'e.g. Niamey' : 'e.g. Abuja'} list="market-cities" maxLength={90} />
          </label>
          <datalist id="market-cities">{suggestedCities.map(item => <option key={item.name} value={item.name} />)}</datalist>
          <button className="an-button an-button-primary"><SearchIcon size={16} /> Find vouchers</button>
          <button type="button" className="an-button an-button-secondary" onClick={useLocation} disabled={locating}>
            <GlobeIcon size={17} /> {locating ? 'Finding location…' : 'Use my location'}
          </button>
          <div className="an-market-cities" aria-label="Suggested cities">
            {suggestedCities.map(item => (
              <button key={item.name} type="button" aria-pressed={area.country === country && area.city === item.name}
                onClick={() => { setCity(item.name); useManualArea(country, item.name); }}>{item.name}</button>
            ))}
          </div>
          {message && <p className="an-location-note" role="status">{message}</p>}
        </form>

        <section className="an-section an-market-store" aria-labelledby="nearby-title">
          <div className="an-section-heading"><h2 id="nearby-title">Wi-Fi in {place}</h2></div>
          {catalog.loading ? <div className="an-market-loading" role="status"><p>Finding vouchers…</p><div aria-hidden="true"><i /><i /><i /></div></div> : catalog.error ? (
            <div className="an-empty an-actions"><p role="status">{catalog.error}</p><button type="button" className="an-text-link" onClick={() => setRetry(value => value + 1)}>Try again</button></div>
          ) : catalog.offers.length ? <>
            <div className="an-card an-market-catalog-tools">
              <label>Search offers<input type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>
              <label>Sort by<select value={sort} onChange={event => setSort(event.target.value)}><option value="">Market order</option><option value="low">Lowest price</option><option value="high">Highest price</option></select></label>
              <p role="status">{offers.length} offers</p>
            </div>
            {!offers.length && <p className="an-empty">No offers match your search.</p>}
            <div className="an-market-ticket-grid">{offers.map(offer => (
              <article className="an-card an-market-ticket" key={offer.id}>
                <span className="an-icon-tile"><TicketIcon size={21} /></span>
                <div><h3>{offer.title}</h3><p>{offer.network}</p><p className="an-market-place"><WifiIcon size={15} />{offer.city}</p></div>
                <div className="an-market-ticket-price"><strong>{monthlyFee(offer.country, offer.price)}</strong>
                  <Link className="an-button an-button-primary" aria-label={`Buy ${offer.title} from ${offer.network}`} onClick={() => haptic()} href={`/market/checkout?offer=${encodeURIComponent(offer.id)}&country=${offer.country}`}>Buy voucher <ArrowUpRightIcon size={15} /></Link></div>
              </article>
            ))}</div>
          </> : <div className="an-card an-market-empty">
            <span className="an-icon-tile"><GlobeIcon size={24} /></span>
            <div><h3>No vouchers available in this area</h3>
              <p>{catalog.available === false ? 'Online market payments are not configured yet.' : 'Available offers appear when operators enable checkout and add stock.'}</p></div>
            <Link href="/operators#registration" className="an-text-link">Register a network <ArrowUpRightIcon size={16} /></Link>
          </div>}
        </section>
      </main>
      <PlatformFooter />
    </div>
  );
}
