import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ElicitRequestSchema, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { rpc, startStubs } from './stubs.js';
import { IMPEGNI_TOOL_SCOPES, MAX_LISTED } from '../src/tools/impegni.js';
import { impegnoDeletionMessage } from '../src/confirm.js';

// The impegni (tasks, hearings, terms, checks) over the core's /api/work/impegni, stubbed. A title may name a client:
// the title below is one, and it must never reach an error, the dialog or a log.

let env: Awaited<ReturnType<typeof startStubs>>;
beforeAll(async () => {
  env = await startStubs();
});
afterAll(async () => env.close());

const TITLE = 'Memoria Rossi contro Bianchi';
const ALL = 'work:read work:write';
const DELETER = `${ALL} content:delete`;

let asked: string[] = [];
let answer: (() => ElicitResult | Promise<ElicitResult>) | null;

const TASK = {
  id: 't1', title: TITLE, description: 'Da fare', priority: 2, labels: ['atti'], dossier_id: null,
  planned_date: '2027-03-01', planned_time: null, due_date: null, due_time: null,
  recurrence: null, recurrence_from: 'pianificata', completed_at: null, responsible: null,
};
const EVENT = {
  code: 'E-0007', proceeding: 'P-001-A', practice: 'P-001', type: 'hearing', title: TITLE, time: '09:30',
  origin: null, rule: null, effectiveDate: '2027-03-10', responsible: 'Avv. Verdi', status: 'to_do', open: true, version: 3,
  impegno: { id: 't2', priority: 1, labels: [], recurrence: null, recurrenceFrom: 'pianificata' },
};
const EVENT_TASK = { ...TASK, id: 't2', priority: 1, labels: [], planned_date: '2027-03-10', due_date: '2027-03-10' };
const PAIRS: Record<string, { task: unknown; event: unknown }> = {
  t1: { task: TASK, event: null },
  t2: { task: EVENT_TASK, event: EVENT },
  t3: { task: { ...TASK, id: 't3', recurrence: 'FREQ=WEEKLY', planned_date: '2027-03-01' }, event: null },
  t4: { task: { ...EVENT_TASK, id: 't4' }, event: { ...EVENT, code: 'E-0009', type: 'deadline', impegno: { ...EVENT.impegno, id: 't4' } } },
};

beforeEach(() => {
  asked = [];
  answer = () => ({ action: 'accept', content: { conferma: true } });
  env.stub.features = { work: true };
  env.stub.tokens = {
    full: { active: true, scope: DELETER },
    nodelete: { active: true, scope: ALL },
    readonly: { active: true, scope: 'work:read' },
    dossiers: { active: true, scope: 'dossier:read dossier:write' },
  };
  env.stub.apiCalls = [];
  env.stub.exchanges = [];
  env.stub.apiOverride = (method, path, body) => {
    if (method === 'POST' && path === '/work/impegni') {
      const input = body as { kind: string };
      return [201, input.kind === 'task' ? { task: TASK, event: null } : { task: EVENT_TASK, event: { ...EVENT, type: input.kind } }];
    }
    const one = path.match(/^\/work\/impegni\/([^/?]+)$/);
    if (method === 'GET' && one) return PAIRS[one[1]] ? [200, PAIRS[one[1]]] : [404, { detail: 'Compito non trovato.' }];
    if (method === 'PATCH' && one) return [200, PAIRS[one[1]]];
    if (method === 'DELETE' && one) return [200, { id: one[1], deletedAt: '2026-12-04T10:00:00.000Z', event: null }];
    return undefined;
  };
});

