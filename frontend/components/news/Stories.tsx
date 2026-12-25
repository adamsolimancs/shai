import { StorySource } from "@/components/news/Headlines";
import RemoteImage from "@/components/ui/RemoteImage";
import { easternDate, formatDate, relativeDay } from "@/lib/dates";
import { storiesByDay, storyImage, storyTitle } from "@/lib/news";
import type { NewsArticle } from "@/lib/types";
import { cn } from "@/lib/utils";

const BESIDE_LEAD = 3;

function StoryLink({ story }: { story: NewsArticle }) {
  return (
    <a href={story.url} target="_blank" rel="noopener noreferrer" className="underline-offset-3 hover:underline">
      {storyTitle(story.title)}
    </a>
  );
}

// The newest story leads, the next three stand beside it, and the rest follow by day.
export default function Stories({ stories }: { stories: NewsArticle[] }) {
  const [lead, ...others] = stories;
  const beside = others.slice(0, BESIDE_LEAD);
  return (
    <div className="space-y-12">
      <div className={cn("grid gap-x-12 gap-y-8", beside.length && "lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]")}>
        <Lead story={lead} />
        {beside.length ? (
          <ul className="lg:-mt-5">
            {beside.map((story) => (
              <li key={story.id} className="border-t border-line py-5 lg:first:border-t-0">
                <article className="space-y-1.5">
                  <h2 className="text-lg leading-snug text-pretty">
                    <StoryLink story={story} />
                  </h2>
                  <StorySource article={story} />
                </article>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {storiesByDay(others.slice(BESIDE_LEAD)).map(({ date, stories: ofDay }) => (
        <Day key={date} date={date} stories={ofDay} />
      ))}
    </div>
  );
}

function Lead({ story }: { story: NewsArticle }) {
  const image = storyImage(story);
  return (
    <article className="space-y-3">
      {image ? <RemoteImage src={image} className="mb-5 aspect-video w-full rounded-xl bg-sunken object-cover" /> : null}
      <h2 className="text-2xl leading-tight tracking-tight text-pretty sm:text-4xl sm:leading-[1.15]">
        <StoryLink story={story} />
      </h2>
      {story.summary ? <p className="line-clamp-4 max-w-prose text-base text-muted sm:text-lg">{story.summary}</p> : null}
      <StorySource article={story} />
    </article>
  );
}

const DAY_NAMES = { today: "Today", yesterday: "Yesterday", tomorrow: "" };

function Day({ date, stories }: { date: string; stories: NewsArticle[] }) {
  const relative = date ? relativeDay(date, easternDate()) : null;
  const name = (relative && DAY_NAMES[relative]) || formatDate(date) || "Earlier";
  const id = `stories-${date || "undated"}`;
  return (
    <section aria-labelledby={id} className="border-t border-line-strong pt-4 lg:grid lg:grid-cols-[10rem_minmax(0,1fr)] lg:gap-x-10">
      <h2 id={id} className="max-lg:mb-1">{name}</h2>
      <ul className="grid gap-x-10 md:grid-cols-2">
        {stories.map((story, index) => {
          const image = storyImage(story);
          return (
            <li key={story.id} className={cn("border-line py-5", index > 0 && "border-t", index === 1 && "md:border-t-0", index < 2 && "lg:pt-1")}>
              <article className="flex items-start gap-4">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <h3 className="text-base leading-snug text-pretty">
                    <StoryLink story={story} />
                  </h3>
                  {story.summary ? <p className="line-clamp-3 text-sm text-muted">{story.summary}</p> : null}
                  <StorySource article={story} dated={relative === "today"} />
                </div>
                {image ? <RemoteImage src={image} className="aspect-[4/3] w-24 shrink-0 rounded-lg bg-sunken object-cover sm:w-28" /> : null}
              </article>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
