import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** LC61 (D-157): what a user reads from the API's refusals says «LexCraft»; the code keeps «VisuaLex». */
describe('exchange.ts: the words a user reads', () => {
  it('no tool error names «VisuaLex»', () => {
    const source = readFileSync(new URL('../src/exchange.ts', import.meta.url), 'utf8');
    const said = [...source.matchAll(/new (?:ToolError|NoAnswer)\([^)]*?'([^']*)'/g), ...source.matchAll(/\?\? '([^']*)'/g)].map((m) => m[1]);
    expect(said.some((words) => words.includes('LexCraft'))).toBe(true);
    expect(said.filter((words) => words.includes('VisuaLex'))).toEqual([]);
  });
});

describe('the confirmations, the dossier tools and the instructions: the words a user or Claude reads (LC61)', () => {
  const code = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    .split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));

  // Every file whose words reach a client (T170): tool names, descriptions, errors, the server's identity.
  const FILES = ['build.ts', 'server.ts', 'confirm.ts', 'confirmation.ts', 'exchange.ts', 'errors.ts', 'local/server.ts', 'local/tools.ts',
    'local/main.ts', 'tools/dossier.ts', 'tools/cards.ts', 'tools/courses.ts', 'tools/glosses.ts', 'tools/rassegne.ts',
    'tools/traces.ts'];
  it.each(FILES)('%s names LexCraft, never VisuaLex, visualex or an old prefix', (file) => {
    expect(code(file).filter((line) => /VisuaLex|'visualex|omnilex_|lingolex_|lexcraft-work/.test(line))).toEqual([]);
  });

  it('the server instructions say LexCraft', async () => {
    const { SERVER_INSTRUCTIONS } = await import('../src/build.js');
    expect(SERVER_INSTRUCTIONS).toContain('LexCraft');
    expect(SERVER_INSTRUCTIONS).not.toContain('VisuaLex');
  });
});
