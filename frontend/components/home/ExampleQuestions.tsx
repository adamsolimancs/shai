import Link from "@/components/ui/Link";
import { askHref } from "@/lib/searchIntent";

// Two for people new to the game and two for people who follow it. None of them depends on
// what is being played right now, so they work in summer too.
export const QUESTIONS = [
  "How does the play-in tournament work?",
  "Who won the last five MVP awards?",
  "What is true shooting percentage?",
  "Who scored the most points in a game since 2000?",
];

// Questions to press instead of typing one. On a phone they stay on one line and scroll.
export default function ExampleQuestions() {
  return (
    <ul aria-label="Example questions" className="-mx-4 mt-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0">
      {QUESTIONS.map((question) => (
        <li key={question} className="shrink-0">
          <Link href={askHref(question)} className="button px-3.5 font-normal sm:min-h-9">
            {question}
          </Link>
        </li>
      ))}
    </ul>
  );
}
