// Skeleton for /forecast, after src/app/trends/loading.tsx.
const BLOCK = "motion-safe:animate-pulse rounded-xl bg-[var(--muted)]/25";

export default function Loading() {
  return (
    <div className="max-w-md mx-auto p-4 space-y-4">
      <div aria-hidden="true">
        <div className={`h-[32px] w-32 ${BLOCK}`} />
        <div className={`mt-2 h-[14px] w-52 ${BLOCK}`} />
      </div>
      {/* status, chart, first outlook card */}
      <div aria-hidden="true" className={`h-[180px] w-full rounded-2xl ${BLOCK}`} />
      <div aria-hidden="true" className={`h-[380px] w-full rounded-2xl ${BLOCK}`} />
      <div aria-hidden="true" className={`h-[160px] w-full rounded-2xl ${BLOCK}`} />
      <span className="sr-only">Loading…</span>
    </div>
  );
}
