'use client';

import { useRef, useState } from 'react';
import { DownloadIcon } from './Icons';

export const TUTORIAL_VIDEO_URL = '/tutorials/african-network-app-tutorial.mp4';
export const TUTORIAL_POSTER_URL = '/tutorials/tutorial-poster.jpg';
export const TUTORIAL_DOWNLOAD_NAME = 'African-Network-App-Tutorial.mp4';

function PlayIcon({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <polygon points="6 4 20 12 6 20 6 4" />
    </svg>
  );
}

/**
 * Reusable Watch / Download Tutorial Video (MP4) component.
 * Variants:
 *  - "landing"  : Full-width midnight-navy & crimson video showcase section for `/` and `/landing`
 *  - "operator" : MikroTicket-styled card with Watch Modal + Download MP4 inside Operator Home
 *  - "compact"  : Inline 1-row banner inside the Connect Router screen
 */
export default function TutorialVideoCard({ variant = 'operator' }) {
  const [modalOpen, setModalOpen] = useState(false);
  const inlineVideoRef = useRef(null);

  function handleWatchInline() {
    const vid = inlineVideoRef.current;
    if (vid) {
      vid.scrollIntoView({ behavior: 'smooth', block: 'center' });
      vid.play().catch(() => {});
    }
  }

  const videoModal = modalOpen ? (
    <div
      className="mt-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="African Network Setup Tutorial Video"
      onClick={(e) => {
        if (e.target === e.currentTarget) setModalOpen(false);
      }}
    >
      <div className="mt-modal-card" style={{ maxWidth: 820, width: '96vw', padding: 18 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div>
            <strong style={{ display: 'block', fontSize: '1.02rem', color: 'var(--an-ink)' }}>
              African Network Setup Tutorial (4:24)
            </strong>
            <span style={{ fontSize: '.78rem', color: 'var(--an-muted)' }}>
              New vs. Already Configured Router · Hotspot Sharing OFF · 3-Min Trial · Vouchers
            </span>
          </div>
          <button
            type="button"
            className="an-button an-button-secondary"
            style={{ padding: '6px 12px', fontSize: '.8rem' }}
            onClick={() => setModalOpen(false)}
          >
            Close
          </button>
        </div>

        <div style={{ borderRadius: 14, overflow: 'hidden', background: '#020b18', border: '1px solid rgba(148,163,184,0.22)' }}>
          <video
            src={TUTORIAL_VIDEO_URL}
            poster={TUTORIAL_POSTER_URL}
            controls
            autoPlay
            playsInline
            preload="metadata"
            style={{ width: '100%', display: 'block', maxHeight: '62vh', background: '#020b18' }}
          />
        </div>

        <div className="an-actions" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: '.76rem', color: 'var(--an-muted)' }}>
            Full HD 1080p MP4 · 14.4 MB · Works offline &amp; on WhatsApp
          </span>
          <a
            href={TUTORIAL_VIDEO_URL}
            download={TUTORIAL_DOWNLOAD_NAME}
            className="mt-cta-primary"
            style={{ width: 'auto', minHeight: 40, padding: '8px 16px', fontSize: '.84rem', textDecoration: 'none' }}
          >
            <DownloadIcon size={15} /> Download Tutorial Video (MP4)
          </a>
        </div>
      </div>
    </div>
  ) : null;

  if (variant === 'landing') {
    return (
      <section
        id="tutorial"
        className="an-section"
        aria-labelledby="tutorial-video-title"
        style={{
          borderRadius: 24,
          padding: 'clamp(22px, 3.6vw, 38px)',
          background:
            'radial-gradient(circle at 10% 15%, rgba(216,27,83,0.20), transparent 44%), radial-gradient(circle at 90% 15%, rgba(14,95,216,0.24), transparent 48%), linear-gradient(155deg, #031020 0%, #071c36 100%)',
          border: '1px solid rgba(148, 163, 184, 0.22)',
          color: '#f8fafc',
          boxShadow: '0 24px 60px rgba(2, 11, 24, 0.32)',
        }}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            gap: 'clamp(20px, 3vw, 36px)',
            alignItems: 'center',
          }}
        >
          <div style={{ display: 'grid', gap: 14 }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span
                style={{
                  fontSize: '.74rem',
                  fontWeight: 800,
                  textTransform: 'uppercase',
                  letterSpacing: '.06em',
                  padding: '5px 12px',
                  borderRadius: 999,
                  background: 'rgba(216, 27, 83, 0.22)',
                  border: '1px solid rgba(244, 63, 116, 0.5)',
                  color: '#fda4af',
                }}
              >
                Video Tutorial · 4:24 HD
              </span>
              <span
                style={{
                  fontSize: '.74rem',
                  fontWeight: 700,
                  padding: '5px 11px',
                  borderRadius: 999,
                  background: 'rgba(34, 197, 94, 0.16)',
                  border: '1px solid rgba(34, 197, 94, 0.42)',
                  color: '#4ade80',
                }}
              >
                Downloadable MP4 (14.4 MB)
              </span>
            </div>

            <h2
              id="tutorial-video-title"
              style={{ margin: 0, fontSize: 'clamp(1.5rem, 2.6vw, 2.15rem)', lineHeight: 1.15, color: '#ffffff' }}
            >
              How to Connect Your MikroTik &amp; Start Selling Vouchers
            </h2>

            <p style={{ margin: 0, fontSize: '.96rem', lineHeight: 1.55, color: '#cbd5e1' }}>
              Step-by-step voice walkthrough covering hardware wiring, choosing{' '}
              <strong style={{ color: '#fff' }}>MikroTicket Style (Recommended)</strong> for new routers vs.{' '}
              <strong style={{ color: '#7dd3fc' }}>Keep Existing</strong> for already configured routers, blocking hotspot
              sharing, 3-minute free trials, and printing PIN/QR tickets.
            </p>

            <div className="an-actions" style={{ gap: 10, marginTop: 4 }}>
              <button
                type="button"
                onClick={handleWatchInline}
                className="an-button"
                style={{
                  background: 'linear-gradient(135deg, #d81b53 0%, #e11d58 100%)',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 800,
                  boxShadow: '0 10px 26px rgba(216, 27, 83, 0.42)',
                }}
              >
                <PlayIcon size={15} /> Watch Tutorial Video
              </button>
              <a
                href={TUTORIAL_VIDEO_URL}
                download={TUTORIAL_DOWNLOAD_NAME}
                className="an-button"
                style={{
                  background: 'rgba(8, 28, 54, 0.92)',
                  color: '#f8fafc',
                  border: '1px solid rgba(148, 163, 184, 0.36)',
                  fontWeight: 700,
                  textDecoration: 'none',
                }}
              >
                <DownloadIcon size={15} /> Download Tutorial Video (MP4)
              </a>
            </div>
          </div>

          <div
            style={{
              borderRadius: 18,
              overflow: 'hidden',
              background: '#020b18',
              border: '1.5px solid rgba(244, 63, 116, 0.45)',
              boxShadow: '0 22px 50px rgba(0, 0, 0, 0.55)',
            }}
          >
            <video
              ref={inlineVideoRef}
              src={TUTORIAL_VIDEO_URL}
              poster={TUTORIAL_POSTER_URL}
              controls
              playsInline
              preload="metadata"
              style={{ width: '100%', display: 'block', aspectRatio: '16 / 9', background: '#020b18' }}
            />
          </div>
        </div>
      </section>
    );
  }

  if (variant === 'compact') {
    return (
      <>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
            padding: '10px 13px',
            borderRadius: 14,
            background: 'linear-gradient(135deg, rgba(216, 27, 83, 0.14), rgba(14, 95, 216, 0.14))',
            border: '1px solid rgba(244, 63, 116, 0.36)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: 'rgba(216, 27, 83, 0.24)',
                color: '#fb7185',
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
              }}
            >
              <PlayIcon size={15} />
            </span>
            <div style={{ minWidth: 0 }}>
              <strong style={{ display: 'block', fontSize: '.84rem', color: 'var(--an-ink)' }}>
                Need help connecting? Watch the 4-min Setup Video
              </strong>
              <span style={{ fontSize: '.74rem', color: 'var(--an-muted)' }}>
                Covers new routers (MikroTicket Style) &amp; already configured routers (Keep Existing)
              </span>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="an-button an-button-primary"
              style={{ minHeight: 34, padding: '6px 12px', fontSize: '.78rem' }}
              onClick={() => setModalOpen(true)}
            >
              <PlayIcon size={13} /> Watch
            </button>
            <a
              href={TUTORIAL_VIDEO_URL}
              download={TUTORIAL_DOWNLOAD_NAME}
              className="an-button an-button-secondary"
              style={{ minHeight: 34, padding: '6px 12px', fontSize: '.78rem', textDecoration: 'none' }}
            >
              <DownloadIcon size={13} /> Download MP4
            </a>
          </div>
        </div>
        {videoModal}
      </>
    );
  }

  return (
    <>
      <div className="mt-card" style={{ display: 'grid', gap: 12, borderColor: 'rgba(244, 63, 116, 0.35)' }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
            <span
              style={{
                width: 42,
                height: 42,
                borderRadius: 13,
                background: 'rgba(216, 27, 83, 0.18)',
                border: '1px solid rgba(244, 63, 116, 0.42)',
                color: '#fb7185',
                display: 'grid',
                placeItems: 'center',
                flexShrink: 0,
              }}
            >
              <PlayIcon size={18} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: '.94rem', color: 'var(--an-ink)' }}>App &amp; Router Setup Video Tutorial</strong>
                <span className="mt-rec-badge">4:24 HD MP4</span>
              </div>
              <span style={{ display: 'block', fontSize: '.78rem', color: 'var(--an-muted)', marginTop: 2, lineHeight: 1.4 }}>
                Learn how to connect a brand-new or already configured MikroTik router, turn off hotspot sharing &amp; print vouchers.
              </span>
            </div>
          </div>
        </div>

        <div className="an-actions" style={{ gap: 8 }}>
          <button
            type="button"
            className="mt-cta-primary"
            style={{ flex: 1, minHeight: 42, fontSize: '.84rem' }}
            onClick={() => setModalOpen(true)}
          >
            <PlayIcon size={15} /> Watch Tutorial Video
          </button>
          <a
            href={TUTORIAL_VIDEO_URL}
            download={TUTORIAL_DOWNLOAD_NAME}
            className="an-button an-button-secondary"
            style={{ flex: 1, minHeight: 42, fontSize: '.84rem', textDecoration: 'none', justifyContent: 'center' }}
          >
            <DownloadIcon size={15} /> Download Tutorial Video (MP4)
          </a>
        </div>
      </div>
      {videoModal}
    </>
  );
}
