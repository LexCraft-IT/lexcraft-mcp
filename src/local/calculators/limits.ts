/**
 * How large an argument may be, before a calculation is started (the security review of 22 December 2026): mcp-legal-it
 * builds a row for each child, month or year it is told, and two thousand million children took the computer's memory in
 * seconds. Far past any real case, by the argument's name, at any depth;
 * a sum of money whose name holds one of these words («importi_rate») is no count.
 */
const BOUNDS: ReadonlyArray<{ name: RegExp; min: number; max: number }> = [
  { name: /^(?:n_)?(?:figli|fratelli|familiari|genitori|nipoti)/, min: 0, max: 100 },
  { name: /^frequenza_/, min: 0, max: 12 },
  { name: /^anno(?:_|$)/, min: 0, max: 2200 },
  { name: /^(?:anni|eta)(?:_|$)|_anni$/, min: 0, max: 200 },
  { name: /^(?:mesi|mensilita|rate|n_rate)(?:_|$)|_mesi$/, min: 0, max: 2400 },
  { name: /(?:^|_)(?:giorni|settimane)(?:_|$)/, min: 0, max: 100_000 },
];
const LARGEST_NUMBER = 1e13;
const MOST_ITEMS = 2000;
/** An act is some tens of KB. */
const MOST_CHARACTERS = 1_000_000;

/** What is too large, in the lawyer's words; null when nothing is. */
export function tooLarge(args: Record<string, unknown>): string | null {
  if (JSON.stringify(args).length > MOST_CHARACTERS) return 'gli argomenti sono troppo lunghi';
  const look = (value: unknown, name: string, depth: number): string | null => {
    if (depth > 6) return `«${name}» ha troppi livelli`;
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || Math.abs(value) > LARGEST_NUMBER) return `«${name}» è fuori misura`;
      const bound = BOUNDS.find((entry) => entry.name.test(name));
      return bound && (value < bound.min || value > bound.max) ? `«${name}» deve stare fra ${bound.min} e ${bound.max}` : null;
    }
    if (Array.isArray(value)) {
      if (value.length > MOST_ITEMS) return `«${name}» ha più di ${MOST_ITEMS} voci`;
      for (const item of value) {
        const found = look(item, name, depth + 1);
        if (found) return found;
      }
      return null;
    }
    if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        const found = look(item, key, depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  return look(args, 'argomenti', 0);
}
