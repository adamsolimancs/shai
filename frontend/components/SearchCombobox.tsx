"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent, type KeyboardEvent, type ReactNode } from "react";

import TeamLogo from "@/components/ui/TeamLogo";
import { teamById, teamFromSlug, teamHref } from "@/lib/teams";
import { cn, slugifySegment } from "@/lib/utils";

export type SearchSuggestion = {
  type: "player" | "team";
  id: number;
  name: string;
  subtitle: string | null;
  url: string;
};

type SearchStatus = "idle" | "loading" | "success" | "error";

const DEBOUNCE_MS = 175;
const MIN_QUERY_LENGTH = 2;

function SearchIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={1.5}
      stroke="currentColor"
      className="h-5 w-5"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="m21 21-4.35-4.35m1.6-5.4a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z"
      />
    </svg>
  );
}

const INPUT_ID = "site-search";
const LISTBOX_ID = `${INPUT_ID}-listbox`;
const STATUS_ID = `${INPUT_ID}-status`;

export default function SearchCombobox({ className }: { className?: string }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [status, setStatus] = useState<SearchStatus>("idle");
  const [activeIndex, setActiveIndex] = useState(-1);
  const [isFocused, setIsFocused] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    const trimmedQuery = query.trim();
    if (trimmedQuery.length < MIN_QUERY_LENGTH) {
      setSuggestions([]);
      setActiveIndex(-1);
      setStatus("idle");
      return;
    }

    const controller = new AbortController();
    setSuggestions([]);
    setActiveIndex(-1);
    setStatus("loading");

    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: trimmedQuery, limit: "8" });
        const response = await fetch(`/api/search/suggestions?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`Search request failed with ${response.status}`);
        }
        const data = (await response.json()) as SearchSuggestion[];
        if (controller.signal.aborted) {
          return;
        }
        const nextSuggestions = Array.isArray(data) ? data : [];
        setSuggestions(nextSuggestions);
        setActiveIndex(nextSuggestions.length > 0 ? 0 : -1);
        setStatus("success");
      } catch (error) {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return;
        }
        setSuggestions([]);
        setActiveIndex(-1);
        setStatus("error");
      }
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const trimmedQuery = query.trim();
  const meetsMinimum = trimmedQuery.length >= MIN_QUERY_LENGTH;
  const panelOpen = isFocused && isOpen && meetsMinimum && status !== "idle";
  const listboxOpen = panelOpen && status === "success" && suggestions.length > 0;
  const activeSuggestion = activeIndex >= 0 ? suggestions[activeIndex] : undefined;

  const navigate = (suggestion: SearchSuggestion | null) => {
    // Enter before any suggestion arrives: a team name is known locally, anything else is
    // tried as a player.
    const slug = slugifySegment(query);
    const team = teamFromSlug(slug);
    const url = suggestion?.url ?? (team ? teamHref(team) : slug ? `/players/${slug}` : "");
    if (!url) return;
    setQuery("");
    setIsOpen(false);
    inputRef.current?.blur();
    startTransition(() => router.push(url));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    navigate(activeSuggestion ?? suggestions[0] ?? null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      if (isOpen) {
        event.preventDefault();
        setIsOpen(false);
        setActiveIndex(-1);
      }
      return;
    }

    if (!suggestions.length) {
      return;
    }

    if (event.key === "Enter" && activeSuggestion) {
      event.preventDefault();
      navigate(activeSuggestion);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setIsOpen(true);
      setActiveIndex((current) => (current + 1) % suggestions.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setIsOpen(true);
      setActiveIndex((current) =>
        current <= 0 ? suggestions.length - 1 : current - 1,
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      setIsOpen(true);
      setActiveIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setIsOpen(true);
      setActiveIndex(suggestions.length - 1);
    }
  };

  const statusText =
    !meetsMinimum
      ? "Enter at least two characters to search."
      : status === "loading"
        ? "Searching players and teams."
        : status === "error"
          ? "Suggestions are unavailable."
          : suggestions.length > 0
            ? `${suggestions.length} suggestions available.`
            : "No matching players or teams.";

  return (
    <form role="search" className={cn("relative", className)} onSubmit={handleSubmit}>
      <label htmlFor={INPUT_ID} className="sr-only">
        Search players and teams
      </label>
      <button
        type="submit"
        aria-label="Search"
        aria-busy={isPending}
        className="absolute left-0 top-0 flex size-10 items-center justify-center text-muted hover:text-ink"
      >
        {isPending ? (
          <span className="size-4 animate-spin rounded-full border-2 border-line-strong border-t-primary" aria-hidden="true" />
        ) : (
          <SearchIcon />
        )}
      </button>
      <input
        ref={inputRef}
        id={INPUT_ID}
        type="search"
        role="combobox"
        aria-autocomplete="list"
        aria-controls={listboxOpen ? LISTBOX_ID : undefined}
        aria-describedby={STATUS_ID}
        aria-expanded={listboxOpen}
        aria-activedescendant={listboxOpen && activeSuggestion ? `${LISTBOX_ID}-option-${activeIndex}` : undefined}
        autoComplete="off"
        placeholder="Search players, teams"
        value={query}
        onFocus={() => {
          setIsFocused(true);
          if (meetsMinimum) setIsOpen(true);
        }}
        onBlur={() => {
          setIsFocused(false);
          setIsOpen(false);
        }}
        onChange={(event) => {
          setQuery(event.target.value);
          setIsOpen(true);
        }}
        onKeyDown={handleKeyDown}
        // 16px on phones: iOS zooms the page into any smaller field.
        className="field h-10 pl-10 text-base sm:text-sm"
      />

      <span id={STATUS_ID} className="sr-only" aria-live="polite">
        {statusText}
      </span>

      {isFocused && isOpen && trimmedQuery.length === 1 ? (
        <SearchPanel>
          <p className="px-4 py-3 text-sm text-muted">Type one more character to search.</p>
        </SearchPanel>
      ) : null}

      {panelOpen ? (
        <SearchPanel>
          {status === "loading" ? (
            <p className="px-4 py-3 text-sm text-muted">Searching…</p>
          ) : status === "error" ? (
            <p className="px-4 py-3 text-sm text-muted">Suggestions are unavailable. Press Enter to search players.</p>
          ) : suggestions.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted">No matching players or teams.</p>
          ) : (
            <ul id={LISTBOX_ID} role="listbox" aria-label="Search suggestions" className="py-1.5">
              {suggestions.map((suggestion, index) => {
                const team = suggestion.type === "team" ? teamById(suggestion.id) : undefined;
                return (
                  <li
                    id={`${LISTBOX_ID}-option-${index}`}
                    key={`${suggestion.type}-${suggestion.id}`}
                    role="option"
                    aria-selected={activeIndex === index}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      navigate(suggestion);
                    }}
                    onMouseEnter={() => setActiveIndex(index)}
                    className="flex cursor-pointer items-center gap-3 px-4 py-2 text-sm aria-selected:bg-sunken"
                  >
                    {team ? <TeamLogo team={team} size={22} /> : null}
                    <span className="min-w-0 flex-1 truncate font-semibold">{suggestion.name}</span>
                    <span className="shrink-0 text-xs text-muted">
                      {suggestion.type === "team" ? "Team" : suggestion.subtitle || "Player"}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </SearchPanel>
      ) : null}
    </form>
  );
}

function SearchPanel({ children }: { children: ReactNode }) {
  return (
    <div className="panel absolute left-0 top-[calc(100%+0.375rem)] z-50 max-h-[70vh] w-full min-w-[min(18rem,calc(100vw-6rem))] overflow-y-auto shadow-popover">
      {children}
    </div>
  );
}
