import { Minus, Plus } from "lucide-react";

import { cn } from "@/lib/utils";

export function QuantityStepper({
  value,
  onChange,
  min = 1,
  max = 20,
  size = "md",
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  size?: "sm" | "md";
}) {
  const btn = cn(
    "grid touch-manipulation place-items-center rounded-full bg-card text-charcoal transition active:scale-90 hover:bg-primary hover:text-primary-foreground disabled:pointer-events-none disabled:opacity-40",
    size === "sm" ? "h-10 w-10 sm:h-8 sm:w-8" : "h-11 w-11",
  );
  return (
    <div className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted p-1">
      <button type="button" className={btn} onClick={() => onChange(value - 1)} disabled={value <= min} aria-label="Decrease quantity">
        <Minus className="h-4 w-4" />
      </button>
      <span className={cn("min-w-6 text-center font-display font-bold tabular-nums", size === "sm" ? "text-sm" : "text-base")} aria-live="polite">
        {value}
      </span>
      <button type="button" className={btn} onClick={() => onChange(value + 1)} disabled={value >= max} aria-label="Increase quantity">
        <Plus className="h-4 w-4" />
      </button>
    </div>
  );
}
