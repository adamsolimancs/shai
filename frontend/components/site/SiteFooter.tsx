export default function SiteFooter() {
  return (
    <footer className="mt-auto border-t border-line bg-surface">
      <div className="shell flex flex-col gap-2 py-8 text-sm text-muted">
        <p className="text-ink">Scores, standings and stats are updated once a day, in the morning.</p>
        <p>
          Data: <a className="link" href="https://github.com/sportsdataverse/sportsdataverse-data">SportsDataverse</a>{" "}
          (sportsdataverse.org),{" "}
          <a className="link" href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>, adapted by ShAI
        </p>
        <p>
          Player details, awards and seasons before 1996–97: <a className="link" href="https://www.nba.com/stats">NBA.com</a>
        </p>
        <p className="max-w-prose">
          ShAI is not affiliated with, endorsed by, or associated with the National Basketball Association or Shai
          Gilgeous-Alexander.
        </p>
        <p>© {new Date().getFullYear()} ShAI</p>
      </div>
    </footer>
  );
}
