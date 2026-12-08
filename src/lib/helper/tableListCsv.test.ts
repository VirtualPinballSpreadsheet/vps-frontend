import { describe, it, expect } from 'vitest';
import { EmptyGame, type Game, type TableFile } from '$lib/types/VPin';
import type { TableEntry } from '$lib/stores/TableListStore';
import type { TableList } from '$lib/types/TableList';
import { CSV_HEADERS, csvHeaders, listsToRows, rowsToTables, unmatchedIds } from './tableListCsv';

const table = (id: string, over: Partial<TableFile> = {}): TableFile =>
	({ id, authors: [], urls: [], updatedAt: 0, ...over } as TableFile);

const game = (id: string, over: Partial<Game> = {}): Game =>
	({ ...EmptyGame, id, ...over } as Game);

const entry = (gameId: string, t: TableFile): TableEntry => ({
	game: game(gameId, { name: `Game ${gameId}`, manufacturer: 'Bally', year: 1980, type: 'SS' }),
	table: t
});

const index = new Map<string, TableEntry>([
	['t1', entry('g1', table('t1', { authors: ['Alice'], features: ['SSF', 'VR'] }))],
	['t2', entry('g2', table('t2', { edition: 'Pro' }))],
	['t3', entry('g3', table('t3', { urls: [{ url: 'https://x/y' }] }))]
]);

const list: TableList = {
	id: 'l1',
	name: 'Tiers',
	createdAt: 0,
	tiers: [
		{ id: 's', label: 'S', tableIds: ['t1', 't2'] },
		{ id: 'a', label: 'A', tableIds: ['t3'] }
	]
};

/** mimic a real export: json_to_sheet writes only the csvHeaders columns */
const asCsv = (lists: TableList[]): Record<string, unknown>[] => {
	const headers: string[] = csvHeaders(lists);
	return listsToRows(lists, index).map((r) =>
		Object.fromEntries(Object.entries(r).filter(([k]) => headers.includes(k)))
	);
};

describe('listsToRows', () => {
	it('emits one row per entry with derived columns and rank', () => {
		const rows = listsToRows([list], index);
		expect(rows).toHaveLength(3);
		expect(rows[0]).toMatchObject({
			list: 'Tiers',
			tier: 'S',
			rank: 1,
			gameId: 'g1',
			tableId: 't1',
			name: 'Game g1',
			manufacturer: 'Bally',
			year: 1980,
			type: 'SS',
			firstAuthor: 'Alice',
			features: 'SSF; VR'
		});
		expect(rows[1]).toMatchObject({ rank: 2, name: 'Game g2 - Pro' });
		expect(rows[2]).toMatchObject({ tier: 'A', rank: 1, url: 'https://x/y' });
	});
	it('emits id-only rows for unknown tables', () => {
		const l = { ...list, tiers: [{ id: 'x', label: '', tableIds: ['ghost'] }] };
		const [row] = listsToRows([l], index);
		expect(row).toMatchObject({ tableId: 'ghost', name: '', gameId: '' });
	});
});

