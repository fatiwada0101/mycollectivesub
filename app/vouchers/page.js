'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '../context/AuthContext';
import { useBranding } from '../context/BrandingContext';
import { supabase } from '../../lib/supabase';
import { getGuestVouchers, enableGuestSession } from '../../lib/guest-vouchers.js';
import BottomNav from '../components/BottomNav';
import PendingPaymentBanner from '../components/PendingPaymentBanner';
import ReceiptModal from '../components/ReceiptModal';
import {
  ChevronLeftIcon,
  ShieldIcon,
  WifiIcon,
  CheckIcon,
  ArrowUpRightIcon,
  ReceiptIcon,
  DownloadIcon,
} from '../components/Icons';


export default function VouchersPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const { appName } = useBranding();
  const [vouchers, setVouchers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [copiedCode, setCopiedCode] = useState('');
  const [selectedReceiptVoucher, setSelectedReceiptVoucher] = useState(null);
  const [toast, setToast] = useState('');
  const [networkInfo, setNetworkInfo] = useState({
    hotspot_url: 'hotspot.mycollectivesub.net',
    wifi_ssid: 'My Collective Sub Wi-Fi',
  });

  useEffect(() => {
    fetch('/api/settings/public')
      .then(r => r.json())
      .then(d => {
        if (d?.mikrotik) {
          setNetworkInfo({
            hotspot_url: d.mikrotik.hotspot_url || 'hotspot.mycollectivesub.net',
            wifi_ssid: d.mikrotik.wifi_ssid || 'My Collective Sub Wi-Fi',
          });
        }
      })
      .catch(() => {});
  }, []);

  const formatPrice = (amount) =>
    '₦' +
    Number(amount || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  const showToast = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3000);
  };

  useEffect(() => {
    if (authLoading) return;
    enableGuestSession();

    const loadVouchers = async () => {
      const localList = getGuestVouchers().map((item, idx) => ({
        id: `local-${item.code}-${idx}`,
        voucher_code: item.code,
        profile_name: item.plan || 'Wi-Fi Pass',
        price: item.price || 0,
        created_at: item.purchasedAt ? new Date(item.purchasedAt).toISOString() : new Date().toISOString(),
        is_used: !!item.isUsed,
        payment_method: item.isFallback ? 'Backup Pool' : 'Saved on Device',
        is_local: true,
      }));

      if (!user) {
        setVouchers(localList);
        setLoading(false);
        return;
      }

      try {
        const { data, error } = await supabase
          .from('vouchers')
          .select('*')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false });

        if (error) throw error;
        const dbList = data || [];
        const dbCodes = new Set(dbList.map(v => String(v.voucher_code || '').trim().toUpperCase()));
        const extraLocal = localList.filter(v => !dbCodes.has(String(v.voucher_code || '').trim().toUpperCase()));
        setVouchers([...dbList, ...extraLocal]);
      } catch (err) {
        console.error('Error fetching vouchers:', err);
        setVouchers(localList);
      } finally {
        setLoading(false);
      }
    };

    loadVouchers();
    window.addEventListener('active_voucher_updated', loadVouchers);
    window.addEventListener('storage', loadVouchers);
    return () => {
      window.removeEventListener('active_voucher_updated', loadVouchers);
      window.removeEventListener('storage', loadVouchers);
    };
  }, [authLoading, user]);

  const copyCode = (code) => {
    navigator.clipboard.writeText(code);
    setCopiedCode(code);
    showToast(`Voucher code ${code} copied!`);
    setTimeout(() => setCopiedCode(''), 2000);
  };

  if (authLoading) {
    return (
      <div className="app-shell">
        <div style={{ textAlign: 'center', padding: '80px 20px', color: 'var(--text-muted)' }}>
          Loading saved passes...
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      {/* Screen Topbar */}
      <div className="screen-topbar">
        <button
          className="circle-icon-btn"
          onClick={() => router.push('/dashboard')}
          aria-label="Back to dashboard"
        >
          <ChevronLeftIcon size={20} color="#121217" />
        </button>

        <h1 className="screen-title">My Wi-Fi Passes</h1>

        <div style={{ width: '40px' }} />
      </div>

      {/* Sub-header info */}
      <div style={{ marginBottom: '18px' }}>
        <p style={{ fontSize: '13px', color: 'var(--text-muted)', margin: 0 }}>
          {user
            ? <>Your active hotspot passes for <strong>{networkInfo.wifi_ssid}</strong>.</>
            : <>Your hotspot passes saved on this device for <strong>{networkInfo.wifi_ssid}</strong> (persists across refresh).</>}
        </p>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px', fontSize: '11.5px', color: '#0E533E', fontWeight: 700 }}>
          <span>🌐 Hotspot Portal:</span>
          <span style={{ fontFamily: 'monospace' }}>http://{networkInfo.hotspot_url}</span>
        </div>
        {!user && (
          <div style={{
            marginTop: '10px',
            padding: '10px 14px',
            borderRadius: '14px',
            background: '#E7F1E8',
            border: '1px solid #D2E4D6',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            flexWrap: 'wrap',
            fontSize: '12px',
            color: '#0B4533',
          }}>
            <span style={{ fontWeight: 700 }}>Guest passes stay saved in this browser even after refresh.</span>
            <button
              type="button"
              onClick={() => router.push('/auth')}
              style={{
                background: 'linear-gradient(135deg, #0B4533 0%, #176B50 100%)',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '999px',
                padding: '6px 12px',
                fontSize: '11px',
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              Sign In to Sync →
            </button>
          </div>
        )}
      </div>

      <PendingPaymentBanner showManualRecovery={true} onVoucherRecovered={() => showToast('✅ Paid pass recovered & added to your passes!')} />

      {/* Vouchers List */}
      {loading ? (
        <div className="pass-card-modern" style={{ textAlign: 'center', padding: '36px' }}>
          <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>Loading saved vouchers...</p>
        </div>
      ) : vouchers.length === 0 ? (
        <div
          className="pass-card-modern"
          style={{ textAlign: 'center', padding: '40px 20px' }}
        >
          <div
            style={{
              width: '60px',
              height: '60px',
              borderRadius: '20px',
              background: '#E7F1E8',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 16px',
            }}
          >
            <WifiIcon size={28} color="#176B50" />
          </div>
          <h3 style={{ fontSize: '17px', fontWeight: 800, color: 'var(--text-primary)' }}>
            No Vouchers Found
          </h3>
          <p style={{ fontSize: '13px', color: 'var(--text-muted)', marginTop: '4px', marginBottom: '20px' }}>
            You haven&apos;t purchased any hotspot passes yet.
          </p>
          <button
            onClick={() => router.push('/packages')}
            style={{
              background: '#141417',
              color: '#FFFFFF',
              borderRadius: '999px',
              padding: '12px 24px',
              fontSize: '13.5px',
              fontWeight: 800,
              border: 'none',
              cursor: 'pointer',
            }}
          >
            Browse Wi-Fi Passes ↗
          </button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginBottom: '24px' }}>
          {vouchers.map((v) => (
            <div
              key={v.id}
              className="pass-card-modern"
              style={{ padding: '20px' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '14px' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: '16px', fontWeight: 800, color: 'var(--text-primary)' }}>
                    {v.profile_name || 'Wi-Fi Hotspot Pass'}
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>
                    {v.created_at ? new Date(v.created_at).toLocaleDateString() : 'Active'} • {formatPrice(v.price)}
                  </div>
                </div>

                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    padding: '4px 10px',
                    borderRadius: '999px',
                    background: v.is_used ? '#F4F5F8' : '#E7F1E8',
                    color: v.is_used ? '#8E8E93' : '#0E533E',
                    whiteSpace: 'nowrap',
                    flexShrink: 0,
                  }}
                >
                  {v.is_used ? '● Used' : '● Ready to Connect'}
                </span>
              </div>

              {/* Code Box */}
              <div
                style={{
                  background: '#F4F5F8',
                  borderRadius: '16px',
                  padding: '12px 16px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <span style={{ fontSize: '10.5px', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    Router PIN Code
                  </span>
                  <div style={{ fontFamily: 'monospace', fontSize: '18px', fontWeight: 900, letterSpacing: '2px', color: 'var(--text-primary)' }}>
                    {v.voucher_code}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  {!v.is_used && (
                    <a
                      href={`http://${networkInfo.hotspot_url}/login?username=${encodeURIComponent(v.voucher_code)}&password=${encodeURIComponent(v.voucher_code)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        padding: '8px 12px',
                        background: 'linear-gradient(135deg, #0B4533 0%, #176B50 100%)',
                        color: '#FFFFFF',
                        borderRadius: '999px',
                        fontSize: '12px',
                        fontWeight: 700,
                        textDecoration: 'none',
                        border: 'none',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                        boxShadow: '0 2px 8px rgba(23, 107, 80, 0.3)'
                      }}
                      title={`Connect to ${networkInfo.wifi_ssid} and auto-login`}
                    >
                      🚀 Connect
                    </a>
                  )}

                  <button
                    type="button"
                    onClick={() => router.push(`/vouchers/status?code=${encodeURIComponent(v.voucher_code)}`)}
                    style={{
                      padding: '8px 12px',
                      background: '#FFFFFF',
                      color: '#0E533E',
                      borderRadius: '999px',
                      fontSize: '12px',
                      fontWeight: 700,
                      border: '1.5px solid #D2E4D6',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4
                    }}
                    title="Track live session countdown and data used"
                  >
                    ⏱️ Timer
                  </button>

                  <button
                    type="button"
                    onClick={() => setSelectedReceiptVoucher(v)}
                    style={{
                      padding: '8px 11px',
                      background: '#FFFFFF',
                      color: '#0F172A',
                      borderRadius: '999px',
                      fontSize: '12px',
                      fontWeight: 700,
                      border: '1.5px solid #E2E8F0',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
                    }}
                    title="Download or Print Receipt (PDF & Image)"
                  >
                    <ReceiptIcon size={14} color="#0F172A" />
                    <span>Receipt</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => copyCode(v.voucher_code)}
                    style={{
                      padding: '8px 14px',
                      background: copiedCode === v.voucher_code ? '#176B50' : '#0B4533',
                      color: '#FFFFFF',
                      borderRadius: '999px',
                      fontSize: '12px',
                      fontWeight: 700,
                      border: 'none',
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    {copiedCode === v.voucher_code ? '✓ Copied' : 'Copy PIN'}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Pass Receipt Modal */}
      {selectedReceiptVoucher && (
        <ReceiptModal
          isOpen={!!selectedReceiptVoucher}
          onClose={() => setSelectedReceiptVoucher(null)}
          type="pass"
          data={{
            plan_name: selectedReceiptVoucher.profile_name || 'Wi-Fi Access Pass',
            voucher_code: selectedReceiptVoucher.voucher_code,
            price: selectedReceiptVoucher.price,
            payment_method: selectedReceiptVoucher.payment_method || 'Online Payment',
            created_at: selectedReceiptVoucher.created_at,
            is_used: selectedReceiptVoucher.is_used,
            user_email: user?.email || '',
          }}
          brandName={appName}
          wifiSsid={networkInfo.wifi_ssid}
          hotspotUrl={networkInfo.hotspot_url}
        />

      )}

      <BottomNav />
      {toast && <div className="toast show">{toast}</div>}
    </div>
  );
}

