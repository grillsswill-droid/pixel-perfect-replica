import type { MenuItem } from './menu-types';
import { defaultMenu } from './default-catalog';
import { buildDefaultCombos } from './default-combos';
import { withMenuBundleAvailability } from './pricing';

export async function loadMenuCatalog(): Promise<MenuItem[]> {
  let menu: MenuItem[] = [];
  try {
    const { collection, getMongoDatabase } = await import('./mongodb.server');
    const { db } = await getMongoDatabase();
    menu = await collection<MenuItem>(db, 'menu_items').find({}).project<MenuItem>({ _id: 0 }).sort({category: 1, sort_order: 1}).toArray();
  } catch { /* The storefront and recommendations share the bundled fallback. */ }
  return withMenuBundleAvailability(menu.length ? menu : [...defaultMenu, ...buildDefaultCombos(defaultMenu)]);
}