describe('rowsToTables', () => {
	it('round-trips an untouched export', () => {
		const { lists } = rowsToTables(asCsv([list]));
		expect(lists).toHaveLength(1);
		expect(lists[0].name).toBe('Tiers');
		expect(lists[0].tiers.map((t) => [t.label, t.tableIds])).toEqual([
			['S', ['t1', 't2']],
			['A', ['t3']]
		]);
	});
	it('restores rank even when rows are shuffled (tier order = first appearance)', () => {
		const rows = asCsv([list]);
		const shuffled = [rows[2], rows[1], rows[0]];
		const { lists } = rowsToTables(shuffled);
		// tier A appears first in the shuffled file; ranks inside tiers survive
		expect(lists[0].tiers.map((t) => t.tableIds)).toEqual([['t3'], ['t1', 't2']]);
	});
	it('tolerates messy headers from Excel', () => {
		const { lists } = rowsToTables([
			{ 'Table ID': 't1', ' List ': 'Mix', 'Tier ': '', Rank: '1' },
			{ tableid: 't3', list: 'Mix', tier: '', rank: '2' }
		]);
		expect(lists[0].tiers[0].tableIds).toEqual(['t1', 't3']);
	});
	it('skips rows without a tableId and defaults the list name', () => {
		const { lists, rows, skipped } = rowsToTables([
			{ list: '', tableId: 't1' },
			{ list: 'Whatever', tableId: '  ' }
		]);
		expect(rows).toBe(1);
		expect(skipped).toBe(1);
		expect(lists[0].name).toBe('Imported List');
	});
	it('falls back to file order when rank is missing', () => {
		const { lists } = rowsToTables([{ tableId: 't3' }, { tableId: 't1' }]);
		expect(lists[0].tiers[0].tableIds).toEqual(['t3', 't1']);
	});
});

describe('list flags, scores and comments', () => {
	const metaList: TableList = {
		...list,
		onePerGame: true,
		showScores: true,
		showComments: true,
		entryMeta: { t1: { score: 9.5, comment: 'best mod around' }, t3: { score: 7 } }
	};

	it('csvHeaders stays minimal unless a list uses the features', () => {
		expect(csvHeaders([list])).toEqual([...CSV_HEADERS]);
		expect(csvHeaders([metaList])).toEqual([...CSV_HEADERS, 'onePerGame', 'score', 'comment']);
	});
	it('includes columns when meta has values even with the flags off', () => {
		const l = { ...list, showScores: false, showComments: false, entryMeta: { t2: { score: 3 } } };
		expect(csvHeaders([l])).toEqual([...CSV_HEADERS, 'score']);
	});
	it('round-trips onePerGame, scores and comments', () => {
		const { lists } = rowsToTables(asCsv([metaList]));
		expect(lists[0]).toMatchObject({
			onePerGame: true,
			showScores: true,
			showComments: true,
			entryMeta: {
				t1: { score: 9.5, comment: 'best mod around' },
				t3: { score: 7 }
			}
		});
	});
	it('infers scores/comments OFF when the columns are absent', () => {
		const { lists } = rowsToTables(asCsv([list]));
		expect(lists[0].showScores).toBe(false);
		expect(lists[0].showComments).toBe(false);
		expect(lists[0].onePerGame).toBe(false);
		expect(lists[0].entryMeta).toBeUndefined();
	});
	it('sets onePerGame per list, not globally', () => {
		const other: TableList = { ...list, id: 'l2', name: 'Plain', onePerGame: false };
		const { lists } = rowsToTables(asCsv([metaList, other]));
		expect(lists.find((l) => l.name === 'Tiers')?.onePerGame).toBe(true);
		expect(lists.find((l) => l.name === 'Plain')?.onePerGame).toBe(false);
	});
	it('ignores non-numeric scores and empty comments', () => {
		const { lists } = rowsToTables([{ list: 'X', tableId: 't1', score: 'great', comment: '  ' }]);
		expect(lists[0].entryMeta).toBeUndefined();
	});
	it('accepts Excel-style truthy onePerGame values', () => {
		const { lists } = rowsToTables([{ list: 'X', tableId: 't1', onePerGame: 'yes' }]);
		expect(lists[0].onePerGame).toBe(true);
	});
});

describe('unmatchedIds', () => {
	it('reports distinct unknown ids', () => {
		const l: TableList = {
			id: 'l',
			name: 'n',
			createdAt: 0,
			tiers: [
				{ id: 'a', label: '', tableIds: ['t1', 'ghost'] },
				{ id: 'b', label: 'B', tableIds: ['ghost', 'phantom'] }
			]
		};
		expect(unmatchedIds([l], index)).toEqual(['ghost', 'phantom']);
	});
});
