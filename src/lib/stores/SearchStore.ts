import { type Game, fileTypes, type FileUpload, type TableFile, EmptyGame } from '$lib/types/VPin';
import MiniSearch from 'minisearch';
import SPACE_OR_PUNCTUATION from 'minisearch';
import { derived, get, writable, type Writable } from 'svelte/store';
import { DB } from './DbStore';
import type { SortBy, Mode, ChipFilterState } from '$lib/types/Filter';
import { sortOptions } from '$lib/types/Filter';
import { isUrlQuery, isIdQuery, urlLookup, idLookup } from '$lib/helper/directSearch';
import { matchList, matchSingle, matchTableFeatures } from '$lib/helper/filterMatch';
import { TableLists } from './TableListStore';
import { applyListOrder, buildListOrder } from '$lib/helper/listOrder';

// -------- STORES -----------------------------------------------------------------------

const sortBy = writable<SortBy>('lastUpdated');

// The selected "My List" (id into TableLists). While set — paired with
// sortBy 'list' — the pipeline narrows results to the list's games and
// orders them by the list's tier order (see listFilterStore below).
const listSort = writable<string | undefined>(undefined);

// Choosing any regular sort option implicitly deselects the list.
sortBy.subscribe(($v) => {
	if ($v !== 'list' && get(listSort)) listSort.set(undefined);
});

const selectListSort = (listId: string | undefined) => {
	listSort.set(listId);
	if (listId) sortBy.set('list');
	else if (get(sortBy) === 'list') sortBy.set('lastUpdated');
};

const sortedDbStore = derived([DB.dbStore, sortBy], ([$db, sortBy]) => {
	const sortOption = sortOptions.find((element) => element.sortBy == sortBy) || sortOptions[0];
	return Object.values($db).sort(sortOption.compareGames);
});

const sortedFilesStore = derived([DB.dbStore, sortBy], ([$db, sortBy]) => {
	const sortOption = sortOptions.find((element) => element.sortBy == sortBy) || sortOptions[0];
	const games = Object.values($db);
	const res: { [K in (typeof fileTypes)[number]]?: FileUpload[] } = {};
	for (const fileType of fileTypes) {
		res[fileType] = [];
	}

	// Append all filetypes separately
	for (const game of games) {
		for (const fileType of fileTypes) {
			const files = game[fileType];
			if (Array.isArray(files)) {
				files.forEach((f) => {
					//@ts-ignore
					f.game = {
						id: game.id,
						name: game.name
					};
				});
				//@ts-ignore
				res[fileType].push(
					//@ts-ignore
					...files
				);
			}
		}
	}

	// Sort all
	Object.entries(res).forEach(([key, val]) => {
		//@ts-ignore
		res[key] = val.sort((a, b) => {
			//@ts-ignore
			const ag = $db[a.game.id] || EmptyGame;
			//@ts-ignore
			const bg = $db[b.game.id] || EmptyGame;
			return sortOption.compareFiles(a, ag, b, bg);
		});
	});

	return res;
});

const query = writable<string>('');
const mode = writable<Mode>('game');

// FILTERS
const filterActive = writable(false);

const players = writable<{ value: [number, number]; active: boolean }>({
	active: false,
	value: [0, 10]
});
const currentYear = new Date().getFullYear();
const year = writable<{ value: [number, number]; active: boolean; range: [number, number] }>({
	active: false,
	value: [1930, currentYear],
	range: [1930, currentYear]
});
const chipFilterState = (): ChipFilterState => ({
	active: false,
	value: [],
	negate: false,
	firstOnly: false,
	options: []
});
const manufacturer = writable<ChipFilterState>(chipFilterState());
const features = writable<ChipFilterState>(chipFilterState());
const theme = writable<ChipFilterState>(chipFilterState());
const author = writable<ChipFilterState>(chipFilterState());
const designers = writable<{
	value: string[];
	active: boolean;
	options: { label: string; value: string }[];
}>({ active: false, value: [], options: [] });

let timeoutId: NodeJS.Timeout;

const debouncedQuery = derived<Writable<string>, string>(query, ($q, set) => {
	if (timeoutId) {
		clearTimeout(timeoutId);
	}
	timeoutId = setTimeout(() => {
		return set($q);
	}, 300);
});

const isSearchActive = derived(
	[debouncedQuery, players, manufacturer, features, author, theme, year, filterActive, listSort],
	([$q, $players, $manufacturer, $features, $author, $theme, $year, $filterActive, $listSort]) => {
		return (
			$q ||
			Boolean($listSort) ||
			($filterActive &&
				($players.active ||
					$manufacturer.active ||
					$features.active ||
					$theme.active ||
					$author.active ||
					$year.active))
		);
	}
);

