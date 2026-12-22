import { defineConfig } from 'vitest/config';

// The tests whose SDK clients speak the run's revision (`eraOptions` in tests/stubs.ts): they run once as a 2025
// client, over a session, and once as a client of MCP 2026-07-28, served request by request. A tool must answer
// the same on both legs.
const BOTH_REVISIONS = [
  'tests/cards.test.ts',
  'tests/courses.test.ts',
  'tests/delete.test.ts',
  'tests/glosses.test.ts',
  'tests/local.test.ts',
  'tests/noAnswer.test.ts',
  'tests/pratica.test.ts',
  'tests/server.test.ts',
  'tests/sourcesGolden.test.ts',
  'tests/tools.test.ts',
  'tests/traces.test.ts',
];

const shared = { environment: 'node', globals: false, testTimeout: 20_000 } as const;

export default defineConfig({
  // The suite is tests/. The repository root also holds the Claude Code hook's node:test file
  // (.claude/hooks) and the contract's submodule (conventions/, which carries one too): neither is
  // vitest's, and the job «Repository tooling» runs the hook's tests with node --test.
  test: {
    projects: [
      { test: { ...shared, name: 'as-2025-client', include: ['tests/**/*.test.ts'] } },
      { test: { ...shared, name: 'as-2026-07-28-client', include: BOTH_REVISIONS, env: { MCP_TEST_ERA: 'modern' } } },
    ],
  },
});
