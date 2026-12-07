import { z } from 'zod';
import type { MenuItem } from './menu-types';
export const cravingSchema = z.object({ craving: z.string().trim().min(3, 'Tell us a little more about what you fancy.').max(600), vegetarian: z.boolean().default(false) });
export const recommendationSchema = z.object({ picks: z.array(z.object({ id: z.string(), reason: z.string().max(400) })).max(3), note: z.string().max(800) });
export function eligibleCravingItems(items: MenuItem[], vegetarian: boolean): MenuItem[] {
  return items.filter(item => item.is_available && (!vegetarian || item.tags.some(tag => tag.toLowerCase() === 'vegetarian')));
}
export function resolveCravingPicks(items: MenuItem[], picks: { id: string; reason: string }[]) {
  const used = new Set<string>();
  return picks.flatMap(pick => {
    const item = items.find(item => item.id === pick.id && item.is_available);
    if (!item || used.has(item.id)) return [];
    used.add(item.id);
    return [{ item, reason: pick.reason }];
  }).slice(0, 3);
}
export function cosineSimilarity(a: number[], b: number[]) {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0, aa = 0, bb = 0;
  a.forEach((value, i) => { const other = b[i] ?? 0; dot += value * other; aa += value * value; bb += other * other; });
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}
