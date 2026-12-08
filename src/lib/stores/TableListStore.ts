import { localStorageStore } from '@skeletonlabs/skeleton';
import { derived, get } from 'svelte/store';
import { nanoid } from 'nanoid';
import { DB } from './DbStore';
import { sortIdsByScore } from '$lib/helper/tableListUtils';
import type { TableList, TableListEntryMeta, TableListTier } from '$lib/types/TableList';
import type { Game, TableFile } from '$lib/types/VPin';

// localStorage key: 'tableLists'
const listsStore = localStorageStore<TableList[]>('tableLists', []);

// last list the user had open; survives the game modal clearing URL params
const activeId = localStorageStore<string>('tableListsActive', '');

// tableId -> { game, table } for every table file in the DB, used to render
// list entries and to match ids on CSV import.
export interface TableEntry {
	game: Game;
	table?: TableFile;
}
const tableIndex = derived(DB.dbStore, ($db) => {
	const index = new Map<string, TableEntry>();
	Object.values($db).forEach((game) => {
		(game.tableFiles ?? []).forEach((table) => {
			index.set(table.id, { game, table });
		});
	});
	return index;
});

const emptyMeta = (m: TableListEntryMeta) => m.score === undefined && !(m.comment ?? '').trim();

/** drop entryMeta for ids no longer in any tier (entries are unique per list) */
const pruneMeta = (list: TableList): TableList => {
	if (!list.entryMeta) return list;
	const live = new Set(list.tiers.flatMap((t) => t.tableIds));
	const entryMeta: Record<string, TableListEntryMeta> = {};
	let changed = false;
	Object.entries(list.entryMeta).forEach(([id, m]) => {
		if (live.has(id) && !emptyMeta(m)) entryMeta[id] = m;
		else changed = true;
	});
	return changed ? { ...list, entryMeta } : list;
};

const patchList = (listId: string, fn: (list: TableList) => TableList) =>
	listsStore.update((lists) => lists.map((l) => (l.id === listId ? pruneMeta(fn(l)) : l)));

const patchTier = (listId: string, tierId: string, fn: (tier: TableListTier) => TableListTier) =>
	patchList(listId, (list) => ({
		...list,
		tiers: list.tiers.map((t) => (t.id === tierId ? fn(t) : t))
	}));

const newTier = (label: string, tableIds: string[] = []): TableListTier => ({
	id: nanoid(10),
	label,
	tableIds
});

type ListOptions = Partial<
	Pick<TableList, 'onePerGame' | 'showScores' | 'showComments' | 'entryMeta'>
>;

const addList = (name: string, tiers?: TableListTier[], options?: ListOptions): TableList => {
	const list: TableList = {
		id: nanoid(10),
		name,
		createdAt: new Date().getTime(),
		tiers: tiers?.length ? tiers : [newTier('')],
		...options
	};
	listsStore.update((lists) => [...lists, pruneMeta(list)]);
	return list;
};

const renameList = (listId: string, name: string) => patchList(listId, (l) => ({ ...l, name }));

const deleteList = (listId: string) =>
	listsStore.update((lists) => lists.filter((l) => l.id !== listId));

const duplicateList = (listId: string): TableList | undefined => {
	const src = get(listsStore).find((l) => l.id === listId);
	if (!src) return undefined;
	const copy: TableList = {
		...structuredClone(src),
		id: nanoid(10),
		name: `${src.name} copy`,
		createdAt: new Date().getTime()
	};
	listsStore.update((lists) => [...lists, copy]);
	return copy;
};

const addTier = (listId: string, label: string) =>
	patchList(listId, (l) => ({ ...l, tiers: [...l.tiers, newTier(label)] }));

const renameTier = (listId: string, tierId: string, label: string) =>
	patchTier(listId, tierId, (t) => ({ ...t, label }));

/** removes the tier; its entries move to the first remaining tier */
const deleteTier = (listId: string, tierId: string) =>
	patchList(listId, (list) => {
		if (list.tiers.length < 2) return list;
		const doomed = list.tiers.find((t) => t.id === tierId);
		const tiers = list.tiers.filter((t) => t.id !== tierId);
		if (doomed) tiers[0] = { ...tiers[0], tableIds: [...tiers[0].tableIds, ...doomed.tableIds] };
		return { ...list, tiers };
	});

/** commit a tier's full ordered id list (drag & drop reordering) */
const setTierItems = (listId: string, tierId: string, tableIds: string[]) =>
	patchTier(listId, tierId, (t) => ({ ...t, tableIds }));

/** append; no-op when the table is already anywhere in the list */
const addTable = (listId: string, tierId: string, tableId: string) =>
	patchList(listId, (list) => {
		if (list.tiers.some((t) => t.tableIds.includes(tableId))) return list;
		return {
			...list,
			tiers: list.tiers.map((t) =>
				t.id === tierId ? { ...t, tableIds: [...t.tableIds, tableId] } : t
			)
		};
	});

const removeTable = (listId: string, tableId: string) =>
	patchList(listId, (list) => ({
		...list,
		tiers: list.tiers.map((t) => ({ ...t, tableIds: t.tableIds.filter((id) => id !== tableId) }))
	}));

const setOnePerGame = (listId: string, on: boolean) =>
	patchList(listId, (l) => ({ ...l, onePerGame: on }));

const setShowScores = (listId: string, on: boolean) =>
	patchList(listId, (l) => ({ ...l, showScores: on }));

const setShowComments = (listId: string, on: boolean) =>
	patchList(listId, (l) => ({ ...l, showComments: on }));

/** merge per-entry score/comment; an explicitly-undefined field clears it */
const setEntryMeta = (listId: string, tableId: string, patch: TableListEntryMeta) =>
	patchList(listId, (l) => {
		const merged: TableListEntryMeta = { ...(l.entryMeta?.[tableId] ?? {}), ...patch };
		const entryMeta = { ...l.entryMeta };
		if (emptyMeta(merged)) delete entryMeta[tableId];
		else entryMeta[tableId] = merged;
		return { ...l, entryMeta };
	});

/** re-order a tier by entry score — see sortIdsByScore */
const sortTierByScore = (listId: string, tierId: string) =>
	patchList(listId, (l) => ({
		...l,
		tiers: l.tiers.map((t) =>
			t.id === tierId
				? { ...t, tableIds: sortIdsByScore(t.tableIds, (id) => l.entryMeta?.[id]?.score) }
				: t
		)
	}));

export const TableLists = {
	listsStore,
	activeId,
	tableIndex,
	addList,
	renameList,
	deleteList,
	duplicateList,
	addTier,
	renameTier,
	deleteTier,
	setTierItems,
	addTable,
	removeTable,
	setOnePerGame,
	setShowScores,
	setShowComments,
	setEntryMeta,
	sortTierByScore
};
