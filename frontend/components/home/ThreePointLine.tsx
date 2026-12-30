// The NBA's three-point line to scale, in feet, with the basket at the bottom: an arc around
// the rim that turns into straight lines in the corners. Decoration only.
const ARC = 23.75;
const CORNER = 22;
const RIM_TO_BASELINE = 5.25;
// Where the arc meets the straight corner lines, measured up from the rim.
const BREAK = Math.sqrt(ARC ** 2 - CORNER ** 2);

export default function ThreePointLine({ className }: { className?: string }) {
  return (
    <svg viewBox={`${-ARC} ${-ARC} ${2 * ARC} ${ARC + RIM_TO_BASELINE}`} className={className} fill="none" stroke="currentColor" overflow="visible" aria-hidden="true">
      <path
        className="[vector-effect:non-scaling-stroke]"
        d={`M${-CORNER} ${RIM_TO_BASELINE}V${-BREAK}A${ARC} ${ARC} 0 0 1 ${CORNER} ${-BREAK}V${RIM_TO_BASELINE}`}
      />
    </svg>
  );
}
