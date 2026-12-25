import SearchCombobox from "@/components/SearchCombobox";
import ExampleQuestions from "@/components/home/ExampleQuestions";
import HalfCourt from "@/components/home/HalfCourt";

export default function Hero({ questions = [] }: { questions?: string[] }) {
  return (
    // Pulled up to the header, so the court runs off under it.
    <div className="relative -mt-6 pb-8 pt-8 sm:pb-10 sm:pt-14 md:-mt-10">
      <div aria-hidden="true" className="court-fade pointer-events-none absolute inset-0 overflow-hidden">
        <HalfCourt className="absolute right-0 top-[48%] h-[34rem] max-w-none -translate-y-1/2 text-court sm:h-[40.625rem]" />
      </div>
      <div className="relative max-w-2xl">
        <h1 className="text-3xl sm:text-[2.75rem] sm:leading-[1.15]">Ask anything about basketball</h1>
        <SearchCombobox size="hero" className="mt-5 sm:mt-7" />
        <ExampleQuestions questions={questions} />
      </div>
    </div>
  );
}
