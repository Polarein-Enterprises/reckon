const R = 8.5;
const C = 2 * Math.PI * R;

/** Reckon's logo: a hairline ring, an arc of progress and the planned tick. Drawn in the text colour unless told otherwise. */
export function ReckonMark({ size = 20, className, title }: { size?: number; className?: string; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className={className} role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <circle cx="12" cy="12" r={R} stroke="var(--reckon-ink, currentColor)" strokeWidth="1" opacity="0.28" />
      <circle cx="12" cy="12" r={R} stroke="var(--reckon-ink, currentColor)" strokeWidth="2.2" strokeDasharray={`${(0.62 * C).toFixed(2)} ${C.toFixed(2)}`} transform="rotate(-90 12 12)" />
      <line x1={12 - (R - 3)} y1="12" x2={12 - (R + 1.1)} y2="12" stroke="var(--reckon-ink, currentColor)" strokeWidth="1.2" />
    </svg>
  );
}
