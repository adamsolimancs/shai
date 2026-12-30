import { readFileSync } from 'node:fs';

// Loaded into the website's server for the browser tests, which decide what time it is there.
// The slate on show depends on it, and must not depend on when the tests run. The file holds
// how far that clock is from the real one: see `setClock` in fixtures.mjs.
const Real = Date;
const now = () => Real.now() + Number(readFileSync(process.env.FIXTURE_CLOCK, 'utf8'));

globalThis.Date = new Proxy(Real, {
  construct: (target, args, self) => Reflect.construct(target, args.length ? args : [now()], self),
  get: (target, key) => (key === 'now' ? now : Reflect.get(target, key)),
});
