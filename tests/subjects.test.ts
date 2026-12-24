import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SUBJECT_LABELS, subjectInput, subjectWords } from '../src/subjects.js';

// The core owns the subjects (apps/server/src/lingo/subjects.ts); the contract carries them.
function pins(): { study_subjects: { subjects: { id: string; label: string }[] } } {
  for (let dir = dirname(fileURLToPath(import.meta.url)); ; dir = dirname(dir)) {
    const file = join(dir, 'conventions', 'contract', 'pins.json');
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
    if (dirname(dir) === dir) throw new Error('conventions/contract/pins.json not found');
  }
}

describe('the subjects', () => {
  it('are the contract’s, in its order', () => {
    expect(Object.entries(SUBJECT_LABELS)).toEqual(pins().study_subjects.subjects.map((s) => [s.id, s.label]));
  });

  it('refuse an unknown one, naming the list', () => {
    expect(subjectInput.safeParse('PROPRIETA_INTELLETTUALE').success).toBe(true);
    const refused = subjectInput.safeParse('toString');
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0].message).toContain('DIRITTO_TRIBUTARIO');
  });

  it('read inside a sentence', () => {
    expect(subjectWords('DIRITTO_CIVILE')).toBe('diritto civile');
    expect(subjectWords('ALTRO')).toBeUndefined();
  });
});
