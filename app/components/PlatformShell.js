'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from '../context/AuthContext';
import { WifiIcon } from './Icons';

const navigation = [
  { href: '/', label: 'Overview' },
  { href: '/market', label: 'Voucher market' },
  { href: '/operators', label: 'For operators' },
];

export function PlatformWordmark() {
  return (
    <span className="an-wordmark">
      <span className="an-wordmark-icon" aria-hidden="true"><WifiIcon size={19} /></span>
      <span>african<strong>network</strong></span>
    </span>
  );
}

export function PlatformHeader({ compact = false } = {}) {
  const pathname = usePathname();
  const { user } = useAuth();
  const operatorPage = pathname === '/operators' || pathname.startsWith('/operators/');

  return (
    <header className={`an-site-header${compact ? ' an-site-header-compact' : ''}`}>
      <div className="an-container an-header-inner">
        <Link href={compact ? '/operators/dashboard' : '/'} aria-label="African Network home"><PlatformWordmark /></Link>
        {!compact && (
          <nav className="an-site-nav" aria-label="Main navigation">
            {navigation.map(({ href, label }) => (
              <Link key={href} href={href} aria-current={(pathname === href || (href === '/' && pathname === '/landing')) ? 'page' : undefined}>{label}</Link>
            ))}
          </nav>
        )}
        <Link className="an-button an-button-secondary an-header-account" href={operatorPage ? (user ? '/operators/dashboard' : '/auth?return=operators') : (user ? '/dashboard' : '/auth')}>
          {user ? (operatorPage ? (compact ? 'Dashboard' : 'Owner dashboard') : 'Dashboard') : 'Sign in'}
        </Link>
      </div>
    </header>
  );
}

export function PlatformFooter() {
  return (
    <footer className="an-site-footer">
      <div className="an-container an-footer-inner">
        <Link href="/"><PlatformWordmark /></Link>
        <nav aria-label="Footer navigation">
          <Link href="/market">Voucher market</Link>
          <Link href="/vouchers">My vouchers</Link>
          <Link href="/operators/dashboard">Router owner dashboard</Link>
          <Link href="/reseller">Reseller portal</Link>
          <Link href="/docs">API docs</Link>
          <a href="mailto:Aabaxzsulyman@gmail.com">Support</a>
        </nav>
      </div>
    </footer>
  );
}
