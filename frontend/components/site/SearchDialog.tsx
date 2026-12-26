"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

import SearchCombobox from "@/components/SearchCombobox";
import AskIcon from "@/components/ask/AskIcon";
import SearchIcon from "@/components/ui/SearchIcon";

// The box in a dialog that was just closed can keep the focus for a moment, unseen.
const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.checkVisibility() && (target.isContentEditable || target.matches("input, textarea, select"));

const isShortcut = (event: KeyboardEvent) =>
  event.metaKey || event.ctrlKey ? event.key.toLowerCase() === "k" && !event.altKey && !event.shiftKey : event.key === "/" && !event.altKey;

// Search from anywhere. The home page has its own box, so there the shortcuts go to that one
// and the button is left out.
export default function SearchDialog({ assistant }: { assistant: boolean }) {
  const onHome = usePathname() === "/";
  const dialog = useRef<HTMLDialogElement>(null);

  const open = () => {
    if (dialog.current?.open) return;
    dialog.current?.showModal();
    const input = dialog.current?.querySelector("input");
    input?.focus();
    input?.select();
  };
  const close = () => dialog.current?.close();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !isShortcut(event) || isTyping(event.target)) return;
      event.preventDefault();
      if (onHome) document.querySelector<HTMLInputElement>("main form[role=search] input")?.focus();
      else open();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onHome]);

  if (onHome) return null;
  const button = { type: "button", onClick: open, "aria-haspopup": "dialog", "aria-keyshortcuts": "/ Control+K Meta+K" } as const;
  return (
    <>
      {assistant ? (
        // Named after what people may not expect to find here. It is the same box as on the home page.
        <button {...button} aria-label="Ask AI or search" title="Ask AI or search (press /)" className="ask-button mr-1">
          <AskIcon className="size-5 shrink-0" />
          <span className="max-[22rem]:hidden lg:hidden">Ask AI</span>
          <span className="max-lg:hidden">Ask AI or search</span>
          <kbd className="ml-5 rounded border border-current/30 px-1.5 text-xs leading-5 max-lg:hidden" aria-hidden="true">/</kbd>
        </button>
      ) : (
        <button {...button} aria-label="Search" title="Search (press /)" className="icon-button">
          <SearchIcon />
        </button>
      )}
      <dialog
        ref={dialog}
        aria-label="Search"
        // The panel fills the dialog, so a press on the dialog itself landed on the backdrop.
        onClick={(event) => {
          if (event.target === event.currentTarget) close();
        }}
        className="mx-auto mt-3 w-[calc(100%-1.5rem)] max-w-2xl overflow-visible bg-transparent text-ink backdrop:bg-backdrop sm:mt-[12vh]"
      >
        <div className="panel relative flex items-center gap-1 rounded-2xl p-1.5 shadow-popover has-[input:focus-visible]:border-primary">
          <SearchCombobox size="dialog" assistant={assistant} className="min-w-0 flex-1" onNavigated={close} />
          <button type="button" onClick={close} aria-label="Close search" className="icon-button">
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
      </dialog>
    </>
  );
}