query.subscribe(($query) => {
	// update the sortBy based on there being a query -- the minisearch
	// produces search relevance order results by default
	if ($query) {
		if (get(sortBy) == 'lastUpdated') {
			sortBy.set('search');
		}
	} else {
		if (get(sortBy) == 'search') {
			sortBy.set('lastUpdated');
		}
	}
});

// -------- MINISEARCH -----------------------------------------------------------------------

const COMBINE_WORDS = /[ -]/g;

// define the minisearch store -- this describes how to
// add documents (games) to the index.
const minisearch = new MiniSearch<Game>({
	fields: ['name', 'nospace-name', 'manufacturer', 'designers', ...fileTypes],
	extractField: (document: any, fieldName) => {
		// handle names like count-down and dragon ball/dragon-ball/dragonball
		if (fieldName == 'nospace-name') {
			if (document.name.includes(' ') || document.name.includes('-')) {
				return document.name.replaceAll(COMBINE_WORDS, '');
			} else {
				return null;
			}
		}

		//@ts-ignore
		if (fileTypes.includes(fieldName)) {
			// files are searched by author and (optionally) edition
			const authors = Array.isArray(document[fieldName])
				? document[fieldName].flatMap((item: any) => item.authors || [])
				: [];
			const editions: string[] = (document[fieldName] ?? [])
				.filter((item: any): item is { edition: string } => typeof item.edition === 'string')
				.map((item: any) => item.edition);
			const combined = editions.concat(authors);
			return combined.join(', ');
		}

		// e.g. designers
		if (Array.isArray(document[fieldName])) return document[fieldName].join(', ');

		// Access nested fields, e.g. name
		return document[fieldName];
	}
});

const miniSearchStore = derived([DB.dbStore], ([$db]) => {
	// when the database changes, update the minisearch and
	// filter domain tables
	minisearch.removeAll();
	minisearch.addAll(Object.values($db));

	let _features: string[] = [];
	let _theme: string[] = [];
	let _designers: string[] = [];
	let _manufacturer: string[] = [];
	let _authors: string[] = [];
	const year: [number, number] = [9999, 0];

	let time = performance.now();

	for (const [id, t] of Object.entries($db)) {
		if (t.designers) _designers.push(...t.designers);
		if (t.theme) _theme.push(...t.theme);
		if (t.manufacturer) _manufacturer.push(t.manufacturer);
		t.year < year[0] && (year[0] = t.year);
		t.year > year[1] && (year[1] = t.year);
		fileTypes.forEach((ft) => {
			t[ft]?.forEach((file) => {
				if (file.authors) _authors.push(...file.authors);
				if (file.features) _features.push(...file.features);
				if (file.tableFormat) _features.push(file.tableFormat);
			});
		});
	}

	features.update((state) => ({
		...state,
		options: Array.from(new Set(_features))
			.sort((a, b) => (a.trim() > b.trim() ? 1 : -1))
			.map((value) => ({ label: value, value }))
	}));
	theme.update((state) => ({
		...state,
		options: Array.from(new Set(_theme))
			.sort((a, b) => (a.trim() > b.trim() ? 1 : -1))
			.map((value) => ({ label: value, value }))
	}));
	manufacturer.update((state) => ({
		...state,
		options: Array.from(new Set(_manufacturer))
			.sort((a, b) => (a.trim() > b.trim() ? 1 : -1))
			.map((value) => ({ label: value, value }))
	}));
	designers.update((state) => ({
		...state,
		options: Array.from(new Set(_designers))
			.sort((a, b) => (a.trim() > b.trim() ? 1 : -1))
			.map((value) => ({ label: value, value }))
	}));
	author.update((state) => ({
		...state,
		options: Array.from(new Set(_authors))
			.sort((a, b) => (a.trim() > b.trim() ? 1 : -1))
			.map((value) => ({ label: value, value }))
	}));

	console.log('Assemble autocomplete', performance.now() - time);

	return minisearch;
});