async function connect(token = 'full', elicitation = true) {
  const client = new Client({ name: 'test', version: '1' }, { capabilities: elicitation ? { elicitation: { form: {} } } : {} });
  if (elicitation) {
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      asked.push(request.params.message);
      if (!answer) return new Promise<ElicitResult>(() => undefined);
      return answer();
    });
  }
  await client.connect(new StreamableHTTPClientTransport(new URL(env.mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
}
const text = (result: Awaited<ReturnType<Client['callTool']>>) => (result.content as { text: string }[])[0].text;
const json = (result: Awaited<ReturnType<Client['callTool']>>) => JSON.parse(text(result));
const writes = () => env.stub.apiCalls.filter((c) => c.method !== 'GET');

describe('the list and the scope table', () => {
  it('lists the five tools in order only while the core says it has the impegni; only the deletion is destructive', async () => {
    const client = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names.slice(-5)).toEqual(['omnilex_crea_impegno', 'omnilex_modifica_impegno', 'omnilex_completa_impegno', 'omnilex_elimina_impegno', 'omnilex_elenca_impegni']);
    const { tools } = await client.listTools();
    const mine = tools.filter((t) => /impegn/.test(t.name));
    expect(mine.filter((t) => t.annotations?.destructiveHint !== false).map((t) => t.name)).toEqual(['omnilex_elimina_impegno']);
    expect(mine.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name)).toEqual(['omnilex_elenca_impegni']);
    await client.close();
    for (const features of [{ work: false }, {}, 'down' as const]) {
      env.stub.features = features;
      const other = await connect();
      expect((await other.listTools()).tools.filter((t) => /impegn/.test(t.name))).toEqual([]);
      await other.close();
    }
  });

  it('has a scope for every tool, and the HTTP layer refuses a token without it before the tool runs', async () => {
    expect(IMPEGNI_TOOL_SCOPES).toEqual({
      omnilex_crea_impegno: ['work:write'],
      omnilex_modifica_impegno: ['work:read', 'work:write'],
      omnilex_completa_impegno: ['work:read', 'work:write'],
      omnilex_elimina_impegno: ['work:read'],
      omnilex_elenca_impegni: ['work:read'],
    });
    const open = await connect('full');
    for (const [name, args] of [
      ['omnilex_crea_impegno', { tipo: 'compito', titolo: 'x' }],
      ['omnilex_modifica_impegno', { id: 't1', titolo: 'y' }],
      ['omnilex_elenca_impegni', { senza_data: true }],
    ] as const) {
      const lacking = name === 'omnilex_elenca_impegni' ? 'dossiers' : 'readonly';
      const response = await rpc(env.mcpUrl, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { authorization: `Bearer ${lacking}` });
      expect(response.status).toBe(403);
      expect(response.headers.get('www-authenticate')).toMatch(/insufficient_scope/);
      expect(response.headers.get('www-authenticate')).toMatch(/work:(read|write)/);
    }
    expect(env.stub.apiCalls).toEqual([]);
    await open.close();
  });
});

