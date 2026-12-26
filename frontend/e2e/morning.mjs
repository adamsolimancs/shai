// Loaded into the website's server for the browser tests. It is always nine in the morning in
// New York there: last night's games are over and tonight's are far off. Without this, the
// slate on show would depend on when the tests run. The day itself is real, as in fixtures.mjs.
const Real = Date;
const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Real());
const [hour, minute] = ['hour', 'minute'].map(type => Number(parts.find(part => part.type === type).value));
const shift = ((9 - hour) * 60 - minute) * 60_000;
const now = () => Real.now() + shift;

globalThis.Date = new Proxy(Real, {
  construct: (target, args, self) => Reflect.construct(target, args.length ? args : [now()], self),
  get: (target, key) => (key === 'now' ? now : Reflect.get(target, key)),
});
