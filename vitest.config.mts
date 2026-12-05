import { defineConfig } from 'vitest/config';

// The tests whose SDK clients speak the run's revision (`eraOptions` in tests/stubs.ts): they run once as a 2025
// client, over a session, and once as a client of MCP 2026-07-28, served request by request. A tool must answer
// the same on both legs.
// TODO(next commit): tests/delete.test.ts and tests/cards.test.ts join when the deletions confirm through
// input_required; until then they would ask a 2026-07-28 client with a request that revision does not have.
const BOTH_REVISIONS = [
  'tests/courses.test.ts',
  'tests/glosses.test.ts',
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
      { test: { ...shared, name: '2025', include: ['tests/**/*.test.ts'] } },
      { test: { ...shared, name: '2026-07-28', include: BOTH_REVISIONS, env: { MCP_TEST_ERA: 'modern' } } },
    ],
  },
});
