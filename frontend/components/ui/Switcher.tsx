"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

type SwitcherProps = {
  // What the choice changes, for screen readers: "Box score view".
  label: string;
  views: { name: string; content: ReactNode }[];
  children?: ReactNode;
};

// Two or three views of the same rows. Everything is already on the page, so switching is instant.
export default function Switcher({ label, views, children }: SwitcherProps) {
  const [active, setActive] = useState(0);
  const id = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (active + step + views.length) % views.length;
    setActive(next);
    tabs.current[next]?.focus();
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-3">
        <div role="tablist" aria-label={label} onKeyDown={onKeyDown} className="inline-flex rounded-md border border-line-strong bg-surface p-0.5">
          {views.map((view, index) => (
            <button
              key={view.name}
              ref={(node) => {
                tabs.current[index] = node;
              }}
              type="button"
              role="tab"
              id={`${id}-tab-${index}`}
              aria-controls={`${id}-panel-${index}`}
              aria-selected={index === active}
              tabIndex={index === active ? 0 : -1}
              onClick={() => setActive(index)}
              className="min-h-9 rounded px-3.5 text-sm font-semibold text-muted hover:text-ink aria-selected:bg-primary aria-selected:text-on-primary"
            >
              {view.name}
            </button>
          ))}
        </div>
        {children}
      </div>
      {views.map((view, index) => (
        <div key={view.name} role="tabpanel" id={`${id}-panel-${index}`} aria-labelledby={`${id}-tab-${index}`} hidden={index !== active}>
          {view.content}
        </div>
      ))}
    </div>
  );
}
