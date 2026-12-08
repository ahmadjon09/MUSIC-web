/** A quiet loading state; `label` is announced, the ring is decorative. */
export function Spinner({ label = "Yuklanmoqda", size = 22 }: { label?: string; size?: number }) {
  return (
    <span
      role="status"
      aria-label={label}
      className="inline-block animate-spin rounded-full border-2 border-line border-t-accent"
      style={{ width: size, height: size }}
    />
  );
}

export function PageSpinner() {
  return (
    <div className="grid min-h-60 place-items-center">
      <Spinner size={28} />
    </div>
  );
}
