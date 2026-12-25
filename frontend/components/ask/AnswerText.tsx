import { createContext, memo, useContext, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { isSafeAddress, isSitePath } from "@/components/ask/conversation";
import { settle } from "@/components/ask/unfinished";
import Link from "@/components/ui/Link";

// Draws an answer. It can repeat what other people wrote in headlines and video titles, so
// nothing in it is trusted: no HTML, no pictures, and only the links the server announced.

const ELEMENTS = [
  "a", "blockquote", "br", "code", "del", "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p", "pre", "strong",
  "table", "tbody", "td", "th", "thead", "tr", "ul",
];

// Markdown writes some characters of an address as %XX. This is the same address as it does.
const encoded = (href: string) => {
  try {
    return encodeURI(href).replace(/%25/g, "%");
  } catch {
    return href; // Half of a surrogate pair.
  }
};

// The announced address that `href` is, or null. What gets linked is the announced one.
export function approvedAddress(href: string | undefined, links: string[]): string | null {
  return links.find((link) => (link === href || encoded(link) === href) && isSafeAddress(link)) ?? null;
}

// The parts below have to stay the same functions while an answer grows, or every new word
// would build its links and tables again.
const Links = createContext<string[]>([]);

function AnswerLink({ href, children }: { href?: string; children?: ReactNode }) {
  const address = approvedAddress(href, useContext(Links));
  if (!address) return <>{children}</>;
  if (isSitePath(address)) return <Link href={address} className="link">{children}</Link>;
  return <a href={address} target="_blank" rel="noopener noreferrer" className="link">{children}</a>;
}

const heading = ({ children }: { children?: ReactNode }) => <p className="mt-5 font-semibold first:mt-0">{children}</p>;

const COMPONENTS: Components = {
  a: ({ href, children }) => <AnswerLink href={href}>{children}</AnswerLink>,
  p: ({ children }) => <p className="mt-3 first:mt-0">{children}</p>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  ul: ({ children }) => <ul className="mt-3 list-disc space-y-1.5 pl-5 marker:text-muted first:mt-0">{children}</ul>,
  ol: ({ children, start }) => <ol start={start} className="mt-3 list-decimal space-y-1.5 pl-6 marker:text-muted first:mt-0">{children}</ol>,
  blockquote: ({ children }) => <blockquote className="mt-3 border-l-2 border-line pl-4 text-muted">{children}</blockquote>,
  code: ({ children }) => <code className="rounded bg-sunken px-1 py-0.5 text-[0.9em]">{children}</code>,
  pre: ({ children }) => <pre className="mt-3 overflow-x-auto rounded-lg bg-sunken p-3">{children}</pre>,
  hr: () => <hr className="my-5 border-line" />,
  // The page has its own headings. One in an answer is a line of its text.
  h1: heading, h2: heading, h3: heading, h4: heading, h5: heading, h6: heading,
  table: ({ children }) => (
    <div className="table-frame mt-4 first:mt-0" tabIndex={0} role="region" aria-label="Table in the answer">
      <table className="stat-table sticky-first">{children}</table>
    </div>
  ),
  // The first column stays put when the table scrolls. Words line up on the left, figures on the right.
  th: ({ children, className }) => <th scope="col" className={className}>{children}</th>,
  td: ({ children, className }) => <td className={className}>{children}</td>,
};

type Element = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Element[] };

const textOf = (node: Element): string => node.value ?? (node.children ?? []).map(textOf).join("");
const all = (node: Element, tag: string): Element[] =>
  (node.children ?? []).flatMap((child) => (child.tagName === tag ? [child] : all(child, tag)));
const FIGURE = /^[\s\d.,%+\-–—:/$()#]*$/;

// Marks the cells of every column that holds words.
function alignColumns() {
  return (tree: Element) => {
    for (const table of all(tree, "table")) {
      const head = all(table, "th");
      const rows = all(table, "tbody").flatMap((body) => all(body, "tr")).map((row) => all(row, "td"));
      for (const [column, title] of head.entries()) {
        const cells = rows.flatMap((row) => row[column] ?? []);
        if (cells.every((cell) => FIGURE.test(textOf(cell)))) continue;
        for (const cell of [title, ...cells]) cell.properties = { ...cell.properties, className: "left" };
      }
    }
  };
}

type AnswerTextProps = { text: string; links: string[]; isArriving?: boolean };

export default memo(function AnswerText({ text, links, isArriving = false }: AnswerTextProps) {
  return (
    <Links value={links}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[alignColumns]}
        allowedElements={ELEMENTS}
        unwrapDisallowed
        skipHtml
        components={COMPONENTS}
      >
        {isArriving ? settle(text) : text}
      </Markdown>
    </Links>
  );
});
