// Makes the end of a Markdown answer that is still arriving safe to draw. Half a table would
// show as a line of bars, "**LeB" as two stars, and a lone "-" turns the line above it into a
// heading. Each would flash for a moment and then change.

const TABLE_LINE = /^\s*\|/;
// A line that is only the start of a list item, table, heading, quote or rule.
const ONLY_MARKS = /^[\s\-*+_=#>|:`~]*$|^\s*\d+[.)]\s*$/;

export function settle(text: string): string {
  const lines = text.split("\n");
  if (ONLY_MARKS.test(lines.at(-1)!) || TABLE_LINE.test(lines.at(-1)!)) lines.pop();

  // A table is one from its second line on. Until then there is nothing to show.
  let start = lines.length;
  while (start > 0 && TABLE_LINE.test(lines[start - 1])) start -= 1;
  if (lines.length - start === 1) lines.pop();
  if (!lines.length || start < lines.length) return lines.join("\n");

  lines.push(closeMarks(lines.pop()!));
  return lines.join("\n");
}

// The bold, italic and code that a line begins and does not end.
function openMarks(line: string): string[] {
  const open: string[] = [];
  // A bullet can be a star, and an address can hold anything.
  const words = line.replace(/^\s*[*+-]\s+/, "").replace(/\]\([^)\s]*\)|https?:\/\/\S+/g, "]");
  for (const { 0: mark, index } of words.matchAll(/\\.|`+|\*{1,2}/g)) {
    if (mark.startsWith("\\")) continue;
    if (open.at(-1) === mark && /\S/.test(words[index - 1] ?? "")) open.pop();
    else if (!open.at(-1)?.startsWith("`") && /\S/.test(words[index + mark.length] ?? "")) open.push(mark);
  }
  return open;
}

function closeMarks(line: string): string {
  const body = line.replace(/(?<!\\)[*`]+$/, "");
  // Marks at the very end either end all that is open, or have nothing to style yet.
  const open = openMarks(body);
  return (open.length ? body.trimEnd() : body) + open.toReversed().join("");
}
