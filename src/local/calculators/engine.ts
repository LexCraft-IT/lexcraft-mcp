import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

/**
 * mcp-legal-it as a child of this process, over stdio (lexcraft-core's spec `2026-12-21-app-calculators-design.md` §4):
 * started at the first calculation, stopped after five minutes without one, or with this process. It is given the names
 * it may serve (`LEGAL_TOOLS`), the folder for its files, and nothing of this process's environment: no proxy, no
 * token of the connection.
 */
export const IDLE_MS = 5 * 60 * 1000;
export const START_TIMEOUT_MS = 60_000;
export const CALL_TIMEOUT_MS = 60_000;
/** A line longer than this is no answer of a calculator's. */
const MAX_LINE = 8 * 1024 * 1024;
const PROTOCOL = '2025-06-18';

export interface EngineResult {
  isError: boolean;
  text: string;
  /** The tables this very calculation read (mcp-legal-it's ledger). */
  tables: string[];
  /** What mcp-legal-it says of them for this very question: a year the table covers is not stale the year after. */
  warnings?: Array<{ table: string; state: string }>;
  /** The grade the answer is worth, when less than the calculator's own: never what the caller said it accepts. */
  grade?: { effective: string } | null;
}
export interface Engine {
  run(name: string, args: Record<string, unknown>, allowed: readonly string[], folder: string | null): Promise<EngineResult>;
  close(): void;
}
/** The calculators could not be started, stopped midway or did not answer. */
export class EngineFailed extends Error {}

export interface EngineOptions {
  command: string;
  args: string[];
  idleMs?: number;
  startTimeoutMs?: number;
  callTimeoutMs?: number;
}

