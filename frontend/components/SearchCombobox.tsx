"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useLayoutEffect, useRef, useState, useTransition, type FormEvent, type KeyboardEvent, type ReactNode } from "react";

import AskIcon from "@/components/ask/AskIcon";
import TypedHint from "@/components/home/TypedHint";
import Logo from "@/components/site/Logo";
import Headshot from "@/components/ui/Headshot";
import SearchIcon from "@/components/ui/SearchIcon";
import TeamLogo from "@/components/ui/TeamLogo";
import { CHAT_LIMITS } from "@/lib/assistant/protocol";
import { askHref, choose, completeName, namesToShow, PLACES, readSearch, type Choice, type Matches, type Place, type Reading } from "@/lib/searchIntent";
import { teamById } from "@/lib/teams";
import type { NameMatch } from "@/lib/types";
import { MIN_NAME_LENGTH, useNameMatches } from "@/lib/useNameMatches";
import { cn } from "@/lib/utils";

export type SearchSuggestion = NameMatch;

// How long Enter waits for the names when the text could be one.
const ENTER_WAIT_MS = 2_000;

type SearchComboboxProps = {
  // The large box at the top of the home page, or the one inside the search dialog.
  size: "hero" | "dialog";
  // Whether questions can be answered. Without it the box only finds pages.
  assistant: boolean;
  // Examples to type into the empty field until somebody uses it.
  hints?: string[];
  // Called once the page that was chosen has opened.
  onNavigated?: () => void;
  className?: string;
};

const FIELD = {
  // The border and the focus ring are on the box around this one.
  hero: "h-15 rounded-3xl border-transparent bg-transparent px-5 text-lg focus-visible:outline-none max-[22rem]:text-base sm:h-16 sm:px-6 sm:text-xl",
  dialog: "h-11 rounded-xl border-transparent pl-11 pr-3 focus-visible:outline-none",
};

// One line of the list: what it is, and where it goes.
type Row = { key: string; href: string; icon: ReactNode; title: ReactNode; kind: string };

function nameRow(match: NameMatch, href = match.url, section?: string): Row {
  const team = match.type === "team" ? teamById(match.id) : undefined;
  return {
    key: `${match.type}-${match.id}`,
    href,
    icon: team ? <TeamLogo team={team} size={28} /> : <Headshot playerId={match.id} name={match.name} width={28} />,
    title: match.name,
    kind: section ?? (match.type === "team" ? "Team" : match.subtitle ? `Player, ${match.subtitle}` : "Player"),
  };
}

const IconSlot = ({ children }: { children: ReactNode }) => <span className="flex size-7 shrink-0 items-center justify-center text-muted">{children}</span>;

const placeRow = ({ href, label }: Place): Row => ({
  key: href,
  href,
  icon: (
    <IconSlot>
      <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="4" y="4.5" width="16" height="15" rx="1.5" />
        <path d="M4 9h16M8 13h8M8 16h5" />
      </svg>
    </IconSlot>
  ),
  title: label,
  kind: "Page",
});

const askRow = (text: string): Row => ({
  key: "ask",
  href: askHref(text),
  icon: <IconSlot><AskIcon /></IconSlot>,
  title: <><span className="font-normal text-muted">Ask ShAI:</span> {text}</>,
  kind: "Answer",
});

const lookupRow = (name: string, href: string): Row => ({
  key: "lookup", href, icon: <IconSlot><SearchIcon /></IconSlot>, title: `Look for a player called “${name}”`, kind: "Player",
});

function rowFor(choice: Choice, reading: Reading, assistant: boolean): Row | null {
  switch (choice.kind) {
    case "name": return nameRow(choice.match, choice.href, choice.section);
    case "place": return placeRow(choice.place);
    case "lookup": return lookupRow(reading.name, choice.href);
    case "ask": return assistant ? askRow(reading.text) : null;
    default: return null;
  }
}

