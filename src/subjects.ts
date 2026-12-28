import { z } from 'zod';

/**
 * The subjects of Learn: a copy of the core's one table (`apps/server/src/lingo/subjects.ts`), checked against
 * `conventions/contract/pins.json` (`study_subjects`) by tests/subjects.test.ts.
 */
export const SUBJECT_LABELS: Record<string, string> = {
  DIRITTO_CIVILE: 'Diritto civile',
  DIRITTO_FAMIGLIA_SUCCESSIONI: 'Famiglia, minori e successioni',
  DIRITTO_COMMERCIALE: 'Diritto commerciale e societario',
  DIRITTO_CRISI_IMPRESA: 'Crisi d’impresa e insolvenza',
  DIRITTO_BANCARIO_FINANZIARIO: 'Diritto bancario, finanziario e assicurativo',
  DIRITTO_LAVORO: 'Lavoro e previdenza sociale',
  DIRITTO_AGRARIO: 'Diritto agrario e alimentare',
  DIRITTO_NAVIGAZIONE_TRASPORTI: 'Navigazione e trasporti',
  DIRITTO_SPORTIVO: 'Diritto sportivo',
  DIRITTO_AMMINISTRATIVO: 'Diritto amministrativo',
  DIRITTO_COSTITUZIONALE: 'Diritto costituzionale',
  DIRITTO_TRIBUTARIO: 'Diritto tributario',
  DIRITTO_AMBIENTE_URBANISTICA: 'Ambiente, urbanistica ed edilizia',
  DIRITTO_IMMIGRAZIONE: 'Immigrazione, asilo e cittadinanza',
  DIRITTO_SANITARIO: 'Diritto sanitario e biodiritto',
  DIRITTO_ECCLESIASTICO_CANONICO: 'Diritto ecclesiastico e canonico',
  DIRITTO_PENALE: 'Diritto penale',
  DIRITTO_PROCESSUALE_CIVILE: 'Diritto processuale civile',
  DIRITTO_PROCESSUALE_PENALE: 'Diritto processuale penale',
  ORDINAMENTO_DEONTOLOGIA_FORENSE: 'Ordinamento e deontologia forense',
  DIRITTO_UNIONE_EUROPEA: 'Diritto dell’Unione europea',
  DIRITTO_INTERNAZIONALE: 'Diritto internazionale pubblico',
  DIRITTO_INTERNAZIONALE_PRIVATO: 'Diritto internazionale privato',
  DIRITTO_COMPARATO: 'Diritto comparato',
  PROPRIETA_INTELLETTUALE: 'Proprietà intellettuale e industriale',
  DATI_PERSONALI_TECNOLOGIE: 'Protezione dei dati e diritto delle tecnologie',
  STORIA_DEL_DIRITTO: 'Diritto romano e storia del diritto',
  TEORIA_DEL_DIRITTO: 'Filosofia e teoria del diritto',
  ALTRA_MATERIA: 'Altra materia',
};

export const SUBJECT_IDS = Object.keys(SUBJECT_LABELS);

/** «diritto civile», inside a sentence; «materia non indicata» is the caller's own fallback. */
export function subjectWords(id: string): string | undefined {
  const label = SUBJECT_LABELS[id];
  return label && label[0].toLowerCase() + label.slice(1);
}

/**
 * A subject in a tool's input. A plain string in the definition, which every session pays for, with the list in
 * `lexcraft_schema_card`'s text; an unknown one is refused here, with the list.
 */
export const subjectInput = z
  .string()
  .refine((id) => Object.hasOwn(SUBJECT_LABELS, id), { message: `Materia sconosciuta. Le materie: ${SUBJECT_IDS.join(', ')}.` })
  .describe('Codice in lexcraft_schema_card, es. DIRITTO_CIVILE');
