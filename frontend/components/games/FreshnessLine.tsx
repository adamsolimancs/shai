import type { Freshness } from "@/lib/freshness";

export default function FreshnessLine({ freshness }: { freshness: Freshness }) {
  if (!freshness.text) return null;
  if (freshness.late) {
    return (
      <p role="status" className="inline-block rounded-lg bg-warn-surface px-2.5 py-1 text-sm font-medium text-warn-ink">
        {freshness.text}
      </p>
    );
  }
  return <p className="text-sm text-muted">{freshness.text}</p>;
}
