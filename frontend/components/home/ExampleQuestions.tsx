import Link from "@/components/ui/Link";

// Questions to press instead of typing one. On a phone they stay on one line and scroll.
export default function ExampleQuestions({ questions }: { questions: string[] }) {
  if (!questions.length) return null;
  return (
    <ul aria-label="Example questions" className="-mx-4 mt-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0">
      {questions.map((question) => (
        <li key={question} className="shrink-0">
          <Link href={`/ask?${new URLSearchParams({ q: question })}`} className="button px-3.5 font-normal sm:min-h-9">
            {question}
          </Link>
        </li>
      ))}
    </ul>
  );
}
