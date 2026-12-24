"use client";

import { useRouter } from "next/navigation";
import { useRef, useTransition } from "react";

import { isIsoDate } from "@/lib/dates";

// The browser's own date field: familiar, keyboard friendly, and a proper picker on phones.
export default function DatePicker({ value }: { value: string }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const last = useRef(value);

  const go = (next: string) => {
    if (!isIsoDate(next) || next === last.current || next < "1996-10-01") return;
    last.current = next;
    startTransition(() => router.push(`/scores?date=${next}`));
  };

  return (
    <label className="min-w-0" aria-busy={isPending}>
      <span className="sr-only">Go to a date</span>
      <input
        key={value}
        type="date"
        defaultValue={value}
        min="1996-10-01"
        // Typing a year passes through years like 0002, so wait for Enter or blur there.
        onChange={(event) => {
          if (Number(event.target.value.slice(0, 4)) > 1996) go(event.target.value);
        }}
        className="field h-11 w-auto text-base sm:text-sm"
      />
    </label>
  );
}
