import { describe, expect, it } from 'vitest';
import { checkArguments, TOOLS } from '../src/local/tools';

/** What a tool of the local MCP sends to the app, for the defects an AI application met seeding Work (T161). */
const tool = (name: string) => {
  const found = TOOLS.find((t) => t.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
};
type Described = { description?: string; unwrap?: () => Described };
/** A field's description, through an optional wrapper. */
const describeOf = (name: string, field: string) => {
  const schema = tool(name).input[field] as Described;
  return String(schema.description ?? schema.unwrap?.().description);
};

describe('the local tools, as an AI application seeding Work uses them', () => {
  it('ties a plain task to its practice, named or through one of its proceedings', () => {
    const create = tool('work_crea_impegno');
    expect(create.to({ tipo: 'compito', titolo: 'Telefonare', pratica: 'P-001', data: '2027-02-01' })).toEqual({
      method: 'POST', path: '/impegni', body: { kind: 'task', title: 'Telefonare', practice: 'P-001', plannedDate: '2027-02-01' },
    });
    expect(create.to({ tipo: 'compito', titolo: 'Telefonare', procedimento: 'P-012-AB' })).toMatchObject({ body: { kind: 'task', practice: 'P-012' } });
    expect(create.to({ tipo: 'compito', titolo: 'Telefonare', pratica: 'P-012', procedimento: 'P-012-A' })).toMatchObject({ body: { practice: 'P-012' } });
    // A practice and a proceeding of another practice: refused before anything is sent.
    expect(checkArguments(create, { tipo: 'compito', titolo: 'x', pratica: 'P-002', procedimento: 'P-012-A' })).toBe('Il procedimento non è di questa pratica.');
    expect(checkArguments(create, { tipo: 'compito', titolo: 'x', pratica: 'P-001', procedimento: 'P-0012-A' })).not.toBeNull();
    expect(checkArguments(create, { tipo: 'compito', titolo: 'x', pratica: 'P-012', procedimento: 'P-012-A' })).toBeNull();
    expect((create.to({ tipo: 'compito', titolo: 'Telefonare' }) as { body: object }).body).not.toHaveProperty('practice');
    // An event impegno is as before: the proceeding, the practice, the event's fields.
    expect(create.to({ tipo: 'udienza', titolo: 'Prima udienza', procedimento: 'P-001-A', data: '2027-03-10' })).toMatchObject({
      body: { kind: 'hearing', proceeding: 'P-001-A', event: { date: '2027-03-10' } },
    });
  });

  it('takes the next hearing as its day alone, or whole', () => {
    const outcome = tool('work_esito_evento');
    expect(outcome.to({ evento: 'E-0001', esito: 'tenuta', versione: 2, dati: { outcome: 'Rinviata per la prova', nextHearing: '2027-01-20' } })).toEqual({
      method: 'POST', path: '/events/E-0001/held', body: { outcome: 'Rinviata per la prova', nextHearing: { date: '2027-01-20' }, version: 2 },
    });
    const whole = { date: '2027-01-20', time: '09:30' };
    expect(outcome.to({ evento: 'E-0001', esito: 'tenuta', versione: 2, dati: { nextHearing: whole } })).toMatchObject({ body: { nextHearing: whole } });
    expect(outcome.to({ evento: 'E-0001', esito: 'fatto', versione: 1, dati: { status: 'done', date: '2026-12-10' } })).toEqual({
      method: 'POST', path: '/events/E-0001/done', body: { status: 'done', date: '2026-12-10', version: 1 },
    });
  });

  it('says the values the app takes where the model would otherwise guess them', () => {
    expect(describeOf('work_aggiungi_parte', 'dati')).toMatch(/side .*ours.*theirs.*neutral/);
    expect(describeOf('work_aggiungi_parte', 'dati')).toMatch(/role: client, counterparty/);
    expect(describeOf('work_modifica_parte', 'dati')).toMatch(/ours/);
    expect(describeOf('work_crea_pratica', 'dati')).toMatch(/name: il nome della pratica/);
    expect(tool('work_crea_evento').description).toMatch(/work_esito_evento/);
    expect(describeOf('work_crea_evento', 'dati')).toMatch(/status solo to_do o draft/);
    expect(describeOf('work_crea_regola', 'dati')).toMatch(/holidayPolicy \(extend\|anticipate\)/);
    expect(describeOf('work_agenda', 'area')).toMatch(/judicial, out_of_court, enforcement, insolvency/);
  });

  it('refuses an agenda of a person or an area that names none, before anything is sent', () => {
    expect(checkArguments(tool('work_agenda'), { vista: 'persona' })).toMatch(/membro/);
    expect(checkArguments(tool('work_agenda'), { vista: 'area' })).toMatch(/judicial/);
    expect(checkArguments(tool('work_agenda'), { vista: 'area', area: 'judicial' })).toBeNull();
    expect(checkArguments(tool('work_agenda'), { vista: 'settimana' })).toBeNull();
  });
});

describe('the local instructions (T214)', () => {
  // «Studio e Learn stanno in LexCraft (web)» made an AI tell the lawyer that opening a decision needed the web and an
  // online sign-in: the app reads the sources itself.
  it('never send the lawyer to the web for norms and decisions', async () => {
    const { LOCAL_INSTRUCTIONS } = await import('../src/local/server');
    expect(LOCAL_INSTRUCTIONS).not.toMatch(/stanno in LexCraft \(web\)/);
    expect(LOCAL_INSTRUCTIONS).toMatch(/anche senza account online/);
  });
});
