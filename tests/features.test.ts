import { describe, expect, it } from 'vitest';
import { createFeaturesReader, type Features } from '../src/features.js';
import type { McpConfig } from '../src/config.js';

const config = {} as McpConfig;
const ON: Features = { glosses: true, courses: true, articleParts: true, traces: true };
const OFF: Features = { glosses: false, courses: false, articleParts: false, traces: false };

/** A reader over a scripted API and a clock the test moves. */
function reader(answers: (Features | undefined)[]) {
  let now = 0;
  let asked = 0;
  const read = createFeaturesReader(config, {
    freshMs: 60_000,
    staleMs: 600_000,
    now: () => now,
    ask: async () => {
      asked += 1;
      return answers.shift();
    },
  });
  return { read, asked: () => asked, advance: (ms: number) => void (now += ms) };
}

describe('the features, remembered for a short time', () => {
  it('asks once and uses the answer for a minute', async () => {
    const r = reader([ON, OFF]);
    expect(await r.read()).toEqual(ON);
    r.advance(59_999);
    expect(await r.read()).toEqual(ON);
    expect(r.asked()).toBe(1);
    r.advance(1);
    expect(await r.read()).toEqual(OFF);
    expect(r.asked()).toBe(2);
  });

  it('is closed when the API has never said', async () => {
    const r = reader([undefined]);
    expect(await r.read()).toEqual(OFF);
  });

  it('keeps the last good answer while the API cannot say, for ten minutes from when it was given, then closes', async () => {
    const r = reader([ON, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
    expect(await r.read()).toEqual(ON);
    r.advance(60_000);
    expect(await r.read()).toEqual(ON);
    // Asked once a minute while it fails: nine more minutes, nine more questions.
    for (let minute = 2; minute <= 9; minute++) {
      r.advance(60_000);
      expect(await r.read()).toEqual(ON);
    }
    r.advance(59_999);
    expect(await r.read()).toEqual(ON);
    r.advance(1);
    expect(await r.read()).toEqual(OFF);
    expect(r.asked()).toBe(11);
  });

  it('asks a failing API once a minute at most, not at every request', async () => {
    const r = reader([undefined, ON]);
    expect(await r.read()).toEqual(OFF);
    expect(await r.read()).toEqual(OFF);
    r.advance(59_999);
    expect(await r.read()).toEqual(OFF);
    expect(r.asked()).toBe(1);
    r.advance(1);
    expect(await r.read()).toEqual(ON);
    expect(r.asked()).toBe(2);
  });

  it('an API that throws is an API that cannot say', async () => {
    let asked = 0;
    const read = createFeaturesReader(config, {
      freshMs: 0,
      ask: async () => {
        asked += 1;
        throw new Error('down');
      },
    });
    expect(await read()).toEqual(OFF);
    expect(asked).toBe(1);
  });

  it('a clock that went back makes what is remembered old, never fresh for longer', async () => {
    const r = reader([ON, OFF]);
    expect(await r.read()).toEqual(ON);
    r.advance(-3_600_000);
    expect(await r.read()).toEqual(OFF);
    expect(r.asked()).toBe(2);
  });

  it('requests that arrive together share one question', async () => {
    const r = reader([ON]);
    expect(await Promise.all([r.read(), r.read(), r.read()])).toEqual([ON, ON, ON]);
    expect(r.asked()).toBe(1);
  });
});
