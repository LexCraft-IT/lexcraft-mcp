import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { buildLocalServer } from '../src/local/server.js';
import { AppClosed, type Core, type CoreCall } from '../src/local/core.js';
import { readBundle, type Bundle, type Definition } from '../src/local/calculators/bundle.js';
import { EngineFailed, calculatorEngine, childEnvironment, type Engine } from '../src/local/calculators/engine.js';
import { calculatorSearch } from '../src/local/calculators/search.js';
import { tooLarge } from '../src/local/calculators/limits.js';
import { CALCULATORS_PATH, gradeSentence, saidError, tableNotes } from '../src/local/calculators/tools.js';

/**
 * The lawyer's calculators behind three tools (G-872; lexcraft-core's spec `2026-12-21-app-calculators-design.md` §4):
 * what is refused before any process starts, what the answer says, and the process itself, played by a small script.
 */

const schema = (properties: Record<string, object>, required: string[]) => ({ type: 'object', properties, required });
const definition = (name: string, description: string, input: Record<string, unknown>, tables: string[] = []): [string, Definition] => [name, { name, description, input, tables }];
const bundle: Bundle = {
  python: 'python3',
  main: 'main.py',
  definitions: new Map([
    definition('interessi_legali', 'Interessi legali art. 1284 c.c.', schema({ capitale: { type: 'number' }, data_inizio: { type: 'string' } }, ['capitale', 'data_inizio']), ['tassi_legali']),
    definition('interessi_mora', 'Interessi di mora', schema({ capitale: { type: 'number' } }, ['capitale'])),
    definition('fine_pena', 'Data di fine pena', schema({ pena_totale_mesi: { type: 'number' }, accetta_precisione: { type: 'string' } }, ['pena_totale_mesi'])),
    definition('esporta_atto_docx', 'Esporta un atto in Word', schema({ testo: { type: 'string' } }, ['testo'])),
  ]),
  tables: new Map([['tassi_legali', { updated: '2026-12-22', until: '2027-12-31' }], ['tassi_mora', { updated: null, until: '2020-12-31' }]]),
};
const calculator = (name: string, title: string, line: string, group: string, more: object = {}) => ({ name, title, line, group, on: true, writes: false, superseded: false, ...more });
const TOOLS = [
  calculator('interessi_legali', 'Interessi legali', 'Fra due date', 'Interessi'),
  calculator('interessi_mora', 'Interessi di mora', 'Nelle transazioni commerciali', 'Interessi', { on: false }),
  calculator('fine_pena', 'Fine pena', 'La data', 'Penale'),
  calculator('esporta_atto_docx', 'Atto in Word', 'Un testo salvato', 'Modelli', { writes: true }),
  // What the bundled version has not: a tool of the network, were the app's answer edited.
  calculator('cite_law', 'Interessi', 'Interessi', 'Interessi'),
];

const clients: Client[] = [];
afterEach(async () => { for (const client of clients.splice(0)) await client.close(); });

async function connect({ access = 'full' as 'full' | 'read', answer = { status: 200, body: { tools: TOOLS, folder: '/x/calcolatori' } as unknown }, engine = {} as Partial<Engine>, closed = false } = {}) {
  const calls: Array<{ method: string; path: string; options?: CoreCall }> = [];
  const runs: Array<{ name: string; args: unknown; allowed: readonly string[]; folder: string | null }> = [];
  const core: Core = {
    async call(method, at, options) {
      if (closed) throw new AppClosed();
      calls.push({ method, path: at, options });
      return at === CALCULATORS_PATH && method === 'GET' ? answer : { status: 204, body: null };
    },
  };
  const server = buildLocalServer({
    core,
    access,
    asker: { canAsk: () => false, stale: () => null, confirm: async () => { throw new Error('not asked'); } } as never,
    calculators: {
      bundle,
      engine: {
        async run(name, args, allowed, folder) {
          runs.push({ name, args, allowed, folder });
          return { isError: false, text: '{"totale":1}', tables: ['tassi_legali'] };
        },
        close() {},
        ...engine,
      },
    },
  });
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  await server.connect(theirs);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(ours);
  clients.push(client);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return { error: result.isError === true, text: (result.content as Array<{ text: string }>).map((block) => block.text).join('\n') };
  };
  return { client, call, calls, runs };
}

