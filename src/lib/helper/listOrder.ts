import type { TableList } from '$lib/types/TableList';
import type { Game } from '$lib/types/VPin';

/**
 * What the resulting order map is keyed by:
 * - 'tableId': the Tables mode, where a list entry and a result item are the
 *   same table — only the listed tables themselves match.
 * - 'gameId': every other mode — list entries pull in their OWNING GAME, so
 *   a game's b2s/rom/etc. files (or the game itself) match via the position
 *   of the game's first listed table.
 */
export type ListOrderKey = 'tableId' | 'gameId';

/**
 * Flattens a table list into a ranking: key (table or game id) -> position
 * (0 = best). Tiers are flattened in tier order, entries in their stored
 * order; entries whose table no longer exists in the db are skipped, and a
 * duplicated key keeps its first (highest) position.
 */
export const buildListOrder = (
	list: TableList,
	games: Game[],
	keyBy: ListOrderKey = 'gameId'
): Map<string, number> => {
	const tableOwner = new Map<string, string>();
	for (const g of games) for (const t of g.tableFiles ?? []) tableOwner.set(t.id, g.id);
	const order = new Map<string, number>();
	for (const tier of list.tiers)
		for (const tableId of tier.tableIds) {
			if (!tableOwner.has(tableId)) continue; // ghost entry (or keyBy=gameId check below)
			const key = keyBy === 'tableId' ? tableId : tableOwner.get(tableId);
			if (key !== undefined && !order.has(key)) order.set(key, order.size);
		}
	return order;
};

/** Keep only the items whose list key appears in the order, by list position. */
export const applyListOrder = <T>(
	items: T[],
	order: Map<string, number>,
	keyOf: (item: T) => string
): T[] =>
	items
		.filter((it) => order.has(keyOf(it)))
		.sort((a, b) => (order.get(keyOf(a)) ?? 0) - (order.get(keyOf(b)) ?? 0));