export default function SearchCombobox({ size, assistant, hints, onNavigated, className }: SearchComboboxProps) {
  const inputId = useId();
  const listboxId = `${inputId}-listbox`;
  const statusId = `${inputId}-status`;
  const label = assistant ? "Search or ask a question" : "Search players and teams";
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  // The row picked with the arrows or the pointer. Until then the first one is what Enter does.
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [isComposing, setIsComposing] = useState(false);
  const [caretAtEnd, setCaretAtEnd] = useState(true);
  // Enter came before the names did.
  const [isWaiting, setIsWaiting] = useState(false);
  const waitTicket = useRef(0);
  const [isPending, startTransition] = useTransition();
  const wasPending = useRef(false);

  useEffect(() => {
    if (wasPending.current && !isPending) onNavigated?.();
    wasPending.current = isPending;
  }, [isPending, onNavigated]);

  // The field can be typed in before this code has loaded. It takes over from there.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (input?.value) setQuery(input.value);
    if (input && input === document.activeElement) {
      setIsFocused(true);
      setIsOpen(true);
    }
  }, []);

  const reading = readSearch(query);
  const { matches, earlier, settle } = useNameMatches(reading.name);
  const choice = choose(reading, matches);
  const longEnough = reading.text.length >= MIN_NAME_LENGTH;
  const chosen = longEnough ? rowFor(choice, reading, assistant) : null;
  const isLoading = choice.kind === "wait";
  const nothingFound = choice.kind === "ask" && !assistant;

  const names = namesToShow(reading, Array.isArray(matches) ? matches : earlier);
  const rows = [
    chosen,
    ...names.map((match) => nameRow(match)),
    ...(nothingFound ? Object.values(PLACES).map(placeRow) : []),
    assistant && reading.text ? askRow(reading.text) : null,
  ].filter((row, index, all): row is Row => row !== null && all.findIndex((other) => other?.key === row.key) === index);
  const picked = rows.findIndex((row) => row.key === pickedKey);
  const activeIndex = picked !== -1 ? picked : chosen ? 0 : -1;

  const panelOpen = isFocused && isOpen && reading.text.length > 0;
  const listboxOpen = panelOpen && longEnough && rows.length > 0;

  // The rest of the best name, drawn after the cursor.
  const best = pickedKey ? undefined : choice.kind === "name" ? choice.match : isLoading ? names[0] : undefined;
  const completion = best && !isComposing && reading.name === reading.text ? completeName(query, best.name) : null;
  const showsCompletion = Boolean(completion) && isFocused && caretAtEnd;

  const stopWaiting = () => {
    waitTicket.current += 1;
    setIsWaiting(false);
  };

  const changeQuery = (value: string) => {
    setQuery(value);
    setPickedKey(null);
    setIsOpen(true);
    stopWaiting();
  };

  const go = (href: string) => {
    setQuery("");
    setPickedKey(null);
    setIsOpen(false);
    stopWaiting();
    inputRef.current?.blur();
    startTransition(() => router.push(href));
  };

  const submit = async () => {
    if (longEnough && activeIndex >= 0) return go(rows[activeIndex].href);
    // A press on the button takes the focus out of the field, and the list goes with it.
    const explain = () => {
      inputRef.current?.focus();
      setIsOpen(true);
    };
    if (!longEnough || !isLoading) return explain();
    const ticket = ++waitTicket.current;
    setIsWaiting(true);
    const found: Matches = await settle(ENTER_WAIT_MS);
    // The text changed or was let go in the meantime.
    if (ticket !== waitTicket.current) return;
    setIsWaiting(false);
    const row = rowFor(choose(reading, found), reading, assistant);
    if (row) go(row.href);
    else explain();
  };

  const isAtEnd = (input: HTMLInputElement) => input.selectionStart === input.value.length && input.selectionEnd === input.value.length;

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // While an input method is open, its keys belong to it.
    if (event.nativeEvent.isComposing) return;
    const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;

    if (event.key === "Escape") {
      if (isWaiting) stopWaiting();
      if (!isOpen || !panelOpen) return;
      event.preventDefault();
      setIsOpen(false);
      setPickedKey(null);
    } else if ((event.key === "Tab" || event.key === "ArrowRight") && plain) {
      if (!completion || !showsCompletion || !isAtEnd(event.currentTarget)) return;
      event.preventDefault();
      changeQuery(completion.value);
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && plain && rows.length) {
      event.preventDefault();
      setIsOpen(true);
      if (!listboxOpen) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = activeIndex === -1 && step === -1 ? rows.length - 1 : (activeIndex + step + rows.length) % rows.length;
      setPickedKey(rows[next].key);
      document.getElementById(`${listboxId}-option-${next}`)?.scrollIntoView?.({ block: "nearest" });
    }
  };

  const note = !longEnough
    ? "Type one more character to search."
    : isLoading && !rows.some((row) => row.key !== "ask")
      ? "Searching…"
      : matches === "failed" && choice.kind !== "name" && choice.kind !== "place"
        ? "Names can’t be looked up right now."
        : nothingFound
          ? names.length ? "No exact match. Did you mean one of these?" : "No player or team matches that. These pages may help:"
          : null;

  const statusText = !longEnough
    ? "Enter at least two characters to search."
    : isWaiting || isLoading
      ? "Searching players and teams."
      : [note, `${rows.length} ${rows.length === 1 ? "choice" : "choices"} available.`, showsCompletion && completion ? `Press Tab to complete ${completion.value}.` : null]
          .filter(Boolean)
          .join(" ");
  const isBusy = isPending || isWaiting;
  const isHero = size === "hero";
  const showsHint = Boolean(hints?.length) && !query && !isFocused;

  return (
    <form
      role="search"
      className={cn(isHero && "composer relative", className)}
      // The whole box looks like the field, so a press anywhere in it starts typing.
      onMouseDown={(event) => {
        if (!isHero || (event.target as HTMLElement).closest("input, button, [role=listbox]")) return;
        event.preventDefault();
        inputRef.current?.focus();
      }}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label htmlFor={inputId} className="sr-only">
        {label}
      </label>
      <div className="relative">
        {isHero ? null : (
          <button type="submit" aria-label="Search" aria-busy={isBusy} className="absolute left-0 top-0 z-10 flex size-11 items-center justify-center text-muted hover:text-ink">
            {isBusy ? <Spinner className="border-line-strong border-t-primary" /> : <SearchIcon />}
          </button>
        )}
        <input
          ref={inputRef}
          id={inputId}
          // Not type="search": there Escape first empties the field, then closes the dialog around it.
          type="text"
          enterKeyHint="go"
          role="combobox"
          aria-autocomplete="both"
          aria-controls={listboxOpen ? listboxId : undefined}
          aria-describedby={statusId}
          aria-expanded={listboxOpen}
          aria-activedescendant={listboxOpen && activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={CHAT_LIMITS.userChars}
          // A space counts as a placeholder, which is how the styles know that the field is empty.
          placeholder={showsHint ? " " : isHero && assistant ? "Ask a question or type a name" : label}
          value={query}
          onFocus={() => {
            setIsFocused(true);
            setIsOpen(true);
          }}
          onBlur={() => {
            setIsFocused(false);
            setIsOpen(false);
            stopWaiting();
          }}
          onChange={(event) => {
            changeQuery(event.target.value);
            setCaretAtEnd(isAtEnd(event.target));
          }}
          onSelect={(event) => setCaretAtEnd(isAtEnd(event.currentTarget))}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={() => setIsComposing(false)}
          onKeyDown={handleKeyDown}
          // Never under 16px: iOS zooms the page into any smaller field.
          className={cn("field peer text-base", FIELD[size])}
        />
        {showsCompletion && completion ? <Completion typed={query} rest={completion.rest} className={FIELD[size]} /> : null}
        {/* The styles take it out of the way as well, for as long as this code has not loaded. */}
        {showsHint && hints ? (
          <TypedHint hints={hints} className={cn("absolute inset-0 peer-not-placeholder-shown:hidden peer-focus:hidden", FIELD[size])} />
        ) : null}
      </div>
      {isHero ? (
        <div className="flex items-center gap-2 pb-2.5 pl-5 pr-2.5 text-sm text-muted sm:pb-3 sm:pl-6 sm:pr-3">
          <Logo className="size-5 shrink-0 text-primary" />
          <p className="min-w-0 flex-1">{assistant ? "Ask ShAI, or search the site" : "Players, teams, scores and standings"}</p>
          <button
            type="submit"
            aria-label={assistant ? "Ask or search" : "Search"}
            aria-busy={isBusy}
            className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-on-primary hover:bg-primary-hover"
          >
            {isBusy ? (
              <Spinner className="border-on-primary/40 border-t-on-primary" />
            ) : (
              <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" />
              </svg>
            )}
          </button>
        </div>
      ) : null}

      <span id={statusId} className="sr-only" aria-live="polite">
        {statusText}
      </span>

      {panelOpen && (note || rows.length) ? (
        // As wide as the box it hangs from: this form on the home page, the whole panel in the dialog.
        <div className="panel absolute -inset-x-px top-[calc(100%+0.5rem)] z-50 max-h-[min(70vh,28rem)] overflow-y-auto shadow-popover">
          {note ? <p className="px-4 pb-1 pt-3 text-sm text-muted last:pb-3">{note}</p> : null}
          {listboxOpen ? (
            <ul id={listboxId} role="listbox" aria-label="Search suggestions" className="py-1.5">
              {rows.map((row, index) => (
                <li
                  id={`${listboxId}-option-${index}`}
                  key={row.key}
                  role="option"
                  aria-selected={activeIndex === index}
                  onMouseDown={(event) => {
                    // Keeps the focus in the field, so the list is still there for the click.
                    event.preventDefault();
                    if (event.button === 0) go(row.href);
                  }}
                  onMouseMove={() => setPickedKey(row.key)}
                  className="flex cursor-pointer items-center gap-3 px-4 py-2 aria-selected:bg-sunken"
                >
                  {row.icon}
                  <span className="min-w-0 flex-1 truncate font-medium">{row.title}</span>
                  <span className="shrink-0 text-sm text-muted">{row.kind}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}

const Spinner = ({ className }: { className: string }) => <span className={cn("size-4 animate-spin rounded-full border-2", className)} aria-hidden="true" />;

// Lies exactly over the field. The typed part is there, unseen, only to push the rest into place.
function Completion({ typed, rest, className }: { typed: string; rest: string; className: string }) {
  const line = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);
  useEffect(() => {
    // Once the text is longer than the field, the field scrolls and this would not.
    const element = line.current;
    if (element) setFits(element.scrollWidth <= element.clientWidth);
  }, [typed, rest]);
  return (
    <span
      ref={line}
      aria-hidden="true"
      data-completion
      className={cn("field pointer-events-none absolute inset-0 flex items-center overflow-hidden whitespace-pre border-transparent bg-transparent text-base", className, !fits && "invisible")}
    >
      <span className="invisible">{typed}</span>
      <span className="text-muted">{rest}</span>
    </span>
  );
}
