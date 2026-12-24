"use client";

type SegmentedProps<Value extends string> = {
  label: string;
  value: Value;
  options: { value: Value; label: string }[];
  onChange: (value: Value) => void;
};

export default function Segmented<Value extends string>({ label, value, options, onChange }: SegmentedProps<Value>) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-md border border-line-strong bg-surface p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className="min-h-9 rounded px-3.5 text-sm font-semibold text-muted hover:text-ink aria-pressed:bg-primary aria-pressed:text-on-primary"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
