'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { enableGuestSession, getGuestVouchers } from '../../lib/guest-vouchers.js';
import { ActivityIcon, ArrowUpRightIcon, GlobeIcon, NetworkIcon, TicketIcon, UsersIcon, WifiIcon } from '../components/Icons';
import { PlatformFooter, PlatformHeader } from '../components/PlatformShell';
import TutorialVideoCard from '../components/TutorialVideoCard';

const features = [
  { title: 'Connect your MikroTik', description: 'Bring your own router on Starlink or another internet connection.', icon: NetworkIcon, href: '/operators#registration' },
  { title: 'Sell Wi-Fi vouchers', description: 'Offer prepaid access and help customers find your network by location.', icon: TicketIcon, href: '/market' },
  { title: 'Work with resellers', description: 'Manage agents and browse the platform’s current API documentation.', icon: UsersIcon, href: '/reseller' },
];

export default function LandingPage() {
  const router = useRouter();
  const [savedVoucher, setSavedVoucher] = useState(null);

  useEffect(() => {
    const refresh = () => setSavedVoucher(getGuestVouchers()[0] || null);
    refresh();
    window.addEventListener('active_voucher_updated', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('active_voucher_updated', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  function openDashboard() {
    enableGuestSession();
    router.push('/dashboard');
  }

  return (
    <div className="an-site">
      <PlatformHeader />
      <main className="an-container an-landing">
        <section className="an-hero" aria-labelledby="landing-title">
          <div className="an-hero-copy">
            <p className="an-eyebrow">Wi-Fi voucher platform</p>
            <h1 id="landing-title">From Starlink uplink to paying customers.</h1>
            <p>Connect your MikroTik, manage vouchers, and sell Wi-Fi access from one platform. Customers can find and buy a pass online.</p>
            <div className="an-actions">
              <Link href="/operators#registration" className="an-button an-button-inverse">Register your network <ArrowUpRightIcon size={16} /></Link>
              <a href="#tutorial" className="an-button an-button-ghost">Watch Tutorial Video (MP4)</a>
              <Link href="/market" className="an-button an-button-ghost">Find a Wi-Fi voucher</Link>
            </div>
          </div>
          <div className="an-hero-network" aria-hidden="true">
            <div className="an-network-node an-node-top"><GlobeIcon size={20} /><span>Starlink uplink</span></div>
            <div className="an-network-center"><WifiIcon size={46} /><span>MikroTik</span></div>
            <div className="an-network-node an-node-left"><TicketIcon size={20} /><span>Vouchers</span></div>
            <div className="an-network-node an-node-right"><UsersIcon size={20} /><span>Customers</span></div>
          </div>
        </section>

        <div className="an-access-bar">
          <span><WifiIcon size={19} /> {savedVoucher ? 'You have a saved Wi-Fi voucher.' : 'Already have a Wi-Fi voucher?'}</span>
          <div className="an-actions">
            {savedVoucher && <Link href="/vouchers" className="an-text-link">My saved vouchers</Link>}
            <button onClick={openDashboard} className="an-button an-button-secondary">Continue as Guest (Dashboard)</button>
          </div>
        </div>

        <TutorialVideoCard variant="landing" />

        <section className="an-section" aria-labelledby="features-title">
          <div className="an-section-heading">
            <div><p className="an-eyebrow">For network operators</p><h2 id="features-title">Run your voucher business</h2></div>
            <Link href="/docs" className="an-text-link">Developer API <ArrowUpRightIcon size={16} /></Link>
          </div>
          <div className="an-grid an-grid-three">
            {features.map(({ title, description, icon: Icon, href }) => (
              <Link key={href} href={href} className="an-card an-feature">
                <span className="an-icon-tile"><Icon size={21} /></span>
                <h3>{title}</h3>
                <p>{description}</p>
                <ArrowUpRightIcon size={17} />
              </Link>
            ))}
          </div>
        </section>

        <section className="an-section" id="plans" aria-labelledby="plans-title">
          <div className="an-section-heading">
            <div><p className="an-eyebrow">For Wi-Fi customers</p><h2 id="plans-title">African Network Wi-Fi passes</h2></div>
            <Link href="/market" className="an-text-link">Browse the voucher market <ArrowUpRightIcon size={16} /></Link>
          </div>
        </section>

        <section className="an-section an-bottom-grid" aria-labelledby="connect-title">
          <div className="an-card">
            <h2 id="connect-title">Get connected</h2>
            <ol className="an-instructions">
              <li>Join an African Network hotspot on your phone or laptop.</li>
              <li>Choose a pass and complete checkout.</li>
              <li>Enter your voucher code to connect. Track time and data in <Link href="/vouchers/status">Session status</Link>.</li>
            </ol>
          </div>
          <div className="an-card" id="support">
            <span className="an-icon-tile"><ActivityIcon size={20} /></span>
            <h2>Contact support</h2>
            <p>156 Abdullahi Sarki Mukhtar Road, Katsina</p>
            <div className="an-actions">
              <a className="an-text-link" href="tel:08123725673">08123725673</a>
              <a className="an-text-link" href="https://wa.me/2348038107462">WhatsApp</a>
              <a className="an-text-link" href="mailto:Aabaxzsulyman@gmail.com">Email</a>
            </div>
          </div>
        </section>
      </main>
      <PlatformFooter />
    </div>
  );
}