// Search results
const minisearchResultsStore = derived(
	[debouncedQuery, sortedDbStore, mode, miniSearchStore],
	([$q, $db, $mode, $minisearch]) => {
		if (!$q) return;
		const text = $q.toLowerCase();
		const terms = MiniSearch.getDefault('tokenize')(text);
		let combineWith;
		let queries;

		// a query for "dragon ball" will search for (dragon AND ball) OR (dragonball)
		if (text.includes(' ')) {
			combineWith = 'OR';
			queries = [
				{
					queries: terms,
					combineWith: 'AND'
				},
				{
					queries: [text.replaceAll(' ', '')],
					combineWith: 'AND'
				}
			];
		} else {
			// (this should only be a single term)
			combineWith = 'AND';
			queries = terms;
		}

		// search should not include authors (there is filtering for this) from
		// random file categories
		const matchFileType = $mode == 'game' ? 'tableFiles' : $mode;
		const fields = ['name', 'nospace-name', 'manufacturer', 'designers', matchFileType];

		const res = $minisearch.search({
			fields: fields,
			prefix: (term, index, terms) => {
				// special handling for "ball" as it matches too many
				// things like "bally"
				if (term == 'ball') {
					return false;
				}
				return true;
			},
			fuzzy: (term, index, terms) => {
				// special handling for "ball" as it matches too many
				// things like "bally"
				if (term == 'ball') {
					return false;
				}
				return 0.2;
			},
			combineWith: combineWith,
			queries: queries
		});
		return res;
	}
);

// Direct lookup by URL or id. Returns undefined when the query is a normal
// text search (so the minisearch pipeline runs), or the matching games/files
// when the query is a URL or an id.
const directSearchResults = derived([debouncedQuery, DB.dbStore, mode], ([$q, $db, $mode]) => {
	if (!$q) return undefined;
	const q = $q.trim();
	if (isUrlQuery(q)) {
		// a url that matches nothing yields an empty result (no fallback)
		return urlLookup(q, $db, $mode);
	}
	if (isIdQuery(q)) {
		const res = idLookup(q, $db, $mode);
		if (res !== null) return res;
		// id matched nothing -> fall through to text search
	}
	return undefined;
});

// Searchresults mapped by mode to objects
const modeSearchResults = derived(
	[mode, minisearchResultsStore, sortedDbStore, sortedFilesStore, directSearchResults],
	([$mode, $sr, $db, $fdb, $direct]) => {
		if ($direct !== undefined) return $direct;
		if (!$sr) {
			// No Searchresult, return sorted dbs
			if ($mode === 'game') return $db;
			return $fdb[$mode] || [];
		}

		const $fullDb = get(DB.dbStore);
		const $sortBy = get(sortBy);

		if ($mode === 'game') {
			if ($sortBy == 'search') {
				// this is in search relevance order
				return $sr.map((r) => $fullDb[r.id]);
			} else {
				// apply sort order
				const ids = new Set($sr.map((r) => r.id));
				return $db.filter((g) => ids.has(g.id));
			}
		}

		// Filter so that only valid entries (files) are shown
		const validGame = ['name', 'nospace-name', 'manufacturer', 'designers'];
		const res: FileUpload[] = [];
		for (const sr of $sr) {
			const game = $fullDb[sr.id];
			const files = game?.[$mode];
			if (!files?.length) continue;
			// If game query matches, push all
			if (Object.values(sr.match).some((els) => els.some((el) => validGame.includes(el)))) {
				res.push(...files.map((f) => ({ ...f, game: { id: game.id, name: game.name } })));
				continue;
			}

			// if the query matches the mode, continue
			const q = Object.entries(sr.match).find(([q, els]) => els.some((el) => el === $mode))?.[0];
			if (!q) continue;
			// .. otherwise there is only author or edition to match
			files.forEach((file) => {
				if (
					file.authors?.some((author) => author.toLowerCase().includes(q)) ||
					//@ts-ignore
					file.edition?.toLowerCase().includes(q)
				) {
					res.push({ ...file, game: { id: game.id, name: game.name } });
				}
			});
		}

		if ($sortBy == 'search') {
			// already in search relevance order
		} else {
			// sort the file result
			const sortOption = sortOptions.find((element) => element.sortBy == $sortBy) || sortOptions[0];
			res.sort((a, b) => {
				//@ts-ignore
				const ag = $db[a.game.id] || EmptyGame;
				//@ts-ignore
				const bg = $db[b.game.id] || EmptyGame;
				return sortOption.compareFiles(a, ag, b, bg);
			});
		}

		return res;
	}
);

const resetFilters = () => {
	query.set('');
	filterActive.set(false);
	listSort.set(undefined);
	if (get(sortBy) === 'list') sortBy.set('lastUpdated');
};

// FILTERS
const genericFilter = (arr: FileUpload[] | Game[], filter: (game: Game) => boolean) => {
	if ((arr[0] as FileUpload).game) {
		// FileMode
		const $fullDb = get(DB.dbStore);
		return (arr as FileUpload[]).filter((file) => {
			if (!file.game?.id) return;
			const game = $fullDb[file.game.id];
			if (!game) return;
			return filter(game);
		});
	} else {
		// GameMode
		return (arr as Game[]).filter(filter);
	}
};

