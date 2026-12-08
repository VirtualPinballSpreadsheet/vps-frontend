import { nanoid } from 'nanoid';
import { getUrl } from './getUrl';
import type { TableEntry } from '$lib/stores/TableListStore';
import type { TableList, TableListTier } from '$lib/types/TableList';

export interface TableRow {
	list: string;
	tier: string;
	rank: number;
	gameId: string;
	tableId: string;
	name: string;
	manufacturer: string;
	year: number | string;
	type: string;
	firstAuthor: string;
	url: string;
	features: string;
	// optional columns: exported only when some list uses the feature,
	// inferred on import by their presence in the header
	onePerGame?: string;
	score?: number | string;
	comment?: string;
}

export const CSV_HEADERS = [
	'list',
	'tier',
	'rank',
	'gameId',
	'tableId',
	'name',
	'manufacturer',
	'year',
	'type',
	'firstAuthor',
	'url',
	'features'
] as const;

const uses = (list: TableList, key: 'score' | 'comment') =>
	(key === 'score' ? list.showScores : list.showComments) ||
	Object.values(list.entryMeta ?? {}).some((m) => m[key] !== undefined);

/** CSV_HEADERS plus the optional columns any of these lists actually uses */
export const csvHeaders = (lists: TableList[]): string[] => [
	...CSV_HEADERS,
	...(lists.some((l) => l.onePerGame) ? ['onePerGame'] : []),
	...(lists.some((l) => uses(l, 'score')) ? ['score'] : []),
	...(lists.some((l) => uses(l, 'comment')) ? ['comment'] : [])
];

const firstAuthor = (e: TableEntry): string => e.table?.authors?.[0] ?? e.game.designers?.[0] ?? '';

/** one row per entry, tier order = rank */
export const listsToRows = (lists: TableList[], index: Map<string, TableEntry>): TableRow[] => {
	const rows: TableRow[] = [];
	lists.forEach((list) =>
		list.tiers.forEach((tier) =>
			tier.tableIds.forEach((tableId, i) => {
				const e = index.get(tableId);
				const game = e?.game;
				const meta = list.entryMeta?.[tableId];
				rows.push({
					list: list.name,
					tier: tier.label,
					rank: i + 1,
					gameId: game?.id ?? '',
					tableId,
					name: game ? game.name + (e?.table?.edition ? ` - ${e.table.edition}` : '') : '',
					manufacturer: game?.manufacturer ?? '',
					year: game?.year ?? '',
					type: game?.type ?? '',
					firstAuthor: e ? firstAuthor(e) : '',
					url: e?.table ? getUrl(e.table.urls) : '',
					features: (e?.table?.features ?? []).join('; '),
					onePerGame: list.onePerGame ? 'true' : 'false',
					score: meta?.score ?? '',
					comment: meta?.comment ?? ''
				});
			})
		)
	);
	return rows;
};

export interface ParsedImport {
	lists: TableList[];
	rows: number;
	skipped: number; // rows without a tableId
}

const normKey = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '');
const normVal = (v: unknown) => (v == null ? '' : String(v)).trim();

/**
 * Rebuild lists from exported rows (possibly hand-edited in Excel):
 * group by list/tier labels, order by rank (falling back to file order).
 * Header matching is case/space-insensitive; unknown columns are ignored.
 * The optional onePerGame/score/comment columns are detected by presence:
 * a score column turns scores on for the rebuilt lists, and so on.
 */
export const rowsToTables = (
	rawRows: Record<string, unknown>[],
	defaultListName = 'Imported List'
): ParsedImport => {
	interface Row {
		list: string;
		tier: string;
		rank: number;
		tableId: string;
		order: number;
		onePerGame: boolean;
		score?: number;
		comment?: string;
	}
	// union of all normalized header keys across rows (defval:'' usually
	// makes row 0 representative, but hand-edited files can be ragged)
	const cols = new Set(rawRows.flatMap((r) => Object.keys(r).map(normKey)));
	const hasOnePerGame = cols.has('onepergame');
	const hasScore = cols.has('score');
	const hasComment = cols.has('comment');

	const parsed: Row[] = [];
	rawRows.forEach((raw, i) => {
		const r: Record<string, string> = {};
		Object.entries(raw).forEach(([k, v]) => (r[normKey(k)] = normVal(v)));
		const tableId = r['tableid'];
		if (!tableId) return;
		const rankNum = Number(r['rank']);
		const scoreNum = Number(r['score']);
		const row: Row = {
			list: r['list'] || defaultListName,
			tier: r['tier'] || '',
			rank: Number.isFinite(rankNum) && rankNum > 0 ? rankNum : i + 1,
			tableId,
			order: i,
			onePerGame: /^(true|yes|y|x|1)$/i.test(r['onepergame'] ?? '')
		};
		if (hasScore && r['score'] !== '' && Number.isFinite(scoreNum)) row.score = scoreNum;
		if (hasComment && r['comment']) row.comment = r['comment'];
		parsed.push(row);
	});

	const lists: TableList[] = [];
	const byList = new Map<string, Map<string, Row[]>>();
	parsed.forEach((row) => {
		let tiers = byList.get(row.list);
		if (!tiers) {
			tiers = new Map();
			byList.set(row.list, tiers);
		}
		const bucket = tiers.get(row.tier) ?? [];
		bucket.push(row);
		tiers.set(row.tier, bucket);
	});
	byList.forEach((tiers, listName) => {
		const listTiers: TableListTier[] = [...tiers.entries()]
			.sort((a, b) => a[1][0].order - b[1][0].order)
			.map(([label, rows]) => ({
				id: nanoid(10),
				label,
				tableIds: [...rows]
					.sort((a, b) => a.rank - b.rank || a.order - b.order)
					.map((r) => r.tableId)
			}));
		const allRows = [...tiers.values()].flat();
		const entryMeta: Record<string, { score?: number; comment?: string }> = {};
		allRows.forEach((r) => {
			if (r.score !== undefined || r.comment !== undefined)
				entryMeta[r.tableId] = { score: r.score, comment: r.comment };
		});
		lists.push({
			id: nanoid(10),
			name: listName,
			createdAt: new Date().getTime(),
			tiers: listTiers.length ? listTiers : [{ id: nanoid(10), label: '', tableIds: [] }],
			onePerGame: hasOnePerGame && allRows.some((r) => r.onePerGame),
			showScores: hasScore,
			showComments: hasComment,
			entryMeta: Object.keys(entryMeta).length ? entryMeta : undefined
		});
	});

	return { lists, rows: parsed.length, skipped: rawRows.length - parsed.length };
};

/** tableIds in the lists that the DB does not know */
export const unmatchedIds = (lists: TableList[], index: Map<string, TableEntry>): string[] =>
	lists
		.flatMap((l) => l.tiers.flatMap((t) => t.tableIds))
		.filter((id) => !index.has(id))
		.filter((id, i, all) => all.indexOf(id) === i);
