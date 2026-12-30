import Link from "@/components/ui/Link";
import { askHref } from "@/lib/searchIntent";
import { cn } from "@/lib/utils";

// One of each kind: a comparison, the format, the news, a record, tactics and awards. None of
// them depends on what is being played right now, so they work in summer too.
export const QUESTIONS = [
  "Is LeBron or Jordan the better scorer?",
  "How does the play-in tournament work?",
  "What’s the biggest NBA news right now?",
  "Who scored the most points in a game since 2000?",
  "Explain zone defense like I’m new",
  "Who won the last five MVP awards?",
];

// Questions to press instead of typing one. On a phone they stay on one line and scroll.
export default function ExampleQuestions({ className }: { className?: string }) {
  return (
    <ul
      aria-label="Example questions"
      className={cn("-mx-4 mt-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0", className)}
    >
      {QUESTIONS.map((question) => (
        <li key={question} className="shrink-0">
          <Link href={askHref(question)} className="button rounded-full! px-4 font-normal sm:min-h-9">
            {question}
          </Link>
        </li>
      ))}
    </ul>
  );
}
