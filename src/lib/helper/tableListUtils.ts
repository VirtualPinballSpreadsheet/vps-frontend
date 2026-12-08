import type { TableList } from '$lib/types/TableList';

/**
 * Drop entries whose game is already represented earlier in the list
 * (tiers in order, then rank). Tables with an unknown game are kept.
 */
export const dedupeToUniqueGames = (
	list: TableList,
	gameIdOf: (tableId: string) => string | undefined
): { list: TableList; removed: number } => {
	const seen = new Set<string>();
	let removed = 0;
	const tiers = list.tiers.map((t) => ({
		...t,
		tableIds: t.tableIds.filter((id) => {
			const game = gameIdOf(id);
			if (game === undefined) return true;
			if (seen.has(game)) {
				removed++;
				return false;
			}
			seen.add(game);
			return true;
		})
	}));
	return { list: { ...list, tiers }, removed };
};

/** game ids currently represented in the list */
export const gamesInList = (
	list: TableList,
	gameIdOf: (tableId: string) => string | undefined
): Set<string> =>
	new Set(
		list.tiers
			.flatMap((t) => t.tableIds)
			.map(gameIdOf)
			.filter((g): g is string => !!g)
	);

/**
 * Order ids by score, highest first. Ids without a score keep their relative
 * order and sink to the end (Array#sort is stable in all target engines).
 */
export const sortIdsByScore = (ids: string[], scoreOf: (id: string) => number | undefined) =>
	[...ids].sort((a, b) => {
		const sa = scoreOf(a);
		const sb = scoreOf(b);
		if (sa === undefined && sb === undefined) return 0;
		if (sa === undefined) return 1;
		if (sb === undefined) return -1;
		return sb - sa;
	});
