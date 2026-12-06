import { describe, expect, it } from 'vitest';
import { eligibleCravingItems, resolveCravingPicks } from '@/lib/cravings';
import type { MenuItem } from '@/lib/menu-types';
const item = (id: string, tags: string[], is_available = true) => ({ id, slug: id, category: 'burgers', name: id, description: '', price_cents: 100, calories: 0, image_key: '', tags, ingredients: [], options: [], is_available, is_featured: false, sort_order: 0 }) as MenuItem;
describe('craving recommendations', () => {
  it('only offers available vegetarian-labelled items when vegetarian is selected', () => {
    expect(eligibleCravingItems([item('veg', ['Vegetarian']), item('beef', []), item('gone', ['Vegetarian'], false)], true).map(i => i.id)).toEqual(['veg']);
  });
  it('drops unknown or repeated model picks and keeps at most three', () => {
    const items = ['a','b','c','d'].map(id => item(id, []));
    expect(resolveCravingPicks(items, [{id:'x',reason:''},{id:'a',reason:''},{id:'a',reason:''},{id:'b',reason:''},{id:'c',reason:''},{id:'d',reason:''}]).map(p => p.item.id)).toEqual(['a','b','c']);
  });
});
