export function Logo({ size = 38 }: { size?: number }) {
  return (
    <div className="brandmark" style={{ width: size, height: size, borderRadius: size * 0.3 }}>
      <svg width={size * 0.5} height={size * 0.5} viewBox="0 0 24 24" fill="none" aria-hidden>
        <rect x="3" y="10" width="3.2" height="4" rx="1.6" fill="currentColor" />
        <rect x="8.4" y="6" width="3.2" height="12" rx="1.6" fill="currentColor" />
        <rect x="13.8" y="8.5" width="3.2" height="7" rx="1.6" fill="currentColor" />
        <rect x="19.2" y="11" width="2.4" height="2" rx="1" fill="currentColor" opacity=".55" />
      </svg>
    </div>
  );
}
