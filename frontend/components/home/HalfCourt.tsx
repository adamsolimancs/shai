// A real half court seen from above, in feet: baseline on the right, half-court line on the
// left. Decoration only.
const WIDTH = 50;
const DEPTH = 47;
const MIDDLE = WIDTH / 2;
const RIM = DEPTH - 5.25;
const ARC = 23.75;
const CORNER = 22;
// Where the straight corner three meets the arc.
const BREAK = RIM - Math.sqrt(ARC ** 2 - CORNER ** 2);
const FREE_THROW = DEPTH - 19;
const BACKBOARD = DEPTH - 4;
// The center circle reaches past half court, and the lines need room for their own width.
const LEFT = -6.5;

export default function HalfCourt({ className }: { className?: string }) {
  return (
    <svg
      viewBox={`${LEFT} 0 ${DEPTH - LEFT} ${WIDTH}`}
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1}
      aria-hidden="true"
    >
      <g className="[&>*]:[vector-effect:non-scaling-stroke]">
        <path d={`M0 0V${WIDTH}M0 0H${DEPTH}V${WIDTH}H0`} />
        <circle cx={0} cy={MIDDLE} r={6} />
        <circle cx={0} cy={MIDDLE} r={2} />
        <path d={`M${DEPTH} ${MIDDLE - CORNER}H${BREAK}A${ARC} ${ARC} 0 0 0 ${BREAK} ${MIDDLE + CORNER}H${DEPTH}`} />
        <path d={`M${DEPTH} ${MIDDLE - 8}H${FREE_THROW}V${MIDDLE + 8}H${DEPTH}`} />
        <path d={`M${FREE_THROW} ${MIDDLE - 6}A6 6 0 0 0 ${FREE_THROW} ${MIDDLE + 6}`} />
        {/* The half of the free-throw circle inside the key is dashed on a real floor too. */}
        <path d={`M${FREE_THROW} ${MIDDLE - 6}A6 6 0 0 1 ${FREE_THROW} ${MIDDLE + 6}`} strokeDasharray="6 6" />
        <path d={`M${BACKBOARD} ${MIDDLE - 4}H${RIM}A4 4 0 0 0 ${RIM} ${MIDDLE + 4}H${BACKBOARD}`} />
        <path d={`M${BACKBOARD} ${MIDDLE - 3}V${MIDDLE + 3}`} />
        <circle cx={RIM} cy={MIDDLE} r={0.75} />
      </g>
    </svg>
  );
}
