export const AVATAR_COLORS = [
  '#77AFC5', // 天藍（圖3）
  '#EDAFB8', // 乾燥粉（圖2）
  '#D4A373', // 焦糖（圖1）
  '#B0C4B1', // 灰綠（圖2）
  '#CCD5AE', // 鼠尾草（圖1）
  '#F3C1C1', // 淺粉（圖3）
  '#DEDBD2', // 暖灰（圖2）
  '#FAEDCD', // 暖杏（圖1）
];

const WK = '日一二三四五六';

export function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseDate(v: string): Date {
  const [y, m, d] = v.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function diffDays(a: string, b: string): number {
  return Math.round((parseDate(b).getTime() - parseDate(a).getTime()) / 86400000);
}

export function addDays(v: string, n: number): string {
  const d = parseDate(v);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export function mondayOf(v: string): string {
  return addDays(v, -((parseDate(v).getDay() + 6) % 7));
}

export function formatMD(v: string): string {
  if (!v) return '';
  const d = parseDate(v);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function formatMDW(v: string): string {
  if (!v) return '';
  const d = parseDate(v);
  return `${formatMD(v)}（${WK[d.getDay()]}）`;
}

export function formatYMDW(v: string): string {
  if (!v) return '';
  const d = parseDate(v);
  return `${v.replace(/-/g, '/')}（${WK[d.getDay()]}）`;
}

export function avatarColorFor(id: string, index: number): string {
  if (index >= 0) {
    return AVATAR_COLORS[index % AVATAR_COLORS.length];
  }
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}
