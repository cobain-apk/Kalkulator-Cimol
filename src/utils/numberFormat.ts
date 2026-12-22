export function parseUnsignedInt(raw: string): number {
  const digits = raw.replace(/[^0-9]/g, '');
  if (!digits) return 0;
  const parsed = parseInt(digits, 10);
  return Number.isNaN(parsed) ? 0 : Math.max(0, parsed);
}

export function formatThousandsID(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString('id-ID');
}
