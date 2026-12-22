/**
 * Which calculators fit a lawyer's words (G-872). Words only, on this computer: the page's title, line and group weigh
 * more than mcp-legal-it's long description. A word that many calculators share («calcolo», «data») counts for little.
 */
export interface Searchable {
  name: string;
  title: string;
  line: string;
  group: string;
  description: string;
}

const STOP = new Set(('a ad al alla alle ai agli allo anche c che chi ci come con cosa cui da dal dalla dalle dai dei del della delle dello di e ed fa fra gli ha hanno ho i il in io l la le lo ma mi nel nella nelle nei non o per piu qual quale quali quando quanta quante quanti quanto se si sono su sul sulla sulle tra un una uno '
  + 'art artt comma euro calcolo calcola calcolare calcolatore dopo entro prima deve devo essere stato stata anno anni mese mesi giorno giorni valore importo persona caso').split(' '));

/** What lawyers say for what the calculators are called. Each word adds the others' stems. */
const SYNONYMS: Record<string, string> = {
  ritardo: 'interessi mora', moroso: 'morosita sfratto', testamento: 'legittima ereditarie', eredita: 'legittima ereditarie', eredi: 'legittima ereditarie', morto: 'ereditarie', defunto: 'ereditarie',
  onorario: 'compenso parcella', onorari: 'compenso parcella', tariffa: 'compenso parcella', sindaco: 'organo controllo', revisore: 'organo controllo',
  incidente: 'biologico', sinistro: 'biologico', lesioni: 'biologico', frusta: 'biologico lievi', disoccupazione: 'naspi', disoccupato: 'naspi', licenziato: 'licenziamento',
  ingiunzione: 'ingiuntivo', ricorso: 'ingiuntivo impugnazioni', appellare: 'appello impugnazioni', impugnare: 'impugnazioni', patteggiare: 'patteggiamento', scarcerazione: 'fine pena',
  violazione: 'breach', furto: 'breach', hacker: 'breach', garante: 'breach notifica', multa: 'multe', affitto: 'locazione canone', inquilino: 'locazione conduttore', ravvedersi: 'ravvedimento', tasse: 'imposte', ruolo: 'unificato iscrizione', iscrivere: 'unificato iscrizione',
};

const plain = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** Italian endings cut off: «interessi», «interesse» → «interess». Numbers whole: «1284», «171». */
const stem = (word: string) => (/^\d+$/.test(word) ? word : word.length > 4 ? word.replace(/(?:[aeiou]|i[aeo])$/, '').slice(0, 9) : word);
const words = (text: string): string[] => (plain(text).match(/[a-z]+|\d+/g) ?? []).filter((word) => word.length > 1 && !STOP.has(word));

export function calculatorSearch<T extends Searchable>(all: readonly T[]): (query: string) => T[] {
  const entries = all.map((tool) => ({
    tool,
    head: new Set([...words(tool.title), ...words(tool.name.replaceAll('_', ' '))].map(stem)),
    line: new Set([...words(tool.line), ...words(tool.group)].map(stem)),
    body: new Set(words(tool.description).map(stem)),
  }));
  const holders = new Map<string, number>();
  for (const { head, line, body } of entries) for (const word of new Set([...head, ...line, ...body])) holders.set(word, (holders.get(word) ?? 0) + 1);
  const rarity = (word: string) => Math.log(1 + all.length / (holders.get(word) ?? all.length));

  return (query) => {
    const said = words(query);
    const asked = new Map<string, number>();
    for (const word of said) {
      for (const synonym of words(SYNONYMS[word] ?? '')) asked.set(stem(synonym), Math.max(asked.get(stem(synonym)) ?? 0, 0.7));
      asked.set(stem(word), 1);
    }
    const scored = entries.map(({ tool, head, line, body }) => {
      let score = 0;
      let named = false;
      for (const [word, weight] of asked) {
        const at = head.has(word) ? 3 : line.has(word) ? 2 : body.has(word) ? 0.6 : 0;
        if (at >= 2) named = true;
        score += at * weight * rarity(word);
      }
      return { tool, score, named };
    });
    // One found by its long description alone is a guess: not shown as a calculator that fits.
    const fit = scored.filter(({ named, score }) => named && score > 0).sort((a, b) => b.score - a.score);
    const best = fit[0]?.score ?? 0;
    return fit.filter(({ score }) => score >= best * 0.3).map(({ tool }) => tool);
  };
}
