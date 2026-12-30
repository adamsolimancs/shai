"use client";

import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";

const TYPE_MS = 48;
const ERASE_MS = 20;
// How long a whole question stays, and how long the field stays empty after it.
const READ_MS = 2_400;
const PAUSE_MS = 320;

const shuffled = (hints: string[]) => hints.map((hint) => ({ hint, at: Math.random() })).sort((a, b) => a.at - b.at).map(({ hint }) => hint);

// Types one example after another over an empty field. The first is whole from the start: it is
// what the server sends, and all that people who asked for less motion see.
export default function TypedHint({ hints, className }: { hints: string[]; className?: string }) {
  // A refresh of the page sends the same examples in a new list, which must not start this over.
  const [examples] = useState(hints);
  const [text, setText] = useState(examples[0]);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // A different order on every visit, or few people would see the last ones.
    const order = [examples[0], ...shuffled(examples.slice(1))];
    let turn = 0;
    let length = order[0].length;
    let isErasing = true;
    let timer = window.setTimeout(step, READ_MS);

    function step() {
      let wait: number;
      if (isErasing && length === 0) {
        isErasing = false;
        turn = (turn + 1) % order.length;
        wait = PAUSE_MS;
      } else {
        length += isErasing ? -1 : 1;
        setText(order[turn].slice(0, length));
        const isWhole = !isErasing && length === order[turn].length;
        if (isWhole) isErasing = true;
        wait = isWhole ? READ_MS : isErasing ? ERASE_MS : TYPE_MS;
      }
      timer = window.setTimeout(step, wait);
    }
    return () => window.clearTimeout(timer);
  }, [examples]);

  return (
    <span aria-hidden="true" className={cn("pointer-events-none flex items-center overflow-hidden whitespace-pre text-muted", className)}>
      <span data-hint className="truncate">{text}</span>
      <span className="caret ml-0.5 h-[1.2em] w-0.5 shrink-0 bg-primary motion-reduce:hidden" />
    </span>
  );
}