describe('the three tools', () => {
  it('are listed after LexCraft\'s own, and the one that writes a file not to a «Solo leggere» connection', async () => {
    const names = (await (await connect()).client.listTools()).tools.map((tool) => tool.name);
    expect(names.slice(-3)).toEqual(['lexcraft_cerca_calcolatore', 'lexcraft_usa_calcolatore', 'lexcraft_crea_file_calcolatore']);
    const { client } = await connect({ access: 'read' });
    const reads = (await client.listTools()).tools;
    expect(reads.map((tool) => tool.name)).not.toContain('lexcraft_crea_file_calcolatore');
    expect(reads.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
    expect(client.getInstructions()).toMatch(/chiama SEMPRE prima lexcraft_cerca_calcolatore/);
  });

  it('finds the ones that fit with their arguments, and says one that fits is off and where to turn it on', async () => {
    const { call, runs } = await connect();
    const found = JSON.parse((await call('lexcraft_cerca_calcolatore', { cerca: 'interessi di mora' })).text);
    expect(found.spenti).toEqual([{ nome: 'interessi_mora', titolo: 'Interessi di mora', riga: 'Nelle transazioni commerciali' }]);
    expect(found.come_accenderli).toContain('Impostazioni → Calcolatori per la tua IA');
    expect(found.adatti).toEqual([expect.objectContaining({ nome: 'interessi_legali', usa_con: 'lexcraft_usa_calcolatore', argomenti: bundle.definitions.get('interessi_legali')!.input })]);
    expect(JSON.stringify(found)).not.toContain('cite_law');
    expect((await call('lexcraft_cerca_calcolatore', { cerca: 'oneri di urbanizzazione' })).text).toMatch(/Nessun calcolatore/);
    expect(runs).toEqual([]);
  });

  it('runs one that is on, says which, with what and until when its tables hold, and records its name alone', async () => {
    const { call, calls, runs } = await connect();
    const answer = await call('lexcraft_usa_calcolatore', { nome: 'interessi_legali', argomenti: { capitale: 1000, data_inizio: '2026-01-01' } });
    expect(answer.error).toBe(false);
    expect(answer.text).toContain('Fatto dal calcolatore «Interessi legali» di LexCraft');
    expect(answer.text).toContain('Dati usati: capitale = 1000; data_inizio = 2026-01-01.');
    expect(answer.text).toContain('tassi legali: valide fino al 31/12/2027');
    expect(answer.text).toContain('{"totale":1}');
    // Only the ones on are given to the process.
    expect(runs).toEqual([{ name: 'interessi_legali', args: { capitale: 1000, data_inizio: '2026-01-01' }, allowed: ['interessi_legali', 'fine_pena', 'esporta_atto_docx'], folder: '/x/calcolatori' }]);
    const recorded = calls.find((entry) => entry.method === 'POST');
    expect(recorded).toMatchObject({ path: CALCULATORS_PATH, options: { tool: 'lexcraft_usa_calcolatore', body: { calculator: 'interessi_legali', outcome: 'ok' } } });
    expect(JSON.stringify(recorded)).not.toContain('1000');
  });

  it('refuses, starting nothing, one that is off, unknown, of the network, or given what its schema does not take', async () => {
    const { call, runs, calls } = await connect();
    const use = (nome: string, argomenti: object = {}) => call('lexcraft_usa_calcolatore', { nome, argomenti });
    expect((await use('interessi_mora', { capitale: 1 })).text).toMatch(/è spento: l’utente lo accende in LexCraft, Impostazioni/);
    for (const name of ['cite_law', 'stato_server', 'interessi']) expect((await use(name)).text).toMatch(/non esiste/);
    expect((await use('interessi_legali', { capitale: 1 })).text).toMatch(/Argomenti non validi .*data_inizio/);
    expect((await use('interessi_legali', { capitale: 'mille', data_inizio: '2026-01-01' })).text).toMatch(/Argomenti non validi/);
    expect((await use('interessi_legali', { capitale: 1, data_inizio: '2026-01-01', tasso: 5 })).text).toMatch(/non ha: tasso\. Ammessi: capitale, data_inizio/);
    expect((await use('esporta_atto_docx', { testo: 'x' })).text).toMatch(/usa lexcraft_crea_file_calcolatore/);
    expect((await call('lexcraft_crea_file_calcolatore', { nome: 'fine_pena', argomenti: { pena_totale_mesi: 1 } })).text).toMatch(/usa lexcraft_usa_calcolatore/);
    expect((await use('../main')).error).toBe(true);
    expect(runs).toEqual([]);
    expect(calls.every((entry) => entry.method === 'GET')).toBe(true);
  });

  it('says a file is in clear and where it goes, without saying the act twice', async () => {
    const { call } = await connect();
    const answer = await call('lexcraft_crea_file_calcolatore', { nome: 'esporta_atto_docx', argomenti: { testo: '[PROVA] il testo di un atto' } });
    expect(answer.text).toMatch(/non è cifrato.*svuota dopo 7 giorni/);
    expect(answer.text).not.toContain('[PROVA]');
  });

  it('says a calculation was not done: its refusal, its silence, the app closed, an app without them', async () => {
    const refused = await connect({ engine: { run: async () => ({ isError: true, text: 'data non valida', tables: [] }) } });
    const args = { nome: 'fine_pena', argomenti: { pena_totale_mesi: 1 } };
    expect(await refused.call('lexcraft_usa_calcolatore', args)).toEqual({ error: true, text: '«Fine pena» non ha fatto il conto: data non valida. Non dare tu un importo o un termine al suo posto.' });
    expect(refused.calls.at(-1)?.options?.body).toMatchObject({ outcome: 'refused' });
    const silent = await connect({ engine: { run: async () => { throw new EngineFailed('stopped'); } } });
    expect((await silent.call('lexcraft_usa_calcolatore', args)).text).toMatch(/non è stato fatto nessun conto/);
    expect(silent.calls.at(-1)?.options?.body).toMatchObject({ outcome: 'failed' });
    expect((await (await connect({ closed: true })).call('lexcraft_usa_calcolatore', args)).text).toMatch(/LexCraft è chiusa/);
    expect((await (await connect({ answer: { status: 404, body: { detail: 'no' } } })).call('lexcraft_cerca_calcolatore', { cerca: 'interessi' })).text).toMatch(/non ci sono/);
  });

  it('says a refusal answered as a sum for what it is, and passes on the app\'s own words when it is asked too often', async () => {
    const args = { nome: 'fine_pena', argomenti: { pena_totale_mesi: 1 } };
    for (const [text, said] of [['{"errore":"data non valida"}', 'data non valida'], ['Errore di validazione: riga 1', 'Errore di validazione: riga 1']]) {
      const { call, calls } = await connect({ engine: { run: async () => ({ isError: false, text, tables: [] }) } });
      expect(await call('lexcraft_usa_calcolatore', args)).toEqual({ error: true, text: `«Fine pena» non ha fatto il conto: ${said}. Non dare tu un importo o un termine al suo posto.` });
      expect(calls.at(-1)?.options?.body).toMatchObject({ outcome: 'refused' });
    }
    const busy = await connect({ answer: { status: 429, body: { detail: 'Troppe richieste: riprova tra un minuto.' } } });
    expect((await busy.call('lexcraft_usa_calcolatore', args)).text).toBe('Troppe richieste: riprova tra un minuto. Non è stato fatto nessun conto.');
  });

  it('refuses, starting nothing, a size that would take the computer\'s memory, and no real case', async () => {
    const { call, runs } = await connect();
    expect((await call('lexcraft_usa_calcolatore', { nome: 'fine_pena', argomenti: { pena_totale_mesi: 2e9 } })).text).toMatch(/fra 0 e 2400/);
    expect(runs).toEqual([]);
    for (const args of [{ eredi: { coniuge: true, figli: 2e9 } }, { eredi: { fratelli: 2e9 } }, { durata_mesi: 2e9 }, { n_figli: 2e9 }, { n_figli_over21: 1e6 }, { anni_scadenza: 1e6 }, { frequenza_cedola: 1e9 },
      { anni_servizio: 1e8 }, { anno_fine: 1e9 }, { anno_inizio: -1e9 }, { rate: 1e9 }, { n_rate: 1e9 }, { giorni: 1e9 }, { capitale: 1e300 }, { voci: Array(3000).fill(1) }, { testo: 'x'.repeat(1_100_000) }]) {
      expect(tooLarge(args), JSON.stringify(args).slice(0, 60)).not.toBeNull();
    }
    expect(tooLarge({ capitale: 2_500_000_000, importi_rate: 9_500, imposta_anno_precedente: 40_000, durata_mesi: 480, eredi: { coniuge: true, figli: 7 }, anno_fine: 2026, eta_vittima: 99, giorni_ritardo: 3650, n_interessati: 5_000_000, eta_figli: [3, 9] })).toBeNull();
  });

  it('says of a table what mcp-legal-it says of it for the period asked, never by today\'s date alone', () => {
    // A sum on 2020 made years later: covered, no warning.
    expect(tableNotes(['tassi_mora', 'altra'], bundle.tables)).toEqual(['tassi mora: valide fino al 31/12/2020', 'altra: senza data']);
    const warned = (state: string) => tableNotes(['tassi_mora'], bundle.tables, [{ table: 'tassi_mora', state }])[0];
    expect(warned('scaduta')).toBe('tassi mora: valide fino al 31/12/2020 (ATTENZIONE, periodo finito, da verificare)');
    expect(warned('periodo_non_coperto')).toContain('ATTENZIONE, non arrivano al periodo chiesto');
    expect(warned('non_verificata')).toContain('provenienza non verificata');
    expect(warned('uno_stato_nuovo')).toContain('ATTENZIONE, da verificare');
  });

  it('gives the reason of a refusal for its data, not its code nor its keeper\'s instructions, and leaves a lower grade to the lawyer', async () => {
    const refusal = (more: string) => JSON.stringify({ errore: 'dati_non_affidabili', messaggio: 'Calcolo non eseguito: irpef_scaglioni risulta senza i dati del periodo richiesto.', come_sbloccare: `Dichiarare la tabella in mcp_legal_it/data/x.json.${more}` });
    const args = { nome: 'fine_pena', argomenti: { pena_totale_mesi: 1 } };
    const answer = async (text: string) => (await (await connect({ engine: { run: async () => ({ isError: false, text, tables: [] }) } })).call('lexcraft_usa_calcolatore', args));
    const plain = await answer(refusal(''));
    expect(plain).toEqual({ error: true, text: '«Fine pena» non ha fatto il conto: Calcolo non eseguito: irpef_scaglioni risulta senza i dati del periodo richiesto. Non dare tu un importo o un termine al suo posto.' });
    const negotiable = (await answer(refusal(' Oppure: accettare il grado INDICATIVO con `accetta_precisione: "INDICATIVO"`.'))).text;
    expect(negotiable).toContain('chiedi all’utente se gli basta e, solo se dice di sì, ripeti con accetta_precisione "INDICATIVO"');
    expect(negotiable).not.toContain('mcp_legal_it');
  });

  it('tells the values an argument may take, but never offers the AI a grade to choose', () => {
    expect(saidError('{"errore":"grado non valido: x","valori_ammessi":["primo","appello"]}')).toBe('grado non valido: x. Valori ammessi: primo, appello');
    expect(saidError('{"errore":"Tipo ignoto. Valori ammessi: a, b.","valori_ammessi":["a","b"]}')).toBe('Tipo ignoto. Valori ammessi: a, b.');
    const grade = saidError('{"errore":"accetta_precisione non valida: «BOH». Valori ammessi: ESATTO, INDICATIVO, STIMATO.","valori_ammessi":["ESATTO","INDICATIVO","STIMATO"]}');
    expect(grade).toMatch(/ripeti senza/);
    expect(grade).not.toMatch(/INDICATIVO|STIMATO|ESATTO/);
    expect(saidError('{"valori_ammessi":["a"],"totale":1}')).toBeNull();
  });

  it('always gives the sentence of a result worth less than exact, whatever the AI accepts or leaves out', async () => {
    const ask = async (grade: { effective: string } | null, more: object = {}) => {
      const { call } = await connect({ engine: { run: async () => ({ isError: false, text: '{}', tables: [], grade }) } });
      return (await call('lexcraft_usa_calcolatore', { nome: 'fine_pena', argomenti: { pena_totale_mesi: 1, ...more } })).text;
    };
    const told = /Riporta all’utente questa frase, così com’è: «Questo risultato è (indicativo|solo una stima)/;
    for (const more of [{}, { accetta_precisione: 'INDICATIVO' }, { accetta_precisione: 'ESATTO' }, { accetta_precisione: 'BOH' }]) {
      expect((await ask({ effective: 'INDICATIVO' }, more)).match(told)?.[1], JSON.stringify(more)).toBe('indicativo');
      expect((await ask({ effective: 'STIMATO' }, more)).match(told)?.[1], JSON.stringify(more)).toBe('solo una stima');
    }
    expect(await ask(null, { accetta_precisione: 'STIMATO' })).not.toMatch(told);
    // What the calculator declares of itself, and a word it does not know.
    expect(gradeSentence(null, 'Danno.\nPrecisione: STIMATO (ordine di grandezza)')).toMatch(/solo una stima/);
    expect(gradeSentence(null, 'Termini.\n  Precisione: ESATTO (termini di legge)')).toBeNull();
    expect(gradeSentence({ effective: 'BOH' }, 'Precisione: ESATTO')).toMatch(/solo una stima/);
  });

  it('finds the grade in the answer\'s own words and in a declaration exact for a part alone (mcp-legal-it 3.0.1\'s texts)', () => {
    const foi = 'Rivaluta un capitale.\nPrecisione: ESATTO (indici ISTAT ufficiali); INDICATIVO se la data richiesta è oltre l\'ultimo indice disponibile (usa\nl\'anno più prossimo).\n\nUsa questo quando: serve.';
    expect(gradeSentence(null, foi, '{"avvertenza":"ATTENZIONE — indice FOI 12/2026 non disponibile: usato 10/2026. Risultato INDICATIVO"}')).toMatch(/^Questo risultato è indicativo/);
    expect(gradeSentence(null, foi, '{"totale":1}')).toBe('Questo risultato può essere esatto solo in parte. Il calcolatore avverte: “INDICATIVO se la data richiesta è oltre l\'ultimo indice disponibile (usa l\'anno più prossimo)”.');
    expect(gradeSentence(null, 'IMU.\nPrecisione: ESATTO per moltiplicatori catastali; INDICATIVO per aliquota (varia per comune).', '{}')).toContain('“INDICATIVO per aliquota (varia per comune)”');
    expect(gradeSentence(null, 'Inail.\nPrecisione: INDICATIVO', 'Importo STIMATO con formula semplificata')).toMatch(/solo una stima/);
    expect(gradeSentence({ effective: 'INDICATIVO' }, foi, 'Importo STIMATO')).toMatch(/solo una stima/);
    // Ordinary words are no grade.
    expect(gradeSentence(null, 'Preventivo.\nPrecisione: ESATTO (tabelle)', 'SPESE VIVE STIMATE: 27; netto_stimato')).toBeNull();
    // The declaration ends with its paragraph.
    expect(gradeSentence(null, 'X.\nPrecisione: ESATTO\nChaining: → altro (INDICATIVO)', '{}')).toBeNull();
  });

  it('tells the failure of a check as its outcome, not as a sum not made', () => {
    expect(saidError('{"valido":false,"errore":"La partita IVA deve avere 11 cifre, trovate 10"}')).toBeNull();
    expect(saidError('{"valido":true,"errore":"x"}')).toBe('x');
  });
});

describe('the search', () => {
  it('reads lawyers\' words, whatever the accents and the endings, and shows no guess', () => {
    const find = calculatorSearch(TOOLS.map((tool) => ({ ...tool, description: 'Calcola con la data di pubblicazione' })));
    expect(find('un interesse moratorio: interessi, MORA')[0].name).toBe('interessi_mora');
    expect(find('ritardo nel pagamento')[0].name).toBe('interessi_mora');
    expect(find('pubblicazione')).toEqual([]);
    expect(find('di per con')).toEqual([]);
    expect(find('calcolo pene').map((tool) => tool.name)).toEqual(['fine_pena']);
  });
});

describe('the process', () => {
  let base: string;
  let log: string;
  let engine: Engine | null = null;
  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'lxe-'));
    log = path.join(base, 'log');
    fs.writeFileSync(log, '');
  });
  afterEach(() => {
    engine?.close();
    fs.rmSync(base, { recursive: true, force: true });
  });
  /** Answers as mcp-legal-it does; `lento` never does, `sordo` computes on and hears nothing, `cade` ends the process. */
  const start = (options: object = {}) => {
    const script = path.join(base, 'child.mjs');
    fs.writeFileSync(script, `import fs from 'node:fs'; import readline from 'node:readline';
const log = (line) => fs.appendFileSync(${JSON.stringify(log)}, line + '\\n');
log('start ' + process.env.LEGAL_TOOLS + ' ' + process.pid); fs.writeFileSync(${JSON.stringify(log)} + '.env', JSON.stringify(process.env));
const say = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => { const m = JSON.parse(line); if (m.id === undefined) return;
  if (m.method === 'initialize') return say({ jsonrpc: '2.0', id: m.id, result: {} });
  if (m.params.name === 'sordo') { for (const end = Date.now() + 5000; Date.now() < end;); } if (m.params.name === 'lento') return; if (m.params.name === 'cade') process.exit(1);
  say({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: m.params.name + JSON.stringify(m.params.arguments) }], isError: false, _meta: { 'mcp-legal-it/opened_tables': ['tegm'], 'mcp-legal-it/data_warnings': [{ tabella: 'tegm', stato: 'periodo_non_coperto' }, null], 'mcp-legal-it/precisione': { effettiva: 'INDICATIVO', accettata: 'INDICATIVO' } } } });
}).on('close', () => { log('end'); process.exit(0); });`);
    engine = calculatorEngine({ command: process.execPath, args: [script], ...options });
    return engine;
  };
  const lines = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  /** What started and ended, without the processes' numbers. */
  const steps = () => lines().map((line) => line.replace(/ \d+$/, ''));
  const until = async (test: () => boolean) => { for (let n = 0; n < 200 && !test(); n += 1) await new Promise((resolve) => setTimeout(resolve, 25)); expect(test()).toBe(true); };

  it('starts at the first calculation, is kept for the next, and stops when left idle', async () => {
    const running = start({ idleMs: 150 });
    expect(lines()).toEqual([]);
    expect(await running.run('a', { x: 1 }, ['a', 'b'], null)).toEqual({ isError: false, text: 'a{"x":1}', tables: ['tegm'], warnings: [{ table: 'tegm', state: 'periodo_non_coperto' }], grade: { effective: 'INDICATIVO' } });
    await running.run('b', {}, ['a', 'b'], null);
    expect(steps()).toEqual(['start a,b']);
    await until(() => lines().includes('end'));
    await running.run('a', {}, ['a'], null);
    expect(steps()).toEqual(['start a,b', 'end', 'start a']);
  });

  it('starts again for a calculator turned on since, never asking the old one for it', async () => {
    const running = start();
    await running.run('a', {}, ['a'], null);
    expect((await running.run('b', {}, ['a', 'b'], null)).text).toBe('b{}');
    expect(steps().filter((line) => line.startsWith('start'))).toEqual(['start a', 'start a,b']);
  });

  it('fails a calculation that does not answer or falls, and serves the next', async () => {
    const running = start({ callTimeoutMs: 200 });
    await expect(running.run('lento', {}, ['lento', 'cade', 'a'], null)).rejects.toBeInstanceOf(EngineFailed);
    await expect(running.run('cade', {}, ['lento', 'cade', 'a'], null)).rejects.toBeInstanceOf(EngineFailed);
    expect((await running.run('a', {}, ['lento', 'cade', 'a'], null)).text).toBe('a{}');
    const missing = calculatorEngine({ command: path.join(base, 'none'), args: [] });
    await expect(missing.run('a', {}, ['a'], null)).rejects.toBeInstanceOf(EngineFailed);
  });

  it('dies with the session: the one replaced while it was computing too, and none starts afterwards', async () => {
    const running = start();
    const slow = running.run('lento', {}, ['lento'], null).catch((error: unknown) => error);
    await until(() => lines().length === 1);
    await running.run('b', {}, ['lento', 'b'], null);
    const pids = lines().map((line) => Number(line.split(' ').at(-1)));
    expect(pids).toHaveLength(2);
    running.close();
    expect(await slow).toBeInstanceOf(EngineFailed);
    await until(() => pids.every((pid) => { try { process.kill(pid, 0); return false; } catch { return true; } }));
    await expect(running.run('b', {}, ['b'], null)).rejects.toBeInstanceOf(EngineFailed);
    expect(lines()).toHaveLength(2);
  });

  it('leaves none behind when one was told to stop and is still computing', async () => {
    const running = start({ callTimeoutMs: 200 });
    await expect(running.run('sordo', {}, ['sordo', 'a'], null)).rejects.toBeInstanceOf(EngineFailed);
    await running.run('a', {}, ['sordo', 'a'], null);
    const pids = lines().filter((line) => line.startsWith('start')).map((line) => Number(line.split(' ').at(-1)));
    expect(pids).toHaveLength(2);
    running.close();
    // Before the two seconds after which it would have been killed anyway.
    const closedAt = Date.now();
    await until(() => pids.every((pid) => { try { process.kill(pid, 0); return false; } catch { return true; } }));
    expect(Date.now() - closedAt).toBeLessThan(1000);
  });

  it('is given no token, no proxy and no word of this process\'s environment', async () => {
    const from = { LEXCRAFT_MCP_TOKEN: 'secret', LEXCRAFT_MCP_TOKEN_FILE: '/t', HTTPS_PROXY: 'http://p', PYTHONPATH: '/evil', LEGAL_BROCARDI: 'on', PATH: '/bin', TZ: 'Europe/Rome' };
    expect(childEnvironment(['a'], '/folder', from)).toEqual({ HOME: '/folder', USERPROFILE: '/folder', LEGAL_CACHE: 'off', LEGAL_TOOLS: 'a', TZ: 'Europe/Rome', MCP_OUTPUT_DIR: '/folder', TEMP: '/folder', TMP: '/folder', TMPDIR: '/folder' });
    await start().run('a', {}, ['a'], null);
    const given = Object.keys(JSON.parse(fs.readFileSync(`${log}.env`, 'utf8')));
    expect(given).not.toContain('PATH');
    expect(given).not.toContain('MCP_OUTPUT_DIR');
  });
});

