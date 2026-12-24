import type { Honor } from "@/lib/awards";
import { plural } from "@/lib/format";

export default function Honors({ honors, monthly }: { honors: Honor[]; monthly: Honor[] }) {
  return (
    <>
      <ul className="grid gap-x-10 sm:grid-cols-2 lg:grid-cols-3">
        {honors.map((honor) => (
          <li key={honor.key} className="flex items-baseline gap-3 border-t border-line py-2.5">
            {/* The count is the news for anything won more than once. */}
            <span className="num w-7 shrink-0 text-right text-lg font-bold">{honor.key === "hall" ? "" : honor.count}</span>
            <span className="min-w-0">
              <span className="font-semibold">{honor.label}</span>
              {honor.detail ? <span className="text-sm text-muted">, {honor.detail}</span> : null}
              {honor.years ? <span className="block text-sm text-muted">{honor.years}</span> : null}
            </span>
          </li>
        ))}
      </ul>
      {monthly.length ? (
        <p className="mt-3 text-sm text-muted">
          Also {monthly.map((honor) => `${honor.label} ${plural(honor.count, "time")}`).join(", ")}.
        </p>
      ) : null}
    </>
  );
}
