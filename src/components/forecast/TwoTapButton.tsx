"use client";

// Arm, then confirm. Unlike ConfirmButton, the second tap only counts after a
// short pause, so one accidental double tap cannot replace or archive anything.
import { useEffect, useRef, useState } from "react";

const MIN_PAUSE_MS = 700;
const DISARM_MS = 6000;

export function TwoTapButton({
  label,
  armLabel,
  onConfirm,
  disabled = false,
  className = "",
  "data-testid": testId,
}: {
  label: string;
  armLabel: string;
  onConfirm: () => void;
  disabled?: boolean;
  className?: string;
  "data-testid"?: string;
}) {
  const [armed, setArmed] = useState(false);
  const armedAt = useRef(0);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), DISARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  return (
    <>
      <span className="sr-only" aria-live="polite">
        {armed && !disabled ? armLabel : ""}
      </span>
      <button
        type="button"
        data-testid={testId}
        disabled={disabled}
        aria-pressed={armed && !disabled}
        onBlur={() => setArmed(false)}
        onClick={(e) => {
          if (!armed) {
            armedAt.current = e.timeStamp;
            setArmed(true);
          } else if (e.detail <= 1 && e.timeStamp - armedAt.current >= MIN_PAUSE_MS) {
            setArmed(false);
            onConfirm();
          }
        }}
        className={`min-h-[44px] w-full rounded-lg border px-4 py-2 font-medium touch-manipulation disabled:opacity-50 ${className}`}
      >
        {armed && !disabled ? armLabel : label}
      </button>
    </>
  );
}
