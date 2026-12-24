"use client";

import { useState, type ReactNode } from "react";

type ShowMoreProps = {
  // Rows of the table inside, and how many show at first (10).
  total: number;
  // "Show all 48 seasons"
  noun: string;
  children: ReactNode;
};

const FIRST_ROWS = 10;

// Keeps a long table short until asked. The rows are always in the page, so find-in-page
// tools and search engines still see them; CSS hides everything past the first ten.
export default function ShowMore({ total, noun, children }: ShowMoreProps) {
  const [open, setOpen] = useState(false);
  if (total <= FIRST_ROWS + 2) return children;
  return (
    <div className={open ? undefined : "first-rows"}>
      {children}
      <button type="button" className="button mt-3" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Show fewer" : `Show all ${total} ${noun}`}
      </button>
    </div>
  );
}
