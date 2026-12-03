/**
 * Tidy account names and kinds for display. Banks sometimes send a name with characters that
 * didn't survive their own encoding (Wells Fargo: "REWARDS VISA�� CARD") or with the
 * last four digits already in it ("...4321", "-2468", "••••1357"), which the app adds itself.
 */

/** The name without broken characters or a trailing copy of the account's last digits. */
export function cleanAccountName(name: string, mask: string | null): string {
  let out = name
    .replace(/�/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (mask) {
    const escaped = mask.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const tail = new RegExp(`(?:\\s*(?:\\.{2,}|-|\\*+|•+)|\\s+(?:x+|ending))\\s*${escaped}$`, 'i');
    const stripped = out.replace(tail, '').trim();
    if (stripped) out = stripped;
  }
  return out || name;
}

const KIND_LABELS: Record<string, string> = {
  cd: 'CD',
  hsa: 'HSA',
  ira: 'IRA',
  roth: 'Roth IRA',
  '401k': '401(k)',
  '403b': '403(b)',
  '457b': '457(b)',
  '529': '529 plan',
  sep: 'SEP IRA',
  simple: 'SIMPLE IRA',
};

/** "cd" → "CD", "401k" → "401(k)", "money market" → "Money market". */
export function accountKindLabel(subtype: string | null, type: string): string {
  const kind = subtype ?? type;
  return KIND_LABELS[kind.toLowerCase()] ?? kind.charAt(0).toUpperCase() + kind.slice(1);
}
