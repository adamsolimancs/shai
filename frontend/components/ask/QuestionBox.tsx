"use client";

import { useRef, useState, type RefObject } from "react";

import { CHAT_LIMITS } from "@/lib/assistant/protocol";

type QuestionBoxProps = {
  field: RefObject<HTMLTextAreaElement | null>;
  initialText: string;
  label: string;
  isAnswering: boolean;
  // Says whether the question was taken. If not, it stays in the box.
  onAsk: (question: string) => boolean;
  onStop: () => void;
};

export default function QuestionBox({ field, initialText, label, isAnswering, onAsk, onStop }: QuestionBoxProps) {
  const [text, setText] = useState(initialText);
  const form = useRef<HTMLFormElement>(null);

  return (
    <form
      ref={form}
      onSubmit={(event) => {
        event.preventDefault();
        if (onAsk(text)) setText("");
      }}
      className="flex items-end gap-2 rounded-2xl border border-line-strong bg-surface p-1.5 has-[textarea:focus-visible]:border-primary has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:-outline-offset-1 has-[textarea:focus-visible]:outline-primary"
    >
      <label htmlFor="question" className="sr-only">
        {label}
      </label>
      <textarea
        ref={field}
        id="question"
        rows={1}
        value={text}
        maxLength={CHAT_LIMITS.userChars}
        placeholder={label}
        enterKeyHint="send"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          // Enter also picks a word in an input method, and Shift+Enter starts a new line.
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          form.current?.requestSubmit();
        }}
        // One line until there is more to show, then as tall as the question up to a limit.
        // Never under 16px: iOS zooms the page into any smaller field.
        className="field-sizing-content max-h-40 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-3 py-2.5 text-base leading-6 placeholder:text-muted focus-visible:outline-none"
      />
      {/* The keys keep these two buttons apart. As one, a press on Stop would become a submit
          halfway through, and send the question waiting in the box. */}
      {isAnswering ? (
        <button key="stop" type="button" onClick={onStop} className="button min-h-11! shrink-0">
          <svg viewBox="0 0 12 12" className="size-2.5" fill="currentColor" aria-hidden="true">
            <rect width="12" height="12" rx="1.5" />
          </svg>
          Stop
        </button>
      ) : (
        <button key="ask" type="submit" disabled={!text.trim()} className="button button-primary min-h-11! shrink-0">
          Ask
        </button>
      )}
    </form>
  );
}
