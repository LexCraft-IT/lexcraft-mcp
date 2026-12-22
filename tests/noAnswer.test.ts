import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { eraOptions, startStubs } from './stubs.js';

// A write that got no answer may have been done, and nothing makes a repeated one harmless (no idempotency key): every
// tool that writes says how to check first, and none of them "riprova tra poco".

let env: Awaited<ReturnType<typeof startStubs>>;
let client: Client;
beforeAll(async () => {
  env = await startStubs();
  env.stub.tokens = { full: { active: true, scope: 'dossier:read dossier:write dossier:text lingo:cards:read lingo:cards:write lingo:courses:read lingo:courses:write' } };
  env.stub.features = { assistantPassages: true, assistantGlosses: true, lingoCourses: true };
  client = new Client({ name: 'test-client', version: '1.0.0' }, eraOptions());
  await client.connect(new StreamableHTTPClientTransport(new URL(env.mcpUrl), { requestInit: { headers: { Authorization: 'Bearer full' } } }));
});
afterAll(async () => {
  await client.close();
  await env.close();
});
beforeEach(() => {
  env.stub.dossiers = [{ id: 'd1', name: 'Studio', items: [{ id: 'i1', item_type: 'norm', title: 'cc', citation: 'art. 2043 c.c.', content: {} }] }];
});

const text = (result: unknown) => (result as { content: { text: string }[] }).content[0].text;
const CARD = { materia: 'DIRITTO_CIVILE', istituto: 'x', tipoCard: 'DEFINIZIONE', domanda: 'Che cosa?', risposta: 'Questo.', ancore: [{ riferimento: 'art. 2043 c.c.' }] };

const WRITES: [tool: string, args: Record<string, unknown>, check: string][] = [
  ['lexcraft_crea_dossier', { nome: 'X' }, 'lexcraft_elenca_dossier'],
  ['lexcraft_aggiungi_norme_dossier', { dossier: 'd1', riferimenti: ['art. 2043 c.c.'] }, 'lexcraft_leggi_dossier'],
  ['lexcraft_aggiungi_sentenze_dossier', { dossier: 'd1', sentenze: ['Cass. SU 31310/2024'] }, 'lexcraft_leggi_dossier'],
  ['lexcraft_aggiungi_nota_dossier', { dossier: 'd1', note: [{ testo: 'a' }] }, 'lexcraft_leggi_dossier'],
  ['lexcraft_glossa_voce', { dossier: 'd1', voce: 'i1', glosse: [{ testo: 'cagiona ad altri un danno ingiusto', nota: 'Il danno.' }] }, 'lexcraft_leggi_testo_voce'],
  ['lexcraft_salva_card', { schede: [CARD] }, 'lexcraft_le_mie_card'],
];

describe('a write that got no answer', () => {
  for (const [how, answer] of [['the connection went', 'drop'], ['a gateway gave up', [504, {}]]] as const) {
    it.each(WRITES)(`%s says to check first when ${how}`, async (name, args, check) => {
      env.stub.apiOverride = (method) => (method === 'POST' ? (answer as 'drop' | [number, unknown]) : undefined);
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(/^LexCraft non ha risposto e non so se è stato scritto: controlla con .* prima di riprovare\.$/);
      expect(text(result)).toContain(check);
    });
  }

  it('a read that got no answer is still told to try again', async () => {
    env.stub.apiOverride = () => 'drop';
    expect(text(await client.callTool({ name: 'lexcraft_elenca_dossier', arguments: {} }))).toMatch(/riprova tra poco/);
  });
});
