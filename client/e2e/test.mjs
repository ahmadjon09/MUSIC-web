/**
 * node:test with a sensible default: any single check gets 60 seconds, but the whole file
 * (a long matrix of them) is not cut off by one global limit.
 */
import { describe, it as nodeIt, before, after } from 'node:test';

const it = (name, optionsOrFn, maybeFn) => {
  const fn = typeof optionsOrFn === 'function' ? optionsOrFn : maybeFn;
  const options = typeof optionsOrFn === 'function' ? {} : optionsOrFn;
  return nodeIt(name, { timeout: 60_000, ...options }, fn);
};

export { describe, it, before, after };