describe('omnilex_crea_impegno', () => {
  it('makes a task with the app’s words: data, ora, scadenza, priorita, etichette, ripetizione', async () => {
    const client = await connect();
    const result = await client.callTool({
      name: 'omnilex_crea_impegno',
      arguments: { tipo: 'compito', titolo: TITLE, data: '2027-03-01', ora: '10:00', scadenza: '2027-03-05', priorita: 2, etichette: ['atti'], responsabile: 'Avv. Verdi', ripetizione: 'settimanale', ripetizione_da: 'completamento', dossier: 'd1' },
    });
    expect(writes()).toEqual([
      {
        method: 'POST', path: '/work/impegni', bearer: 'api-token-for-work:write',
        body: { kind: 'task', title: TITLE, priority: 2, labels: ['atti'], responsible: 'Avv. Verdi', recurrence: 'FREQ=WEEKLY', recurrenceFrom: 'completamento', plannedDate: '2027-03-01', plannedTime: '10:00', dueDate: '2027-03-05', dossierId: 'd1' },
      },
    ]);
    expect(json(result).impegno).toMatchObject({ id: 't1', tipo: 'compito', priorita: 2, data: '2027-03-01' });
    expect(env.stub.exchanges.map((e) => e.scope)).toEqual(['work:write']);
    await client.close();
  });

  it('makes a hearing with a written date, a term computed by a rule, and a repeating check', async () => {
    const client = await connect();
    await client.callTool({ name: 'omnilex_crea_impegno', arguments: { tipo: 'udienza', titolo: TITLE, procedimento: 'P-001-A', data: '2027-03-10', ora: '09:30' } });
    await client.callTool({ name: 'omnilex_crea_impegno', arguments: { tipo: 'termine', titolo: TITLE, pratica: 'P-001', origine: 'E-0007', regola: 'MEMORIA-183', priorita: 1 } });
    const check = await client.callTool({ name: 'omnilex_crea_impegno', arguments: { tipo: 'verifica', titolo: TITLE, procedimento: 'P-001-A', data: '2027-04-01', ripetizione: 'mensile' } });
    expect(writes().map((c) => c.body)).toEqual([
      { kind: 'hearing', title: TITLE, proceeding: 'P-001-A', event: { date: '2027-03-10', time: '09:30' } },
      { kind: 'deadline', title: TITLE, priority: 1, practice: 'P-001', event: { origin: 'E-0007', rule: 'MEMORIA-183' } },
      { kind: 'check', title: TITLE, recurrence: 'FREQ=MONTHLY', proceeding: 'P-001-A', event: { date: '2027-04-01' } },
    ]);
    expect(json(check).impegno).toMatchObject({ id: 't2', codice: 'E-0007', versione: 3, procedimento: 'P-001-A' });
    await client.close();
  });

  it('refuses what cannot work before asking the core, in Italian, never repeating the title', async () => {
    const client = await connect();
    const bad = [
      { tipo: 'udienza', titolo: TITLE, data: '2027-03-10' },
      { tipo: 'udienza', titolo: TITLE, procedimento: 'P-001-A' },
      { tipo: 'udienza', titolo: TITLE, procedimento: 'P-001-A', data: '2027-03-10', origine: 'E-0001', regola: 'X-1' },
      { tipo: 'termine', titolo: TITLE, procedimento: 'P-001-A', origine: 'E-0001' },
      { tipo: 'termine', titolo: TITLE, procedimento: 'P-001-A', data: '2027-03-10', scadenza: '2027-03-12' },
      { tipo: 'compito', titolo: TITLE, procedimento: 'P-001-A' },
    ];
    for (const arguments_ of bad) {
      const result = await client.callTool({ name: 'omnilex_crea_impegno', arguments: arguments_ });
      expect(result.isError).toBe(true);
      expect(text(result)).not.toContain(TITLE);
    }
    expect(env.stub.apiCalls).toEqual([]);
    await client.close();
  });

  it('passes on the core’s own reason for a repeating hearing, and says where a missing proceeding is', async () => {
    env.stub.apiOverride = (method, path) => {
      if (method === 'POST' && path === '/work/impegni') return [400, { detail: 'Un’udienza non si ripete: la fissa il giudice. Per un controllo periodico usare una verifica.' }];
      return undefined;
    };
    const client = await connect();
    const refused = await client.callTool({ name: 'omnilex_crea_impegno', arguments: { tipo: 'udienza', titolo: TITLE, procedimento: 'P-001-A', data: '2027-03-10', ripetizione: 'annuale' } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatch(/^Richiesta non valida: Un’udienza non si ripete/);
    env.stub.apiOverride = () => [404, { detail: 'Procedimento non trovato.' }];
    const missing = await client.callTool({ name: 'omnilex_crea_impegno', arguments: { tipo: 'udienza', titolo: TITLE, procedimento: 'P-099-A', data: '2027-03-10' } });
    expect(text(missing)).toMatch(/la pratica, il procedimento o il dossier indicati non esistono/);
    expect(text(missing)).not.toMatch(/la pratica non esiste/);
    await client.close();
  });

  it('says to check before retrying when the core gave no answer', async () => {
    env.stub.apiOverride = () => 'drop';
    const client = await connect();
    const result = await client.callTool({ name: 'omnilex_crea_impegno', arguments: { tipo: 'compito', titolo: TITLE } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/controlla con omnilex_elenca_impegni prima di riprovare/);
    await client.close();
  });
});

describe('omnilex_elenca_impegni', () => {
  it('lists an interval in date order, events and tasks together, with the id to act on and the event’s version', async () => {
    env.stub.apiOverride = (method, path, _body, query) => {
      if (method === 'GET' && path === '/work/impegni' && query?.from) {
        return [200, { from: '2027-03-01', to: '2027-03-31', tasks: [TASK], events: [EVENT, { ...EVENT, code: 'E-0008', effectiveDate: '2027-03-02', impegno: null }] }];
      }
      return undefined;
    };
    const client = await connect('nodelete');
    const result = await client.callTool({ name: 'omnilex_elenca_impegni', arguments: { da: '2027-03-01', a: '2027-03-31' } });
    expect(env.stub.apiCalls.map((c) => [c.path, c.query])).toEqual([['/work/impegni', { from: '2027-03-01', to: '2027-03-31' }]]);
    const rows = json(result).impegni;
    expect(rows.map((r: { data: string }) => r.data)).toEqual(['2027-03-01', '2027-03-02', '2027-03-10']);
    expect(rows[0]).toMatchObject({ id: 't1', tipo: 'compito' });
    expect(rows[0].descrizione).toBeUndefined();
    // An event born in the register has no task to edit by: flagged, with no id.
    expect(rows[1]).toMatchObject({ codice: 'E-0008', gestibile: false });
    expect(rows[1].id).toBeUndefined();
    expect(rows[2]).toMatchObject({ id: 't2', tipo: 'udienza', codice: 'E-0007', versione: 3, responsabile: 'Avv. Verdi', priorita: 1 });
    await client.close();
  });

  it('lists the undated tasks, one impegno whole by id, and holds a long list to a ceiling', async () => {
    const many = Array.from({ length: MAX_LISTED + 5 }, (_, i) => ({ ...TASK, id: `u${i}`, planned_date: null }));
    env.stub.apiOverride = (method, path, _body, query) => {
      if (method === 'GET' && path === '/work/impegni' && query?.undated === 'true') return [200, { tasks: many }];
      if (method === 'GET' && path === '/work/impegni/t1') return [200, PAIRS.t1];
      return undefined;
    };
    const client = await connect('nodelete');
    const undated = json(await client.callTool({ name: 'omnilex_elenca_impegni', arguments: { senza_data: true } }));
    expect(undated.senza_data).toHaveLength(MAX_LISTED);
    expect(undated.altri).toBe(5);
    const whole = json(await client.callTool({ name: 'omnilex_elenca_impegni', arguments: { id: 't1' } }));
    expect(whole.impegno).toMatchObject({ id: 't1', descrizione: 'Da fare' });
    const none = await client.callTool({ name: 'omnilex_elenca_impegni', arguments: { id: 'zz' } });
    expect(text(none)).toMatch(/nessun impegno con questo id/);
    // Exactly one way of asking.
    for (const arguments_ of [{}, { da: '2027-03-01' }, { senza_data: true, id: 't1' }]) {
      expect((await client.callTool({ name: 'omnilex_elenca_impegni', arguments: arguments_ })).isError).toBe(true);
    }
    await client.close();
  });
});

describe('omnilex_modifica_impegno', () => {
  it('edits a plain task in one request, its dates its own', async () => {
    const client = await connect('nodelete');
    const result = await client.callTool({ name: 'omnilex_modifica_impegno', arguments: { id: 't1', titolo: 'Nuovo', priorita: 3, data: null, scadenza: '2027-03-09', descrizione: null } });
    expect(result.isError).toBeFalsy();
    expect(env.stub.apiCalls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /work/impegni/t1', 'PATCH /work/impegni/t1']);
    expect(writes()[0].body).toEqual({ title: 'Nuovo', priority: 3, description: null, plannedDate: null, dueDate: '2027-03-09' });
    expect(env.stub.exchanges.map((e) => e.scope)).toEqual(['work:read', 'work:write']);
    await client.close();
  });

  it('edits an event only with the version it read: the date, the title and the responsible go in the event, the priority in the task', async () => {
    const client = await connect('nodelete');
    const without = await client.callTool({ name: 'omnilex_modifica_impegno', arguments: { id: 't2', data: '2027-03-11' } });
    expect(without.isError).toBe(true);
    expect(text(without)).toMatch(/versionato: indica `versione`/);
    const stale = await client.callTool({ name: 'omnilex_modifica_impegno', arguments: { id: 't2', versione: 2, data: '2027-03-11' } });
    expect(text(stale)).toMatch(/cambiato dopo la tua lettura/);
    expect(writes()).toEqual([]);
    const ok = await client.callTool({ name: 'omnilex_modifica_impegno', arguments: { id: 't2', versione: 3, data: '2027-03-11', ora: '11:00', titolo: 'Spostata', responsabile: 'Avv. Neri', priorita: 2 } });
    expect(ok.isError).toBeFalsy();
    expect(writes()[0].body).toEqual({ title: 'Spostata', responsible: 'Avv. Neri', priority: 2, event: { version: 3, date: '2027-03-11', time: '11:00' } });
    // Only the task's own fields: no event write, no version needed.
    env.stub.apiCalls = [];
    await client.callTool({ name: 'omnilex_modifica_impegno', arguments: { id: 't2', priorita: 4, etichette: ['urgente'] } });
    expect(writes()[0].body).toEqual({ priority: 4, labels: ['urgente'] });
    await client.close();
  });

  it('moves a term to a computed date, and refuses what the kind does not have', async () => {
    const client = await connect('nodelete');
    await client.callTool({ name: 'omnilex_modifica_impegno', arguments: { id: 't4', versione: 3, data: null, origine: 'E-0007', regola: 'MEMORIA-183' } });
    expect(writes()[0].body).toEqual({ event: { version: 3, date: null, origin: 'E-0007', rule: 'MEMORIA-183' } });
    env.stub.apiCalls = [];
    const refusals = [
      { id: 't2', versione: 3, scadenza: '2027-03-12' },
      { id: 't1', origine: 'E-0007', regola: 'MEMORIA-183' },
      { id: 't1' },
    ];
    for (const arguments_ of refusals) expect((await client.callTool({ name: 'omnilex_modifica_impegno', arguments: arguments_ })).isError).toBe(true);
    expect(writes()).toEqual([]);
    await client.close();
  });

  it('passes a conflict on as the state it is, without a retry, and never repeats the title', async () => {
    env.stub.apiOverride = (method, path) => {
      if (method === 'GET') return [200, PAIRS.t2];
      if (method === 'PATCH') return [409, { detail: 'L’evento è cambiato nel frattempo: ricaricalo.' }];
      return undefined;
    };
    const client = await connect('nodelete');
    const result = await client.callTool({ name: 'omnilex_modifica_impegno', arguments: { id: 't2', versione: 3, data: '2027-03-11' } });
    expect(result.isError).toBe(true);
    expect(text(result)).toBe('L’evento è cambiato nel frattempo: ricaricalo.');
    await client.close();
  });
});

describe('omnilex_completa_impegno', () => {
  it('closes a plain task, and a repeating one only with the occurrence ticked', async () => {
    env.stub.apiOverride = (method, path) => {
      if (method === 'GET') return PAIRS[path.split('/').pop() as string] ? [200, PAIRS[path.split('/').pop() as string]] : [404, {}];
      if (method === 'POST' && path.endsWith('/complete')) return [200, { task: TASK, recurred: path.includes('t3') ? { previousPlannedDate: '2027-03-01', plannedDate: '2027-03-08' } : null }];
      return undefined;
    };
    const client = await connect('nodelete');
    expect(json(await client.callTool({ name: 'omnilex_completa_impegno', arguments: { id: 't1' } }))).toEqual({ completato: 't1', tipo: 'compito' });
    const missing = await client.callTool({ name: 'omnilex_completa_impegno', arguments: { id: 't3' } });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toMatch(/indica `data`.*2027-03-01/);
    const next = json(await client.callTool({ name: 'omnilex_completa_impegno', arguments: { id: 't3', data: '2027-03-01' } }));
    expect(next).toEqual({ completato: 't3', tipo: 'compito', prossima_data: '2027-03-08' });
    await client.callTool({ name: 'omnilex_completa_impegno', arguments: { id: 't3', data: '2027-03-01', sempre: true } });
    expect(writes().map((c) => c.body)).toEqual([{}, { plannedDate: '2027-03-01' }, { plannedDate: '2027-03-01', forever: true }]);
    await client.close();
  });

  it('marks a hearing held: the core refuses it without an outcome, and the reason reaches the model; with one it goes, and the next hearing is named', async () => {
    env.stub.apiOverride = (method, path, body) => {
      if (method === 'GET') return [200, PAIRS.t2];
      if (method === 'POST' && path === '/work/impegni/t2/complete') {
        const event = (body as { event?: { outcome?: string; nextHearing?: unknown } }).event;
        if (!event?.outcome) return [400, { detail: "Per un'udienza giudiziale serve l'esito." }];
        return [200, { task: EVENT_TASK, event: { event: EVENT, nextHearing: event.nextHearing ? { code: 'E-0010', effectiveDate: '2027-05-05' } : null } }];
      }
      return undefined;
    };
    const client = await connect('nodelete');
    const refused = await client.callTool({ name: 'omnilex_completa_impegno', arguments: { id: 't2' } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toBe("Richiesta non valida: Per un'udienza giudiziale serve l'esito.");
    const held = await client.callTool({ name: 'omnilex_completa_impegno', arguments: { id: 't2', esito: 'Rinvio per precisazione', prossima_udienza: { data: '2027-05-05', ora: '10:00' } } });
    expect(json(held)).toEqual({ completato: 't2', tipo: 'udienza', prossima_udienza: { codice: 'E-0010', data: '2027-05-05' } });
    expect(writes()[1].body).toEqual({ event: { outcome: 'Rinvio per precisazione', nextHearing: { date: '2027-05-05', time: '10:00' } } });
    await client.close();
  });

  it('marks a term done on a day, names the next check, refuses what the kind has not, and says «già chiuso» as a state', async () => {
    env.stub.apiOverride = (method, path) => {
      if (method === 'GET') return [200, PAIRS.t4];
      if (method === 'POST') return [409, { detail: 'L’evento è già chiuso: riaprirlo prima.' }];
      return undefined;
    };
    const client = await connect('nodelete');
    const closed = await client.callTool({ name: 'omnilex_completa_impegno', arguments: { id: 't4', data: '2027-03-09' } });
    expect(text(closed)).toBe('L’evento è già chiuso: riaprirlo prima.');
    expect(writes()[0].body).toEqual({ event: { date: '2027-03-09' } });
    for (const arguments_ of [{ id: 't4', esito: 'x' }, { id: 't4', sempre: true }]) {
      expect((await client.callTool({ name: 'omnilex_completa_impegno', arguments: arguments_ })).isError).toBe(true);
    }
    expect(writes()).toHaveLength(1);
    await client.close();
  });
});

describe('omnilex_elimina_impegno', () => {
  const deletes = () => env.stub.apiCalls.filter((c) => c.method === 'DELETE');

  it('without the permission it says how to turn it on, asks nothing and calls nothing', async () => {
    const client = await connect('nodelete');
    const result = await client.callTool({ name: 'omnilex_elimina_impegno', arguments: { id: 't2' } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/Impostazioni → Applicazioni collegate/);
    expect(asked).toEqual([]);
    expect(env.stub.exchanges).toEqual([]);
    await client.close();
  });

  it('a client that cannot ask the user is refused before anything is read', async () => {
    const client = await connect('full', false);
    const result = await client.callTool({ name: 'omnilex_elimina_impegno', arguments: { id: 't2' } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/non può chiederti conferma/);
    expect(env.stub.apiCalls).toEqual([]);
    expect(env.stub.exchanges).toEqual([]);
    await client.close();
  });

  it('asks first, from stored data only (kind, date, code, what goes with it), and trashes after Accept with the delete token', async () => {
    const client = await connect();
    const result = await client.callTool({ name: 'omnilex_elimina_impegno', arguments: { id: 't2' } });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toBe(
      [
        'ELIMINAZIONE — Spostare nel cestino 1 impegno: un’udienza del 10 marzo 2027 (E-0007)?',
        'Insieme vanno il suo compito e il suo evento in calendario.',
        'Resteranno ripristinabili per 30 giorni dal cestino di LexCraft.',
      ].join('\n'),
    );
    expect(asked[0]).not.toContain(TITLE);
    expect(asked[0]).not.toContain('Verdi');
    expect(deletes().map((c) => [c.path, c.bearer])).toEqual([['/work/impegni/t2', 'api-token-for-content:delete']]);
    expect(env.stub.exchanges.map((e) => e.scope)).toEqual(['work:read', 'content:delete']);
    expect(json(result)).toMatchObject({ impegno_nel_cestino: 't2', tipo: 'udienza' });
    expect(text(result)).not.toContain(TITLE);
    await client.close();
  });

  it('a plain task names its date and its subtasks; Decline, Cancel, an unticked box and silence delete nothing', async () => {
    const client = await connect();
    await client.callTool({ name: 'omnilex_elimina_impegno', arguments: { id: 't1' } });
    expect(asked[0]).toMatch(/^ELIMINAZIONE — Spostare nel cestino 1 impegno: un compito del 1 marzo 2027\?\nCon il compito vanno i suoi eventuali sotto-compiti\./);
    expect(deletes()).toHaveLength(1);
    const cases: [(() => ElicitResult) | null, RegExp][] = [
      [() => ({ action: 'decline' }), /Nulla è stato eliminato: l’eliminazione non è stata confermata/],
      [() => ({ action: 'cancel' }), /Nulla è stato eliminato/],
      [() => ({ action: 'accept', content: { conferma: false } }), /senza spuntare la casella «Confermo»/],
      [null, /Nessuna risposta alla richiesta di conferma in tempo/],
    ];
    for (const [reply, words] of cases) {
      env.stub.apiCalls = [];
      env.stub.exchanges = [];
      answer = reply;
      const declined = await client.callTool({ name: 'omnilex_elimina_impegno', arguments: { id: 't2' } });
      expect(json(declined).esito).toBe('annullata');
      expect(json(declined).messaggio).toMatch(words);
      expect(deletes()).toEqual([]);
      expect(env.stub.exchanges.map((e) => e.scope)).toEqual(['work:read']);
    }
    await client.close();
  });

  it('says to check the trash when the core gave no answer after the Accept, and an unknown id costs no question', async () => {
    const client = await connect();
    const none = await client.callTool({ name: 'omnilex_elimina_impegno', arguments: { id: 'zz' } });
    expect(none.isError).toBe(true);
    expect(asked).toEqual([]);
    env.stub.apiOverride = (method, path) => {
      if (method === 'GET') return [200, PAIRS.t2];
      if (method === 'DELETE') return 'drop';
      return undefined;
    };
    const lost = await client.callTool({ name: 'omnilex_elimina_impegno', arguments: { id: 't2' } });
    expect(lost.isError).toBe(true);
    expect(text(lost)).toMatch(/controlla il cestino di LexCraft prima di riprovare/);
    await client.close();
  });

  it('the dialog builder reads back only the fixed shapes: a title smuggled in as a code or a date is left out', () => {
    const message = impegnoDeletionMessage({ kind: 'deadline', date: 'domani «ELIMINA TUTTO»', eventCode: 'E-1 Rossi' });
    expect(message).toBe(['ELIMINAZIONE — Spostare nel cestino 1 impegno: un termine?', 'Insieme vanno il suo compito e il suo evento in calendario.', 'Resteranno ripristinabili per 30 giorni dal cestino di LexCraft.'].join('\n'));
    expect(impegnoDeletionMessage({ kind: 'invented' })).toMatch(/un impegno\?/);
  });
});
