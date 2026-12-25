import type { AssistantCard } from "@/lib/assistant/protocol";

// Every address a tool returned for this question, with the card to show if the answer links
// to it. An address that is not in here never reaches the browser as a link.
export class LinkBook {
  private readonly cards = new Map<string, AssistantCard | null>();

  // Returns the address to put in the tool result.
  add(card: AssistantCard): string {
    // A richer card may already be there, such as a player's from their own profile.
    const known = this.cards.get(card.href);
    if (!known || ("detail" in card && card.detail && !("detail" in known && known.detail))) this.cards.set(card.href, card);
    return card.href;
  }

  // For an address whose card would need facts the tool does not have.
  addWithoutCard(href: string): string {
    if (!this.cards.has(href)) this.cards.set(href, null);
    return href;
  }

  has(href: string): boolean {
    return this.cards.has(href);
  }

  get(href: string): AssistantCard | undefined {
    return this.cards.get(href) ?? undefined;
  }
}

// A web address safe to print inside a Markdown link, or null.
export function webAddress(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.href.replace(/[()|]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  } catch {
    return null;
  }
}

const MAX_LABEL = 400;
const MAX_ADDRESS = 2_000;
const ADDRESS_START = /https?:\/\/|www\./iy;
const ADDRESS_STARTS = ["https://", "http://", "www."];
const ADDRESS = /[^\s<>"'`|\\\])]+/y;

// Either the end of a construct, "wait" when more text could complete it, or null when this
// is not one.
type Scan<T> = T | "wait" | null;

function scanBrackets(text: string, start: number, open: string, close: string, limit: number): Scan<number> {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (i - start > limit || (text[i] === "\n" && /^\n[ \t]*\n/.test(text.slice(i)))) return null;
    if (text[i] === "\\") i += 1;
    else if (text[i] === open) depth += 1;
    else if (text[i] === close && --depth === 0) return i;
  }
  return "wait";
}

// Turns every link in streamed Markdown that no tool returned into plain text. Text goes out
// as soon as it cannot be the start of a link, so a link cut in half by the stream is held
// until the rest arrives.
//
// Brackets and "<" that are only text go out escaped, and a removed tag leaves a space, so what
// is left on either side cannot join into a new link. A Markdown reader still finds addresses in
// ways this cannot foresee ("https:\\//" for one), so the page has the last word: it makes a link
// only of the addresses passed to `approve`, which hears of each one before its text is sent.
export class LinkFilter {
  private held = "";
  private readonly approved = new Set<string>();
  private readonly used = new Map<string, AssistantCard>();

  constructor(private readonly links: LinkBook, private readonly approve: (href: string) => void = () => {}) {}

  push(chunk: string): string {
    this.held += chunk;
    return this.drain(false);
  }

  // The end of a piece of text: nothing more can complete what is held.
  flush(): string {
    return this.drain(true);
  }

  // Cards for the links that were kept, in the order they appear.
  cards(): AssistantCard[] {
    return [...this.used.values()];
  }

  private drain(final: boolean): string {
    const { output, rest } = this.clean(this.held, final);
    this.held = rest;
    return output;
  }

  private keep(href: string): boolean {
    if (!this.links.has(href)) return false;
    const card = this.links.get(href);
    if (card) this.used.set(href, card);
    if (!this.approved.has(href)) {
      this.approved.add(href);
      this.approve(href);
    }
    return true;
  }

  private clean(text: string, final: boolean): { output: string; rest: string } {
    let output = "";
    let i = 0;
    while (i < text.length) {
      const step = this.step(text, i, final);
      if (step === "wait") return { output, rest: text.slice(i) };
      output += step.text;
      i = step.next;
    }
    return { output, rest: "" };
  }

