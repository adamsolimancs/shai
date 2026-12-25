"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import AnswerCards from "@/components/ask/AnswerCards";
import AnswerText from "@/components/ask/AnswerText";
import type { Turn } from "@/components/ask/conversation";
import QuestionBox from "@/components/ask/QuestionBox";
import TurnProblem from "@/components/ask/TurnProblem";
import { useChat } from "@/components/ask/useChat";
import ExampleQuestions from "@/components/home/ExampleQuestions";
import Link from "@/components/ui/Link";
import { cn } from "@/lib/utils";

// `mayAsk` is false when another site sent the visitor here with a question.
export default function Chat({ mayAsk }: { mayAsk: boolean }) {
  const { turns, isAnswering, unasked, ask, retry, stop } = useChat(mayAsk);
  const field = useRef<HTMLTextAreaElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const answers = useRef<HTMLDivElement>(null);
  const announcement = useAnnouncement(turns.at(-1), answers);
  const follow = useFollow(end, dock, turns);

  // The Stop button takes the focus with it when it goes. A phone would open its keyboard over
  // the answer, so there the box waits to be touched.
  const wasAnswering = useRef(isAnswering);
  useEffect(() => {
    if (wasAnswering.current && !isAnswering && document.activeElement === document.body && window.matchMedia("(hover: hover)").matches) {
      field.current?.focus({ preventScroll: true });
    }
    wasAnswering.current = isAnswering;
  }, [isAnswering]);

  const started = turns.length > 0;
  return (
    // Once there is a chat, the box sits at the bottom of the window however short the answer is.
    // The numbers are the header and the space above the page (SiteHeader and app/layout.tsx).
    <div className={cn("flex flex-col", started && "-mb-20 min-h-[calc(100dvh-121px)] md:min-h-[calc(100dvh-105px)]")}>
      {started ? (
        <div ref={answers} className="flex-1 space-y-12 pb-10">
          {turns.map((turn, index) => (
            <Exchange key={index} turn={turn} isFirst={index === 0} onRetry={index === turns.length - 1 ? retry : undefined} />
          ))}
          <div ref={end} />
        </div>
      ) : (
        <div className="max-w-2xl pb-6 pt-2 sm:pt-6">
          <h1>Ask a question about basketball</h1>
          <p className="mt-2 text-muted">
            Stats, scores, news, history or how the game works. Answers link to the pages they come from.
          </p>
        </div>
      )}

      <div ref={dock} className={cn("max-w-3xl", started && "sticky bottom-0 z-20 -mx-4 bg-paper px-4 pb-3 pt-2 sm:-mx-6 sm:px-6 lg:mx-0 lg:px-0")}>
        <QuestionBox
          field={field}
          initialText={unasked}
          label={started ? "Ask a follow-up question" : "Ask a question"}
          isAnswering={isAnswering}
          onAsk={(question) => {
            const taken = ask(question);
            if (taken) follow();
            return taken;
          }}
          onStop={stop}
        />
        <div className="mt-2 flex items-start justify-between gap-4 text-xs text-muted">
          <p>Answers come from AI and can be wrong. Stats update each morning.</p>
          {started ? <Link href="/ask" className="link tap shrink-0">New chat</Link> : null}
        </div>
      </div>
      {started ? null : <ExampleQuestions />}

      <p role="status" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}

function Exchange({ turn, isFirst, onRetry }: { turn: Turn; isFirst: boolean; onRetry?: () => void }) {
  const { question, status, answer, links, cards, state, problem } = turn;
  const text = useRef<HTMLDivElement>(null);
  const Heading = isFirst ? "h1" : "h2";
  return (
    <section className="space-y-5">
      <Heading
        className={cn(
          "max-w-3xl text-pretty tracking-tight wrap-break-word",
          question.length > 160 ? "text-lg leading-snug sm:text-xl" : isFirst ? "sm:text-3xl" : "text-xl sm:text-2xl",
        )}
      >
        {question}
      </Heading>
      {/* The space beside the answer is kept from the start, so the cards do not move the text. */}
      <div className="grid gap-x-12 gap-y-7 lg:grid-cols-[minmax(0,48rem)_minmax(0,1fr)]">
        <div className="min-w-0">
          {answer.trim() ? (
            <div ref={text} data-answer className="max-w-prose text-base leading-7 wrap-break-word has-[table]:max-w-none">
              <AnswerText text={answer} links={links} isArriving={state === "answering"} />
            </div>
          ) : null}
          {answer.trim() && state !== "answering" ? <CopyButton text={() => text.current?.innerText ?? ""} /> : null}
          {state === "answering" && status ? <Status text={status} /> : null}
          {state === "stopped" ? <p className="mt-4 text-sm text-muted first:mt-0">You stopped this answer.</p> : null}
          {problem ? <TurnProblem problem={problem} onRetry={onRetry} /> : null}
          {state === "stopped" && !answer.trim() && onRetry ? (
            <button type="button" className="button mt-3" onClick={onRetry}>Ask again</button>
          ) : null}
        </div>
        <AnswerCards cards={cards} />
      </div>
    </section>
  );
}

function Status({ text }: { text: string }) {
  return (
    <p className="mt-4 flex items-center gap-3 text-muted first:mt-0">
      <span className="size-4 shrink-0 animate-spin rounded-full border-2 border-line-strong border-t-primary" aria-hidden="true" />
      {text}
    </p>
  );
}

function CopyButton({ text }: { text: () => string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 2_500);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className="tap mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-muted hover:text-ink"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text());
          setState("copied");
        } catch {
          setState("failed");
        }
      }}
    >
      <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {state === "copied" ? <path d="m5 12.5 4.5 4.5L19 7.5" /> : <path d="M9 9h10v11H9zM15 9V4H5v11h4" />}
      </svg>
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Could not copy" : "Copy answer"}</span>
    </button>
  );
}

