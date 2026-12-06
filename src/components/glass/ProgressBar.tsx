/** A determinate bar for work measured in units the student cannot see
 * (bytes, windows, segments). The label is what a screen reader announces,
 * so it says what is happening, not only how far. */
export function ProgressBar({ label, percent }: { label: string; percent: number }) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div
      className="h-1 overflow-hidden rounded-full bg-[var(--nb-divider)]"
      role="progressbar"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className="h-full rounded-full bg-[var(--nb-accent)] transition-[width] duration-[var(--nb-t-fast)]"
        style={{ width: `${value}%` }}
      />
    </div>
  );
}