const yearFilterStore = derived(
	[filterActive, year, modeSearchResults],
	([$filterActive, $filter, $db]) => {
		if (!$filterActive || !$filter.active || !$db?.length) return $db;
		return genericFilter(
			$db,
			(game) =>
				typeof game.year === 'number' &&
				game.year >= $filter.value[0] &&
				game.year <= $filter.value[1]
		);
	}
);

const playerFilterStore = derived(
	[filterActive, players, yearFilterStore],
	([$filterActive, $filter, $db]) => {
		if (!$filterActive || !$filter.active || !$db?.length || !$filter.value.length) return $db;
		return genericFilter($db, (game) =>
			Boolean(
				game.players !== undefined &&
					game.players >= $filter.value[0] &&
					game.players <= $filter.value[1]
			)
		);
	}
);

const manufacturerFilterStore = derived(
	[filterActive, manufacturer, playerFilterStore],
	([$filterActive, $filter, $db]) => {
		if (!$filterActive || !$filter.active || !$db?.length || !$filter.value.length) return $db;
		return genericFilter($db, (game) =>
			matchSingle(game.manufacturer, $filter.value, $filter.negate)
		);
	}
);

const themeFilterStore = derived(
	[filterActive, theme, manufacturerFilterStore],
	([$filterActive, $filter, $db]) => {
		if (!$filterActive || !$filter.active || !$db?.length) return $db;
		return genericFilter($db, (game) => matchList(game.theme, $filter.value, $filter.negate));
	}
);
const authorFilterStore = derived(
	[filterActive, author, themeFilterStore],
	([$filterActive, $filter, $db]) => {
		if (!$filterActive || !$filter.active || !$db?.length || !$filter.value.length) return $db;
		return $db.filter((item: any) => {
			if ((item as FileUpload).game) {
				// FileMode
				return matchList(
					(item as FileUpload).authors,
					$filter.value,
					$filter.negate,
					$filter.firstOnly
				);
			} else {
				return (item as Game).tableFiles?.some((t) =>
					matchList(t.authors, $filter.value, $filter.negate, $filter.firstOnly)
				);
			}
		});
	}
);
const featureFilterStore = derived(
	[filterActive, features, authorFilterStore],
	([$filterActive, $filter, $db]) => {
		if (!$filterActive || !$filter.active || !$db?.length || !$filter.value.length) return $db;

		return $db.filter((item: any) => {
			if ((item as FileUpload).game) {
				// FileMode
				return matchTableFeatures(item as TableFile, $filter.value, $filter.negate);
			} else {
				return (item as Game).tableFiles?.some((t) =>
					matchTableFeatures(t, $filter.value, $filter.negate)
				);
			}
		});
	}
);

// MY LIST -----------------------------------------------------------------------

// List key -> position, or undefined while no list is selected. Keyed by
// TABLE id on the Tables mode (a result item and a list entry are the same
// table), by GAME id everywhere else (the entry's owning game matches).
// Recomputed when the lists (e.g. edited on /curated) or the db change.
const listOrder = derived(
	[listSort, mode, TableLists.listsStore, DB.dbStore],
	([$listId, $mode, $lists, $db]) => {
		if (!$listId) return undefined;
		const list = $lists?.find((l) => l.id === $listId);
		if (!list) return undefined;
		return buildListOrder(
			list,
			Object.values($db) as Game[],
			$mode === 'tableFiles' ? 'tableId' : 'gameId'
		);
	}
);

// Final stage, after every other filter: search and filters keep working
// normally, this only narrows the survivors to the list and re-sorts them
// into list order.
const listFilterStore = derived(
	[listOrder, mode, featureFilterStore],
	([$order, $mode, $items]) => {
		if (!$order || !$items?.length) return $items;
		// Tables mode items are TableFiles whose own id is the list entry; game
		// items ARE the game; other file modes key on the owning game.
		const keyOf =
			$mode === 'game' || $mode === 'tableFiles'
				? (item: any) => item.id
				: (item: any) => item.game?.id ?? item.id;
		return applyListOrder($items as (Game | FileUpload)[], $order, keyOf);
	}
);

const finalResultsStore = listFilterStore;

export const Search = {
	resetFilters,
	sortedDbStore,
	sortedFilesStore,
	finalResultsStore,
	query,
	mode,
	// FILTER
	filterActive,
	players,
	year,
	manufacturer,
	theme,
	author,
	designers,
	features,
	sortBy,
	listSort,
	selectListSort,
	isSearchActive
};
