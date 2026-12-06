'use client';

export function BrandEmblem({ size = 36 }) {
  return (
    <svg
      width={size}
      height={Math.round(size * 0.88)}
      viewBox="0 0 100 88"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <circle cx="38" cy="14" r="6" fill="#0B4533" />
      <path d="M77 27C66 13 42 12 27 25C19 32 17 42 21 49" stroke="#0B4533" strokeWidth="10" strokeLinecap="round" />
      <circle cx="67" cy="64" r="6" fill="#17664C" />
      <path d="M22 52C29 70 53 77 73 66C77 64 80 61 82 57" stroke="#17664C" strokeWidth="10" strokeLinecap="round" />
      <path d="M19 46l6 5M22 51l5 4" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
      <path d="M36 42a22 22 0 0 1 32 0" stroke="#17664C" strokeWidth="4.5" strokeLinecap="round" />
      <path d="M41 48a15 15 0 0 1 22 0" stroke="#0E533E" strokeWidth="4.5" strokeLinecap="round" />
      <path d="M46 54a8 8 0 0 1 12 0" stroke="#0B4533" strokeWidth="4.5" strokeLinecap="round" />
      <circle cx="52" cy="60" r="3.2" fill="#176B50" />
    </svg>
  );
}

export default function BrandMark({ size = 36, showWordmark = true, showSubtext = false, dark = false, appName = '' }) {
  const custom = appName && !/collective|african/i.test(appName);
  const wordmarkColor = dark ? '#FFFFFF' : '#0B4533';
  const accentColor = dark ? '#A9D4B2' : '#17664C';

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: Math.max(8, Math.round(size * 0.25)) }}>
      <span
        style={{
          background: dark ? 'rgba(255,255,255,0.96)' : '#FFFFFF',
          borderRadius: Math.max(10, Math.round(size * 0.28)),
          padding: Math.max(4, Math.round(size * 0.12)),
          border: '1px solid #DCE5DD',
          boxShadow: '0 2px 8px rgba(11, 69, 51, 0.08)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <BrandEmblem size={size} />
      </span>
      {showWordmark && (
        <span style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.1 }}>
          <span style={{ fontWeight: 900, fontSize: Math.max(14, Math.round(size * 0.45)), letterSpacing: '-0.2px' }}>
            {custom ? (
              <span style={{ color: wordmarkColor }}>{appName}</span>
            ) : (
              <>
                <span style={{ color: wordmarkColor }}>African </span>
                <span style={{ color: accentColor }}>Network</span>
              </>
            )}
          </span>
          {showSubtext && (
            <span style={{ fontSize: 10.5, fontWeight: 700, color: dark ? '#D2E4D6' : '#52645A', letterSpacing: '0.3px', marginTop: 2 }}>
              Digital Services
            </span>
          )}
        </span>
      )}
    </span>
  );
}