/** What the child is given: what a program needs to start, and mcp-legal-it's own settings. */
export function childEnvironment(allowed: readonly string[], folder: string | null, from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const home = folder ?? os.tmpdir();
  const env: Record<string, string> = { HOME: home, USERPROFILE: home, LEGAL_CACHE: 'off', LEGAL_TOOLS: allowed.join(',') };
  for (const name of ['SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'TZ']) if (from[name]) env[name] = from[name];
  // Its temporary files too: openpyxl writes each sheet to one, in clear, and a process killed midway leaves it. There it is
  // emptied with the rest.
  if (folder) Object.assign(env, { MCP_OUTPUT_DIR: folder, TEMP: folder, TMP: folder, TMPDIR: folder });
  return env;
}

interface Message {
  id?: unknown;
  result?: { content?: Array<{ type?: string; text?: string }>; isError?: boolean; _meta?: Record<string, unknown> };
  error?: { message?: unknown };
}

class Child {
  readonly ready: Promise<void>;
  gone = false;
  private readonly process: ChildProcessWithoutNullStreams;
  private readonly waiting = new Map<number, { resolve: (message: Message) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  private nextId = 0;
  private rest = '';

  constructor(options: EngineOptions, readonly allowed: ReadonlySet<string>, readonly folder: string | null, ended: (child: Child) => void) {
    this.process = spawn(options.command, options.args, {
      cwd: path.dirname(options.command),
      env: childEnvironment([...allowed], folder),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stopped = () => this.fail(new EngineFailed('stopped'));
    this.process.once('error', () => { stopped(); if (this.process.pid === undefined) ended(this); });
    this.process.once('exit', () => { stopped(); ended(this); });
    this.process.stdin.on('error', stopped);
    // Drained and not kept: it could quote an argument.
    this.process.stderr.resume();
    this.process.stdout.setEncoding('utf8');
    this.process.stdout.on('data', (chunk: string) => this.read(chunk));
    this.ready = this.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'lexcraft-app', version: '1' } }, options.startTimeoutMs ?? START_TIMEOUT_MS)
      .then((answer) => {
        if (!answer.result) throw new EngineFailed('not initialized');
        this.write({ jsonrpc: '2.0', method: 'notifications/initialized' });
      });
    this.ready.catch(() => this.stop());
  }

  private read(chunk: string): void {
    const lines = (this.rest + chunk).split('\n');
    this.rest = lines.pop() ?? '';
    if (this.rest.length > MAX_LINE) return this.stop();
    for (const line of lines) {
      let message: Message;
      try {
        message = JSON.parse(line) as Message;
      } catch {
        continue;
      }
      const entry = typeof message?.id === 'number' ? this.waiting.get(message.id) : undefined;
      if (!entry) continue;
      this.waiting.delete(message.id as number);
      clearTimeout(entry.timer);
      entry.resolve(message);
    }
  }

  private write(message: object): void {
    this.process.stdin.write(`${JSON.stringify(message)}\n`);
  }

  request(method: string, params: object, timeoutMs: number): Promise<Message> {
    if (this.gone) return Promise.reject(new EngineFailed('stopped'));
    const id = (this.nextId += 1);
    return new Promise((resolve, reject) => {
      // One that does not answer may be computing for ever: the process goes, the next calculation starts another.
      const timer = setTimeout(() => this.stop(), timeoutMs);
      this.waiting.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  private fail(error: EngineFailed): void {
    this.gone = true;
    for (const { reject, timer } of this.waiting.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.waiting.clear();
  }

  stop(): void {
    if (this.gone) return;
    this.fail(new EngineFailed('stopped'));
    // The end of its stdin is how it stops by itself; killed when it does not.
    this.process.stdin.end();
    const timer = setTimeout(() => this.process.kill('SIGKILL'), 2000);
    timer.unref();
    this.process.once('exit', () => clearTimeout(timer));
  }

  kill(): void {
    this.fail(new EngineFailed('stopped'));
    this.process.kill('SIGKILL');
  }
}

export function calculatorEngine(options: EngineOptions): Engine {
  let child: Child | null = null;
  /** Every process not yet gone, one replaced while it was still computing among them. */
  const alive = new Set<Child>();
  let closed = false;
  let busy = 0;
  let idle: NodeJS.Timeout | null = null;
  const rest = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => {
      child?.stop();
      child = null;
    }, options.idleMs ?? IDLE_MS);
    idle.unref();
  };
  return {
    async run(name, args, allowed, folder) {
      if (closed) throw new EngineFailed('closed');
      // Started again when the lawyer has turned on one the running process was not given, or the folder changed.
      if (!child || child.gone || !child.allowed.has(name) || child.folder !== folder) {
        const former = child;
        // Out of the set only once it has ended: one told to stop may still be computing.
        child = new Child(options, new Set(allowed), folder, (ended) => alive.delete(ended));
        alive.add(child);
        // Another calculation may still be running in it: it ends with its own time.
        if (former && !former.gone) setTimeout(() => former.stop(), busy > 0 ? (options.callTimeoutMs ?? CALL_TIMEOUT_MS) : 0).unref();
      }
      const mine = child;
      if (idle) clearTimeout(idle);
      busy += 1;
      try {
        await mine.ready;
        const answer = await mine.request('tools/call', { name, arguments: args }, options.callTimeoutMs ?? CALL_TIMEOUT_MS);
        if (!answer.result) return { isError: true, text: typeof answer.error?.message === 'string' ? answer.error.message : 'Il calcolatore non ha risposto.', tables: [] };
        const text = (answer.result.content ?? []).filter((block) => block.type === 'text').map((block) => block.text ?? '').join('\n');
        const opened = answer.result._meta?.['mcp-legal-it/opened_tables'];
        const warned = answer.result._meta?.['mcp-legal-it/data_warnings'];
        const warnings = (Array.isArray(warned) ? warned as Array<{ tabella?: unknown; stato?: unknown } | null> : [])
          .flatMap((entry) => (typeof entry?.tabella === 'string' && typeof entry.stato === 'string' ? [{ table: entry.tabella, state: entry.stato }] : []));
        const said = answer.result._meta?.['mcp-legal-it/precisione'] as { effettiva?: unknown } | undefined;
        const grade = typeof said?.effettiva === 'string' ? { effective: said.effettiva } : null;
        return { isError: answer.result.isError === true, text, warnings, grade, tables: Array.isArray(opened) ? opened.filter((table): table is string => typeof table === 'string') : [] };
      } finally {
        busy -= 1;
        if (busy === 0) rest();
      }
    },
    close() {
      if (idle) clearTimeout(idle);
      closed = true;
      for (const each of alive) each.kill();
      alive.clear();
      child = null;
    },
  };
}
