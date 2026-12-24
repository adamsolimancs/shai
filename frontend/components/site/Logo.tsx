// The ShAI mark: half basketball, half brain. Drawn as strokes so it follows the text color.
export default function Logo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="212 212 600 600"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={42}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="512" cy="512" r="276" />
      <path strokeLinecap="butt" d="M518 236v552M236 512h282" />
      <path strokeLinecap="butt" d="M340 305c92 60 126 130 126 207s-34 147-126 207" />
      <path d="M518 238c118 6 190 66 176 128-4 22-10 38-20 52" />
      <path d="M584 342c40 18 40 74-1 92" />
      <path d="M588 550c42 0 66-22 71-62 52-4 80 38 84 78 26 22 30 46 20 76" />
      <path d="M663 608c-34 8-54 30-58 64m-28-16c30 18 32 48 14 82-14 26-36 38-68 40" />
    </svg>
  );
}
