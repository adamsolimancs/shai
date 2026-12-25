"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  applyEvent, dropped, EMPTY, fail, loadConversation, newTurn, saveConversation, toMessages, toProblem, type Conversation, type Turn,
} from "@/components/ask/conversation";
import { CHAT_LIMITS, readError, readEvents } from "@/lib/assistant/protocol";

const tidy = (question: string | null) => (question ?? "").trim().slice(0, CHAT_LIMITS.userChars).trim();
const newId = () => Math.random().toString(36).slice(2, 10);

const UNREACHABLE = "ShAI could not be reached. Check your connection and try again.";

// The address says which chat is open: `q` is its first question and `c` its name in session
// storage. A question without a `c` has not been asked yet. Asking gives it one, so a refresh
// or the back button finds the chat instead of paying for the same answer again. A question the
// visitor did not ask themselves (see app/(main)/ask/page.tsx) waits in the box for them.
export function useChat(mayAsk: boolean) {
  const params = useSearchParams();
  const asked = tidy(params.get("q"));
  const id = params.get("c") ?? "";
  const [chat, setChat] = useState<Conversation>(() => (asked && mayAsk ? { id: "", turns: [newTurn(asked)] } : EMPTY));
  // What the running request works on, ahead of what React has drawn.
  const current = useRef(chat);
  const request = useRef<AbortController | null>(null);

  const show = useCallback((next: Conversation) => {
    current.current = next;
    setChat(next);
  }, []);

  const stopRequest = useCallback(() => {
    request.current?.abort();
    request.current = null;
  }, []);

  const changeLast = useCallback((change: (turn: Turn) => Turn) => {
    const { id: chatId, turns } = current.current;
    show({ id: chatId, turns: turns.with(-1, change(turns.at(-1)!)) });
  }, [show]);

  // Asks the last question of the chat.
  const run = useCallback(async () => {
    const controller = new AbortController();
    request.current = controller;
    // Kept from the first moment, so a refresh does not ask again.
    saveConversation(current.current);
    const end = (change: (turn: Turn) => Turn) => {
      if (controller.signal.aborted) return;
      changeLast(change);
      saveConversation(current.current);
      request.current = null;
    };
    let answered = false;
    try {
      const response = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: toMessages(current.current.turns) }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const problem = toProblem(await readError(response));
        return end((turn) => fail(turn, problem));
      }
      answered = true;
      for await (const event of readEvents(response.body)) {
        if (controller.signal.aborted) return;
        if (event.type === "done" || event.type === "error") return end((turn) => applyEvent(turn, event));
        changeLast((turn) => applyEvent(turn, event));
      }
      end((turn) => fail(turn, dropped()));
    } catch {
      end((turn) => fail(turn, dropped(answered ? undefined : UNREACHABLE)));
    }
  }, [changeLast]);

  const begin = useCallback((question: string) => {
    stopRequest();
    const next = { id: newId(), turns: [newTurn(question)] };
    show(next);
    window.history.replaceState(null, "", `/ask?${new URLSearchParams({ q: question, c: next.id })}`);
    void run();
  }, [run, show, stopRequest]);

  useEffect(() => {
    if (id && id === current.current.id) return;
    // On a timer, because React runs effects twice in development and a question costs money.
    const timer = window.setTimeout(() => {
      stopRequest();
      const saved = id ? loadConversation(id) : null;
      if (saved) show(saved);
      else if (asked && mayAsk) begin(asked);
      else show(EMPTY);
    });
    return () => window.clearTimeout(timer);
  }, [asked, begin, id, mayAsk, show, stopRequest]);

  // Leaving in the middle of an answer keeps what there is of it, and stops the server.
  useEffect(() => {
    const keep = () => saveConversation(current.current);
    window.addEventListener("pagehide", keep);
    return () => {
      window.removeEventListener("pagehide", keep);
      if (request.current) keep();
      stopRequest();
    };
  }, [stopRequest]);

  const last = chat.turns.at(-1);
  const isAnswering = last?.state === "answering";

  return {
    turns: chat.turns,
    isAnswering,
    unasked: mayAsk ? "" : asked,
    // False when the question cannot be taken now, so the box keeps it.
    ask(raw: string): boolean {
      const question = tidy(raw);
      if (!question || current.current.turns.at(-1)?.state === "answering") return false;
      if (!current.current.id) begin(question);
      else {
        show({ ...current.current, turns: [...current.current.turns, newTurn(question)] });
        void run();
      }
      return true;
    },
    retry() {
      if (current.current.turns.at(-1)?.state === "answering") return;
      changeLast((turn) => newTurn(turn.question));
      void run();
    },
    stop() {
      stopRequest();
      changeLast((turn) => ({ ...turn, status: "", state: "stopped" }));
      saveConversation(current.current);
    },
  };
}