// What a screen reader hears: each step while waiting, then the whole answer once. The words
// themselves arrive too fast and in too many pieces to be read out.
function useAnnouncement(turn: Turn | undefined, answers: RefObject<HTMLDivElement | null>): string {
  const [finished, setFinished] = useState("");
  const state = turn?.state;
  useEffect(() => {
    if (state !== "answered") return;
    const drawn = answers.current?.querySelectorAll<HTMLElement>("[data-answer]");
    const last = drawn?.item(drawn.length - 1);
    // On a timer, so a chat that was only restored is not mistaken for news.
    const timer = window.setTimeout(() => setFinished(last?.innerText ?? ""));
    return () => window.clearTimeout(timer);
  }, [answers, state]);
  if (!turn) return "";
  if (state === "answering") return turn.status;
  if (state === "answered") return finished;
  return state === "stopped" ? "Stopped." : (turn.problem?.message ?? "");
}

const SLACK = 48;

// How much of the chat is under the question box or below the window.
const hiddenHeight = (end: HTMLElement | null, dock: HTMLElement | null) =>
  end && dock ? end.getBoundingClientRect().bottom - (window.innerHeight - dock.offsetHeight) : 0;

// Keeps the newest text in view while the reader is at the end of the chat, and lets go as soon
// as they scroll up. Returns a way to take hold again.
function useFollow(end: RefObject<HTMLElement | null>, dock: RefObject<HTMLElement | null>, turns: Turn[]) {
  const isFollowing = useRef(true);
  const lastScroll = useRef(0);

  useEffect(() => {
    const onScroll = () => {
      const isUp = window.scrollY < lastScroll.current;
      lastScroll.current = window.scrollY;
      const hidden = hiddenHeight(end.current, dock.current);
      // The smallest move up lets go, or new text would pull the reader back down.
      if (isUp) isFollowing.current = hidden <= 0;
      else if (hidden <= SLACK) isFollowing.current = true;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [dock, end]);

  useLayoutEffect(() => {
    const last = turns.at(-1);
    // Only the text is followed. The cards come last, and going after them would take the reader
    // away from the answer.
    if (!isFollowing.current || last?.state !== "answering" || last.cards.length) return;
    const distance = hiddenHeight(end.current, dock.current);
    if (distance <= 0) return;
    // The reader has just scrolled up, and the page has not been told yet.
    if (window.scrollY < lastScroll.current) {
      isFollowing.current = false;
      return;
    }
    window.scrollBy(0, distance);
    lastScroll.current = window.scrollY;
  }, [dock, end, turns]);

  return useCallback(() => {
    isFollowing.current = true;
  }, []);
}
