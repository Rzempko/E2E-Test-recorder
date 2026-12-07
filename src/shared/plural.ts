/** Polska odmiana liczebnika: 1 element, 2 elementy, 5 elementów. */
export function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) return few;
  return many;
}

export function stepsLabel(n: number): string {
  return `${n} ${plural(n, 'krok', 'kroki', 'kroków')}`;
}
