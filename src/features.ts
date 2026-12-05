import type { McpConfig } from './config.js';

/** What `apps/server` has switched on, as its public `GET /features` says; asked once at each session's start. */
export interface Features {
  /** The glosses (D8): their switch and the web app's side the user validates them on, both. */
  glosses: boolean;
  /** Gymnasium's courses, «Percorsi» (A1; the switch `lingo_courses`, spec 2026-10-23 §10.10). */
  courses: boolean;
  /** A part of a split article as an entry of its own (G-387 (a); the switch `article_parts`). */
  articleParts: boolean;
  /** The exam traces and the correction package (the switch `lingo_traces`). */
  traces: boolean;
}

const OFF: Features = { glosses: false, courses: false, articleParts: false, traces: false };

/** What the API says is on, or undefined when it cannot say. */
async function askFeatures(config: McpConfig): Promise<Features | undefined> {
  try {
    const response = await fetch(`${config.apiBase}/features`, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { assistantGlosses?: unknown; assistantPassages?: unknown; lingoCourses?: unknown; articleParts?: unknown; lingoTraces?: unknown };
    return {
      glosses: body.assistantGlosses === true && body.assistantPassages === true,
      courses: body.lingoCourses === true,
      articleParts: body.articleParts === true,
      traces: body.lingoTraces === true,
    };
  } catch {
    return undefined;
  }
}

/** Everything off when the server cannot say: a tool is listed only on the server's word (fail closed). */
export async function readFeatures(config: McpConfig): Promise<Features> {
  return (await askFeatures(config)) ?? OFF;
}

/** How long an answer of the API is used without asking again. */
export const FEATURES_FRESH_MS = 60_000;
/** How long the last good answer stands in while the API cannot say; after that, everything is off. */
export const FEATURES_STALE_MS = 10 * 60_000;

/**
 * The features with a short memory. MCP 2026-07-28 has no session to ask once for: every request builds its own
 * server, and asking the API each time would double its calls. An answer is used for `freshMs`; while the API
 * cannot say, the last good answer stands in for `staleMs` (a blip of the API must not make tools vanish from a
 * list that clients keep for minutes), then everything is off, as before. Requests arriving together share one
 * question.
 */
export function createFeaturesReader(
  config: McpConfig,
  options: { freshMs?: number; staleMs?: number; now?: () => number; ask?: (config: McpConfig) => Promise<Features | undefined> } = {},
): () => Promise<Features> {
  const { freshMs = FEATURES_FRESH_MS, staleMs = FEATURES_STALE_MS, now = Date.now, ask = askFeatures } = options;
  let last: { features: Features; at: number } | undefined;
  let asking: Promise<Features> | undefined;
  return () => {
    if (last && now() - last.at < freshMs) return Promise.resolve(last.features);
    asking ??= ask(config)
      .then((answer) => {
        if (answer) {
          last = { features: answer, at: now() };
          return answer;
        }
        return last && now() - last.at < staleMs ? last.features : OFF;
      })
      .finally(() => {
        asking = undefined;
      });
    return asking;
  };
}