  private step(text: string, i: number, final: boolean): { text: string; next: number } | "wait" {
    const char = text[i];
    const last = i === text.length - 1;
    if (char === "\\") {
      if (last && !final) return "wait";
      const size = /[\\!-/:-@[-`{-~]/.test(text[i + 1] ?? "") ? 2 : 1;
      return { text: text.slice(i, i + size), next: i + size };
    }
    if (char === "!") {
      if (last && !final) return "wait";
      return text[i + 1] === "[" ? this.bracket(text, i + 1, final, true) : { text: char, next: i + 1 };
    }
    if (char === "[") return this.bracket(text, i, final, false);
    if (char === "<") return this.angle(text, i, final);
    if (/[hw]/i.test(char)) return this.address(text, i, final);
    return { text: char, next: i + 1 };
  }

  private bracket(text: string, start: number, final: boolean, image: boolean): { text: string; next: number } | "wait" {
    const end = scanBrackets(text, start, "[", "]", MAX_LABEL);
    if (end === "wait" && !final) return "wait";
    if (typeof end !== "number") return { text: "\\[", next: start + 1 }; // Never closed.

    const inside = () => this.clean(text.slice(start + 1, end), true).output;
    const after = text[end + 1];
    if (after === undefined && !final) return "wait";
    if (after === "[") {
      // [label][reference]
      const close = scanBrackets(text, end + 1, "[", "]", MAX_LABEL);
      if (close === "wait" && !final) return "wait";
      return { text: inside(), next: typeof close === "number" ? close + 1 : end + 2 };
    }
    // [reference]: address
    if (after === ":") return { text: inside(), next: end + 1 };
    if (after !== "(") return { text: image ? inside() : `\\[${inside()}\\]`, next: end + 1 };

    const close = scanBrackets(text, end + 1, "(", ")", MAX_ADDRESS);
    if (close === "wait" && !final) return "wait";
    if (typeof close !== "number") {
      // Cut off inside the address: drop what there is of it.
      const cut = text.slice(end + 2).search(/\s/);
      return { text: inside(), next: cut === -1 ? text.length : end + 2 + cut };
    }
    const href = text.slice(end + 2, close).trim().split(/\s/)[0].replace(/^<|>$/g, "");
    const label = inside();
    return { text: !image && label.trim() && this.keep(href) ? `[${label}](${href})` : label, next: close + 1 };
  }

  // <https://address> or an HTML tag. "<5 games" is neither.
  private angle(text: string, start: number, final: boolean): { text: string; next: number } | "wait" {
    if (start === text.length - 1 && !final) return "wait";
    if (!/[a-z/!?]/i.test(text[start + 1] ?? "")) return { text: "\\<", next: start + 1 };
    const end = text.slice(start, start + MAX_ADDRESS).search(/[>\n]/);
    if (end === -1 && !final && text.length - start < MAX_ADDRESS) return "wait";
    if (end === -1 || text[start + end] === "\n") return { text: "\\<", next: start + 1 };
    const inside = text.slice(start + 1, start + end);
    return { text: /^https?:/i.test(inside) ? this.bare(inside) : " ", next: start + end + 1 };
  }

  private address(text: string, start: number, final: boolean): { text: string; next: number } | "wait" {
    ADDRESS_START.lastIndex = start;
    if (!ADDRESS_START.test(text)) {
      const tail = text.slice(start).toLowerCase();
      if (!final && ADDRESS_STARTS.some((prefix) => prefix.startsWith(tail))) return "wait";
      return { text: text[start], next: start + 1 };
    }
    ADDRESS.lastIndex = start;
    const found = ADDRESS.exec(text)?.[0] ?? "";
    if (start + found.length === text.length && !final && found.length < MAX_ADDRESS) return "wait";
    const address = found.replace(/[.,;:!?*_~]+$/, "");
    return { text: this.bare(address), next: start + address.length };
  }

  // An address on its own. An unknown one shrinks to its site name, which nothing turns into a link.
  private bare(address: string): string {
    return this.keep(address) ? address : address.replace(/^(https?:\/\/)?(www\.)*/i, "").split(/[/?#]/)[0];
  }
}