describe('what the app ships', () => {
  it('is read beside this process\'s folder, and is absent when any of it is', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'lxb-'));
    const here = path.join(base, 'mcp');
    const write = (file: string, text = '') => { fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true }); fs.writeFileSync(path.join(base, file), text); };
    expect(readBundle(here)).toBeNull();
    write(process.platform === 'win32' ? 'python/python.exe' : 'python/bin/python3');
    write('legal-it/main.py');
    write('legal-it/catalog.json', '{"tools":[{"name":"a"}],"tables":{}}');
    expect(readBundle(here)).toBeNull();
    write('legal-it/catalog.json', JSON.stringify({ tools: [{ name: 'a', description: 'd', input: { type: 'object' }, tables: ['t'] }], tables: { t: { updated: null, until: null } } }));
    expect(readBundle(here)).toMatchObject({ main: path.join(base, 'legal-it/main.py') });
    expect(readBundle(here)!.definitions.get('a')).toEqual({ name: 'a', description: 'd', input: { type: 'object' }, tables: ['t'] });
    // A name of the AI's choosing for the workbook is not offered, nor then taken.
    write('legal-it/catalog.json', JSON.stringify({ tools: [{ name: 'genera_report_fornitori', description: 'd', input: { type: 'object', properties: { cliente: {}, nome_file: {} } } }], tables: {} }));
    expect(readBundle(here)!.definitions.get('genera_report_fornitori')!.input).toEqual({ type: 'object', properties: { cliente: {} } });
    fs.rmSync(base, { recursive: true, force: true });
  });
});
