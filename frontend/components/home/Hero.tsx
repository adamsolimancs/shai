import SearchCombobox from "@/components/SearchCombobox";
import ExampleQuestions from "@/components/home/ExampleQuestions";
import { NAME_HINTS, QUESTION_HINTS } from "@/components/home/hints";
import ThreePointLine from "@/components/home/ThreePointLine";
import { assistantEnabled } from "@/lib/assistant/config";

// Without an OpenAI key nothing can be asked, so nothing here invites it.
export default function Hero() {
  const assistant = assistantEnabled();
  return (
    // Pulled up to the header, so the drawing begins right under it.
    <div className="relative -mt-6 pb-10 pt-9 text-center sm:pb-14 sm:pt-18 md:-mt-10">
      {/* The basket is far below, and the three-point line rises over the question. */}
      <div aria-hidden="true" className="court-fade pointer-events-none absolute inset-x-[calc(50%-50vw)] inset-y-0 overflow-hidden">
        <ThreePointLine className="absolute left-1/2 top-4 w-[44rem] max-w-none -translate-x-1/2 text-court sm:w-[112rem]" />
      </div>
      <div className="relative mx-auto max-w-3xl">
        <h1 className="text-3xl sm:text-5xl sm:leading-[1.1]">
          {assistant ? "Ask anything about basketball" : "Find any player or team"}
        </h1>
        {assistant ? (
          <p className="mx-auto mt-3 max-w-xl text-balance text-muted sm:mt-4 sm:text-lg">
            ShAI is an AI that looks up the real numbers for you: box&nbsp;scores, this season’s stats and league history back to 1946.
          </p>
        ) : null}
        <SearchCombobox size="hero" assistant={assistant} hints={assistant ? QUESTION_HINTS : NAME_HINTS} className="mt-6 text-left sm:mt-8" />
      </div>
      {assistant ? <ExampleQuestions className="relative mt-5 sm:mx-auto sm:max-w-4xl sm:justify-center" /> : null}
    </div>
  );
}
