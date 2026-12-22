import fs from 'node:fs';
import path from 'node:path';

/**
 * The calculators the desktop app ships (lexcraft-core's spec `2026-12-21-app-calculators-design.md` §4, §5):
 * mcp-legal-it beside this process's own folder, with the app's Python. The places are worked out from where this file
 * is, never from the environment: no variable of the AI application can name another program to run.
 */
export interface Definition {
  name: string;
  description: string;
  input: Record<string, unknown>;
  tables: string[];
}
export interface TableDates {
  updated: string | null;
  until: string | null;
  /** The source's usual delay, in days: past `until` by fewer is not stale (ISTAT publishes in arrears). */
  grace?: number;
}
export interface Bundle {
  python: string;
  main: string;
  definitions: ReadonlyMap<string, Definition>;
  tables: ReadonlyMap<string, TableDates>;
}

/**
 * Arguments the AI is not shown and may not give: a file's name of its own choosing would write over the one before (the
 * other three add a random part to theirs, and this one does when it is given none).
 */
const HIDDEN: Record<string, readonly string[]> = { genera_report_fornitori: ['nome_file'] };

function withoutHidden(name: string, input: Record<string, unknown>): Record<string, unknown> {
  const hidden = HIDDEN[name];
  if (!hidden) return input;
  return { ...input, properties: Object.fromEntries(Object.entries((input.properties ?? {}) as object).filter(([key]) => !hidden.includes(key))) };
}

/** `here`: this process's folder, `<resources>/mcp`. Null in a build without the calculators, or with unreadable ones. */
export function readBundle(here: string): Bundle | null {
  const resources = path.resolve(here, '..');
  const python = path.join(resources, process.platform === 'win32' ? 'python/python.exe' : 'python/bin/python3');
  const main = path.join(resources, 'legal-it/main.py');
  try {
    if (!fs.existsSync(python) || !fs.existsSync(main)) return null;
    const raw = JSON.parse(fs.readFileSync(path.join(resources, 'legal-it/catalog.json'), 'utf8')) as { tools: Definition[]; tables: Record<string, TableDates> };
    const definitions = new Map(raw.tools.map((tool) => {
      if (typeof tool.name !== 'string' || typeof tool.description !== 'string' || typeof tool.input !== 'object' || tool.input === null) throw new Error('not a definition');
      return [tool.name, { name: tool.name, description: tool.description, input: withoutHidden(tool.name, tool.input), tables: tool.tables ?? [] }] as const;
    }));
    return { python, main, definitions, tables: new Map(Object.entries(raw.tables)) };
  } catch {
    return null;
  }
}
