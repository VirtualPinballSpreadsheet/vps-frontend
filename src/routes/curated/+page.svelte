<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { getToastStore } from '@skeletonlabs/skeleton';
	import { dndzone } from 'svelte-dnd-action';
	import type { Action } from 'svelte/action';

	// svelte-dnd-action's shipped types omit the consider/finalize events it
	// dispatches; retype it so svelte-check accepts the on: handlers.
	const dnd = dndzone as unknown as Action<
		HTMLElement,
		{
			items: { id: string }[];
			dropTargetStyle?: Record<string, string>;
			centreDraggedOnCursor?: boolean;
		},
		{
			'on:consider': (
				e: Event & { currentTarget: HTMLElement; detail: { items: { id: string }[] } }
			) => void;
			'on:finalize': (
				e: Event & {
					currentTarget: HTMLElement;
					detail: { items: { id: string }[]; info?: { trigger?: string; id?: string } };
				}
			) => void;
		}
	>;
	import { get } from 'svelte/store';
	import { utils, writeFile } from 'xlsx';
	import { TableLists } from '$lib/stores/TableListStore';
	import type { TableEntry } from '$lib/stores/TableListStore';
	import { dedupeToUniqueGames, gamesInList } from '$lib/helper/tableListUtils';
	import Placeholder from '$lib/assets/img/bgPlaceholder.jpg';
	import type { TableList } from '$lib/types/TableList';
	import { csvHeaders, listsToRows } from '$lib/helper/tableListCsv';
	import { importListsCsv, importToastMessage } from '$lib/helper/importListsCsv';
	import { getUrl } from '$lib/helper/getUrl';
	import { createComparisonSort, type ComparisonSort, type Verdict } from '$lib/helper/partialSort';

	const toast = getToastStore();
	const { listsStore, activeId, tableIndex } = TableLists;

	$: lists = $listsStore;
	$: index = $tableIndex;
	// the DB fetch races the lists rendered from localStorage; suppress
	// placeholder/"Unknown table" fallbacks until it lands
	$: dbReady = index.size > 0;

	// URL param wins (deep links); fall back to the last opened list —
	// the game modal clears all query params when it closes.
	$: listId = $page.url.searchParams.get('list') || $activeId;
	$: list = lists.find((l) => l.id === listId);

	const currentList = (): TableList | undefined => get(listsStore).find((l) => l.id === listId);

	const selectList = (id: string) => {
		activeId.set(id);
		goto(`/curated?list=${id}`, { keepFocus: true, noScroll: true });
	};

	// ---- list management ----------------------------------------------------

	const onNewList = () => {
		const l = TableLists.addList(`My List ${lists.length + 1}`);
		selectList(l.id);
	};
	const onRenameList = (name: string) =>
		list && TableLists.renameList(list.id, name.trim() || list.name);
	const onDuplicate = () => {
		if (!list) return;
		const copy = TableLists.duplicateList(list.id);
		if (copy) selectList(copy.id);
	};
	const onDelete = () => {
		if (!list || !confirm(`Delete list "${list.name}"?`)) return;
		TableLists.deleteList(list.id);
		const next = get(listsStore)[0];
		selectList(next ? next.id : '');
	};

	// ---- drag & drop ---------------------------------------------------------

	interface ZoneItem {
		id: string;
		isDndShadowItem?: boolean;
	}
	// stable reference for empty zones: a fresh [] per render would look like
	// an items change to dndzone.update() mid-drag and corrupt the drag state
	const EMPTY_ZONE: ZoneItem[] = [];
	// zone highlight while a dragged item hovers it (primary #D41976)
	const DROP_TARGET_STYLE: Record<string, string> = {
		outline: '2px dashed rgba(212,25,118,0.7)',
		'outline-offset': '-2px',
		'border-radius': '8px',
		'background-color': 'rgba(212,25,118,0.07)'
	};
	// local mirrors svelte-dnd-action mutates during a drag; committed on finalize
	let tierZone: Record<string, ZoneItem[]> = {};
	let resultsZone: ZoneItem[] = EMPTY_ZONE;
	let lastSynced = '';

	const syncTiers = () => {
		const l = currentList();
		if (!l) {
			tierZone = {};
			return;
		}
		for (const t of l.tiers) {
			const junk = t.tableIds.filter((id) => String(id).includes('dnd-shadow-placeholder'));
			if (junk.length) {
				// self-heal lists saved by the old placeholder-persistence bug
				console.warn('[curated] purging', junk.length, 'placeholder id(s) from tier', t.label);
				TableLists.setTierItems(
					l.id,
					t.id,
					t.tableIds.filter((id) => !String(id).includes('dnd-shadow-placeholder'))
				);
			}
		}
		const fresh = currentList();
		tierZone = Object.fromEntries(
			(fresh?.tiers ?? l.tiers).map((t) => [t.id, t.tableIds.map((id) => ({ id }))])
		);
	};
	$: if ((list?.id ?? '') !== lastSynced) {
		lastSynced = list?.id ?? '';
		syncTiers();
		addTierId = undefined;
	}

	const onConsider = (e: Event & { currentTarget: HTMLElement; detail: { items: ZoneItem[] } }) => {
		const zone = e.currentTarget.dataset.zone as string;
		// NB: keep the shadow placeholder item — the library presents the pending
		// drop as that item and replaces it with the real one in the finalize
		// event's items. Stripping it here leaves the zone with nothing to
		// resolve, so drops silently no-op.
		const items = e.detail.items;
		preview = undefined; // dragged item may vanish without a mouseleave
		if (zone === 'results') resultsZone = items;
		else tierZone = { ...tierZone, [zone]: items };
	};

	const onFinalize = (
		e: Event & {
			currentTarget: HTMLElement;
			detail: { items: ZoneItem[]; info?: { trigger?: string; id?: string } };
		}
	) => {
		const zone = e.currentTarget.dataset.zone as string;
		const items = e.detail.items; // shadow item already swapped for the real one
		if (zone === 'results') {
			// results mirror is derived — recompute from the search
			refreshAfterMutation();
			return;
		}
		const l = currentList();
		if (!l) return;
		const next = { ...tierZone, [zone]: items };
		tierZone = next;
		if (l.onePerGame) {
			const candidate: TableList = {
				...l,
				tiers: l.tiers.map((t) => ({
					...t,
					tableIds: (next[t.id] ?? EMPTY_ZONE).map((i) => i.id)
				}))
			};
			const { list: pruned, removed } = dedupeToUniqueGames(candidate, gameIdOf);
			pruned.tiers.forEach((t) => TableLists.setTierItems(l.id, t.id, t.tableIds));
			tierZone = Object.fromEntries(
				pruned.tiers.map((t) => [t.id, t.tableIds.map((id) => ({ id }))])
			);
			if (removed)
				toast.trigger({
					message: `${removed} entr${removed > 1 ? 'ies' : 'y'} removed — one table per game only.`,
					background: 'variant-filled-warning'
				});
		} else {
			TableLists.setTierItems(
				l.id,
				zone,
				items.filter((i) => !i.isDndShadowItem).map((i) => i.id)
			);
		}
		refreshAfterMutation();
	};

	// ---- search --------------------------------------------------------------

	let query = '';
	let debouncedQuery = '';
	let timer: ReturnType<typeof setTimeout>;
	$: {
		clearTimeout(timer);
		timer = setTimeout(() => (debouncedQuery = query), 200);
	}

	const MAX_RESULTS = 60;
	let results: ZoneItem[] = EMPTY_ZONE;
	let hitCap = false;
	const gameIdOf = (id: string) => index.get(id)?.game.id;
	const inListSet = (l: TableList | undefined) =>
		new Set((l?.tiers ?? []).flatMap((t) => t.tableIds));
	/** ids hidden from search: in the list, plus (with onePerGame) other tables of listed games */
	const excludedSet = (l: TableList | undefined) => {
		const s = inListSet(l);
		if (l?.onePerGame) {
			const games = gamesInList(l, gameIdOf);
			for (const [id, e] of index) if (games.has(e.game.id)) s.add(id);
		}
		return s;
	};
	// dependencies passed in as arguments: Svelte only re-runs the reactive
	// statement for variables it sees lexically, not ones read inside the callee
	$: refreshResults(debouncedQuery, excludedSet(list), index);

	/** after a list mutation, `list` still holds the pre-update value */
	const refreshAfterMutation = () =>
		refreshResults(debouncedQuery, excludedSet(currentList()), index);

	function refreshResults(q: string, excluded: Set<string>, idx: Map<string, TableEntry>) {
		const text = q.trim().toLowerCase();
		hitCap = false;
		if (!text) {
			results = EMPTY_ZONE;
		} else {
			const out: ZoneItem[] = [];
			for (const [id, e] of idx) {
				if (excluded.has(id)) continue;
				const hay = `${e.game.name} ${e.game.manufacturer} ${
					e.table?.authors?.[0] ?? e.game.designers?.[0] ?? ''
				} ${e.table?.edition ?? ''}`.toLowerCase();
				if (hay.includes(text)) {
					out.push({ id });
					if (out.length >= MAX_RESULTS) {
						hitCap = true;
						break;
					}
				}
			}
			results = out;
		}
		resultsZone = results;
	}

	let addTierId: string | undefined;
	const onAddResult = (tableId: string) => {
		if (!list) return;
		const gid = gameIdOf(tableId);
		if (list.onePerGame && gid && gamesInList(list, gameIdOf).has(gid)) {
			toast.trigger({
				message: 'Another table from that game is already in this list.',
				background: 'variant-filled-warning'
			});
			return;
		}
		const tier =
			addTierId && list.tiers.some((t) => t.id === addTierId) ? addTierId : list.tiers[0].id;
		TableLists.addTable(list.id, tier, tableId);
		syncTiers();
		refreshAfterMutation();
	};

	// ---- tier management ------------------------------------------------------

	const onAddTier = () => {
		if (!list) return;
		TableLists.addTier(list.id, 'New');
		syncTiers();
	};
	const onDeleteTier = (tierId: string) => {
		if (!list || list.tiers.length < 2) return;
		TableLists.deleteTier(list.id, tierId);
		syncTiers();
	};

	// ---- one table per game ----------------------------------------------------

	const onToggleOnePerGame = (e: Event) => {
		if (!list) return;
		const on = (e.currentTarget as HTMLInputElement).checked;
		TableLists.setOnePerGame(list.id, on);
		if (on) {
			const l = currentList();
			if (l) {
				const { list: pruned, removed } = dedupeToUniqueGames(l, gameIdOf);
				if (removed) {
					pruned.tiers.forEach((t) => TableLists.setTierItems(l.id, t.id, t.tableIds));
					toast.trigger({
						message: `Kept one table per game — dropped ${removed} entr${
							removed > 1 ? 'ies' : 'y'
						}.`,
						background: 'variant-filled-warning'
					});
				}
			}
			syncTiers();
		}
		refreshAfterMutation();
	};

	// ---- scores & comments -----------------------------------------------------

	const onToggleScores = (e: Event) => {
		if (!list) return;
		const l = list; // capture: `list` is a mutable reactive var, TS won't narrow in closures
		const on = (e.currentTarget as HTMLInputElement).checked;
		TableLists.setShowScores(l.id, on);
		if (on)
			// pull any scores entered earlier (or imported) back into order
			currentList()?.tiers.forEach((t) => TableLists.sortTierByScore(l.id, t.id));
		syncTiers();
	};
	const onToggleComments = (e: Event) => {
		if (!list) return;
		TableLists.setShowComments(list.id, (e.currentTarget as HTMLInputElement).checked);
	};

	// commit on change (blur/Enter) so typing doesn't re-sort mid-keystroke
	const onScoreChange = (tierId: string, tableId: string, e: Event) => {
		if (!list) return;
		const raw = (e.currentTarget as HTMLInputElement).value.trim();
		const num = Number(raw);
		// explicit undefined clears the score
		TableLists.setEntryMeta(list.id, tableId, {
			score: raw === '' || !Number.isFinite(num) ? undefined : num
		});
		TableLists.sortTierByScore(list.id, tierId);
		syncTiers(); // reflect the re-sorted order in the drag mirrors
	};
	const onCommentChange = (tableId: string, e: Event) => {
		if (!list) return;
		const text = (e.currentTarget as HTMLInputElement).value;
		TableLists.setEntryMeta(list.id, tableId, { comment: text || undefined });
	};

	// ---- comparison sort ---------------------------------------------------------

	interface SortSession {
		tierId: string;
		label: string;
		sorter: ComparisonSort;
		pair: [string, string] | undefined;
		order: string[]; // live preview of the partial order
		resolved: number;
		total: number;
	}
	// session-only state: nothing touches the stored list until Apply
	let sortSession: SortSession | undefined;

	const sessionView = (tierId: string, label: string, sorter: ComparisonSort): SortSession => {
		const total = sorter.total();
		const remaining = sorter.remaining();
		return {
			tierId,
			label,
			sorter,
			pair: sorter.ask(),
			order: sorter.order(),
			resolved: total - remaining,
			total
		};
	};

	const startSort = (tierId: string) => {
		const l = currentList();
		const tier = l?.tiers.find((t) => t.id === tierId);
		if (!l || !tier || tier.tableIds.length < 2) return;
		const meta = l.entryMeta ?? {};
		// scores act as known constraints: the session only ranks what scores
		// leave undecided (equal scores, or both unscored)
		const sorter = createComparisonSort(tier.tableIds, (a, b) => {
			const sa = meta[a]?.score;
			const sb = meta[b]?.score;
			return sa !== undefined && (sb === undefined || sa > sb);
		});
		sortSession = sessionView(tier.id, tier.label || l.name, sorter);
	};

	const answerSort = (verdict: Verdict) => {
		if (!sortSession?.pair) return;
		const [a, b] = sortSession.pair;
		sortSession.sorter.answer(a, b, verdict);
		sortSession = sessionView(sortSession.tierId, sortSession.label, sortSession.sorter);
	};

	const applySort = () => {
		if (!sortSession || !list) return;
		TableLists.setTierItems(list.id, sortSession.tierId, sortSession.sorter.order());
		syncTiers();
		preview = undefined;
		toast.trigger({
			message: `Tier "${sortSession.label}" re-ranked from comparisons.`,
			background: 'variant-filled-success'
		});
		sortSession = undefined;
	};
	const cancelSort = () => {
		sortSession = undefined;
		preview = undefined; // hovered preview would vanish without a mouseleave
	};
	// keyboard shortcuts on the dialog only work once it has focus
	const focusOnce = (node: HTMLElement) => node.focus();

	// ---- display helpers ---------------------------------------------------------

	const thumbOf = (id: string) => {
		const e = index.get(id);
		return e?.table?.imgUrl || e?.game?.imgUrl || Placeholder;
	};

	// best "read more" link for an entry: its table's source page, else the
	// game's IPDB page
	const entryUrl = (id: string) => {
		const e = index.get(id);
		if (!e) return '';
		return getUrl(e.table?.urls) || e.game.ipdbUrl || '';
	};

	// larger thumbnail on hover — fixed positioning so the horizontally
	// scrolling tier columns don't clip it
	const PREVIEW_W = 190;
	const PREVIEW_H = 260;
	// comparison dialog previews: a lot bigger, clamped to the viewport
	const BIG_PREVIEW_W = 480;
	const BIG_PREVIEW_H = 640;
	let preview: { src: string; style: string; w: number; h: number } | undefined;
	const showPreview = (e: MouseEvent, id: string, w = PREVIEW_W, h = PREVIEW_H) => {
		const fit = Math.min(1, (innerHeight - 16) / h, (innerWidth - 16) / w);
		const pw = Math.round(w * fit);
		const ph = Math.round(h * fit);
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		const left = r.right + pw + 12 > innerWidth ? Math.max(8, r.left - pw - 12) : r.right + 12;
		const top = Math.min(Math.max(r.top - 60, 8), innerHeight - ph - 8);
		preview = {
			src: thumbOf(id),
			style: `left:${left}px;top:${top}px`,
			w: pw,
			h: ph
		};
	};

	// ---- entry helpers ----------------------------------------------------------

	const entryName = (id: string) => {
		const e = index.get(id);
		if (!e) return '';
		return e.game.name + (e.table?.edition ? ` - ${e.table.edition}` : '');
	};
	const entrySub = (id: string) => {
		const e = index.get(id);
		if (!e) return '';
		return [
			[e.game.manufacturer, e.game.year].filter(Boolean).join(' '),
			e.game.type,
			e.table?.authors?.[0] ?? e.game.designers?.[0]
		]
			.filter(Boolean)
			.join(' · ');
	};
	const openEntry = (gameId: string, tableId: string) => {
		if (!gameId) return;
		goto(
			`/curated?${new URLSearchParams({ game: gameId, fileId: tableId, list: listId }).toString()}`
		);
	};

	// ---- export / import ---------------------------------------------------------

	let exportScope = 'all';
	const onExport = () => {
		const targets = exportScope === 'all' ? lists : list ? [list] : [];
		if (!targets.length) return;
		const rows = listsToRows(targets, index);
		const wb = utils.book_new();
		const ws = utils.json_to_sheet(rows, { header: csvHeaders(targets) });
		utils.book_append_sheet(wb, ws, 'lists');
		const base =
			exportScope === 'all'
				? 'my-lists'
				: (list?.name ?? 'list').replace(/[^a-z0-9 _-]/gi, '').trim() || 'list';
		writeFile(wb, `${base}.csv`, { bookType: 'csv' });
	};

	let fileInput: HTMLInputElement;
	const onImport = async (e: Event) => {
		const file = (e.target as HTMLInputElement).files?.[0];
		if (file) await importFile(file);
		if (fileInput) fileInput.value = '';
	};

	const importFile = async (file: File) => {
		if (!file.name.toLowerCase().endsWith('.csv')) {
			toast.trigger({
				message: 'Only .csv files can be imported.',
				background: 'variant-filled-error'
			});
			return;
		}
		try {
			const imp = await importListsCsv(file);
			if (!imp.lists.length) {
				toast.trigger({
					message: 'No tableId column rows found.',
					background: 'variant-filled-error'
				});
				return;
			}
			toast.trigger(importToastMessage(imp));
			selectList(imp.lists[0].id);
		} catch (err) {
			toast.trigger({ message: `Import failed: ${err}`, background: 'variant-filled-error' });
		}
	};

	// ---- drag & drop CSV import ----------------------------------------------------
	// Guarded on the "Files" drag type: the tier drag & drop uses HTML5 drags
	// with its own data types, and must stay untouched.
	let csvDrag = false;
	const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
	const onWindowDragEnter = (e: DragEvent) => {
		if (!isFileDrag(e)) return;
		e.preventDefault(); // required for drop to fire
		csvDrag = true;
	};
	const onWindowDragOver = (e: DragEvent) => {
		if (!isFileDrag(e)) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
	};
	const onWindowDragLeave = (e: DragEvent) => {
		// a null relatedTarget means the pointer left the window entirely
		if (isFileDrag(e) && !e.relatedTarget) csvDrag = false;
	};
	const onWindowDrop = async (e: DragEvent) => {
		if (!isFileDrag(e)) return;
		e.preventDefault();
		csvDrag = false;
		const file = e.dataTransfer?.files?.[0];
		if (file) await importFile(file);
	};
</script>

<svelte:head>
	<title>My Lists — VPS</title>
</svelte:head>

<svelte:window
	on:dragenter={onWindowDragEnter}
	on:dragover={onWindowDragOver}
	on:dragleave={onWindowDragLeave}
	on:drop={onWindowDrop}
/>

{#if csvDrag}
	<div
		class="fixed inset-0 z-[80] bg-black/70 flex items-center justify-center p-8 pointer-events-none"
	>
		<div
			class="card variant-filled-primary px-10 py-8 text-lg font-bold text-center border-4 border-dashed border-white/70"
		>
			⬇ Drop the CSV anywhere to import lists
		</div>
	</div>
{/if}

<div class="p-6 md:p-10 flex flex-col gap-6">
	<div class="flex flex-wrap items-center gap-3">
		<h2 class="h2 mr-2">My Lists</h2>
		{#if lists.length}
			<select
				class="select max-w-xs"
				value={listId}
				on:change={(e) => selectList(e.currentTarget.value)}
			>
				{#each lists as l (l.id)}
					<option value={l.id}>{l.name}</option>
				{/each}
			</select>
			<button class="btn btn-sm" on:click={onNewList}>New List</button>
		{/if}
		<div class="flex-1" />
		{#if lists.length}
			<select class="select w-36" bind:value={exportScope}>
				<option value="all">All lists</option>
				<option value="current">Current list</option>
			</select>
			<button class="btn btn-sm variant-filled-primary" on:click={onExport}>Export CSV</button>
			<button
				class="btn btn-sm"
				title="…or just drag a CSV file onto this page"
				on:click={() => fileInput.click()}>Import CSV</button
			>
			<input bind:this={fileInput} type="file" accept=".csv" class="hidden" on:change={onImport} />
		{/if}
	</div>

	{#if !lists.length}
		<div class="card p-8 flex flex-col gap-4 max-w-lg">
			<p>
				Build ranked lists of tables — a single favorites list, or S/A/B tiers. Drag to reorder,
				export to CSV to tinker in a spreadsheet, then import the edited file back (button above, or
				just drop the file anywhere on this page) to rebuild the lists.
			</p>
			<button class="btn variant-filled-primary w-fit" on:click={onNewList}
				>Create your first list</button
			>
		</div>
	{:else if !list}
		<p class="opacity-60">Pick a list above.</p>
	{:else}
		{@const l = list}
		<div class="flex flex-wrap items-center gap-3">
			<input
				class="input font-bold text-lg w-64"
				value={l.name}
				on:blur={(e) => onRenameList(e.currentTarget.value)}
				on:keydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
			/>
			<button class="btn btn-sm" on:click={onDuplicate}>Duplicate</button>
			<button class="btn btn-sm variant-ghost-error" on:click={onDelete}>Delete</button>
			<label
				class="flex items-center gap-2 text-sm cursor-pointer select-none ml-2"
				title="Hide other tables of a listed game in search; extras are dropped when dragging"
			>
				<input
					type="checkbox"
					class="checkbox"
					checked={!!l.onePerGame}
					on:change={onToggleOnePerGame}
				/>
				One table per game
			</label>
			<label
				class="flex items-center gap-2 text-sm cursor-pointer select-none ml-2"
				title="Show a score input per entry; scores sort their tier"
			>
				<input
					type="checkbox"
					class="checkbox"
					checked={!!l.showScores}
					on:change={onToggleScores}
				/>
				Scores
			</label>
			<label
				class="flex items-center gap-2 text-sm cursor-pointer select-none"
				title="Show a comment field per entry"
			>
				<input
					type="checkbox"
					class="checkbox"
					checked={!!l.showComments}
					on:change={onToggleComments}
				/>
				Comments
			</label>
		</div>

		<div class="flex gap-4 overflow-x-auto pb-4 items-start">
			{#each l.tiers as tier (tier.id)}
				<div class="card w-80 shrink-0 flex flex-col gap-2 p-3 min-h-[60vh]">
					<div class="flex items-center gap-2">
						<input
							class="input input-sm font-semibold flex-1"
							placeholder="List"
							value={tier.label}
							on:blur={(e) => TableLists.renameTier(l.id, tier.id, e.currentTarget.value)}
							on:keydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
						/>
						<button
							class="btn btn-sm btn-icon"
							title="Rank by comparison: settle this tier with head-to-head questions"
							disabled={(tierZone[tier.id] ?? EMPTY_ZONE).length < 2}
							on:click={() => startSort(tier.id)}>⚖</button
						>
						<span class="text-xs opacity-50">{(tierZone[tier.id] ?? EMPTY_ZONE).length}</span>
						{#if l.tiers.length > 1}
							<button
								class="btn btn-sm btn-icon"
								title="Delete tier (entries move to the first tier)"
								on:click={() => onDeleteTier(tier.id)}>✕</button
							>
						{/if}
					</div>
					<!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
					<div
						class="flex flex-col gap-1 flex-1 min-h-[6rem] rounded p-1 -m-1"
						role="list"
						data-zone={tier.id}
						use:dnd={{
							items: tierZone[tier.id] ?? EMPTY_ZONE,
							dropTargetStyle: DROP_TARGET_STYLE,
							centreDraggedOnCursor: true
						}}
						on:consider={onConsider}
						on:finalize={onFinalize}
					>
						{#each tierZone[tier.id] ?? EMPTY_ZONE as item, i (item.id)}
							{#if item.isDndShadowItem}
								<div
									class="p-2 rounded border-2 border-dashed border-primary-500 opacity-70 text-xs text-center"
								>
									Drop here
								</div>
							{:else}
								{@const entry = index.get(item.id)}
								{@const meta = l.entryMeta?.[item.id]}
								<div
									class="card variant-soft p-2 flex flex-col gap-1"
									role="listitem"
									data-id={item.id}
								>
									<div class="flex items-center gap-2">
										<span class="text-xs opacity-50 w-5 shrink-0">{i + 1}</span>
										{#if entry}
											<img
												src={thumbOf(item.id)}
												alt=""
												class="w-8 h-11 object-cover rounded shrink-0 bg-surface-200 dark:bg-surface-700"
												loading="lazy"
												referrerpolicy="no-referrer"
												on:mouseenter={(e) => showPreview(e, item.id)}
												on:mouseleave={() => (preview = undefined)}
											/>
										{:else}
											<div
												class="w-8 h-11 rounded shrink-0 bg-surface-200 dark:bg-surface-700"
												class:animate-pulse={!dbReady}
											/>
										{/if}
										<div class="flex-1 min-w-0">
											{#if entry}
												<button
													class="text-sm font-semibold truncate block text-left hover:text-primary-500"
													on:click={() => openEntry(entry.game.id, item.id)}
												>
													{entryName(item.id)}
												</button>
												<span class="text-xs opacity-60 block truncate">{entrySub(item.id)}</span>
											{:else if dbReady}
												<span class="text-sm italic opacity-50 truncate block">Unknown table</span>
												<span class="text-xs opacity-40 block truncate">{item.id}</span>
											{:else}
												<span class="text-sm opacity-40 truncate block animate-pulse"
													>Loading database…</span
												>
											{/if}
										</div>
										{#if l.showScores}
											<input
												class="input input-sm w-16 shrink-0"
												type="number"
												step="any"
												placeholder="—"
												title="Score — the tier re-sorts, highest first"
												value={meta?.score ?? ''}
												on:change={(e) => onScoreChange(tier.id, item.id, e)}
												on:keydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
											/>
										{/if}
										<button
											class="btn btn-sm btn-icon shrink-0"
											title="Remove from list"
											on:click={() => {
												TableLists.removeTable(l.id, item.id);
												syncTiers();
												refreshAfterMutation();
											}}>✕</button
										>
									</div>
									{#if l.showComments}
										<input
											class="input input-sm w-full text-xs"
											placeholder="comment…"
											value={meta?.comment ?? ''}
											on:change={(e) => onCommentChange(item.id, e)}
											on:keydown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
										/>
									{/if}
								</div>
							{/if}
						{:else}
							<p class="text-xs opacity-40 p-2 text-center m-auto">Drag tables here</p>
						{/each}
					</div>
				</div>
			{/each}
			<button class="btn btn-sm shrink-0 h-fit" on:click={onAddTier}>+ Tier</button>

			<!-- search: a plain column (no card) alongside the tiers, so the
			     results sit right next to the drop targets -->
			<div class="w-80 shrink-0 flex flex-col gap-2 min-h-[60vh]">
				<input class="input" type="search" placeholder="Search all tables…" bind:value={query} />
				{#if l.tiers.length > 1}
					<div class="flex flex-wrap items-center gap-1 text-sm">
						<span class="opacity-60">Add to:</span>
						{#each l.tiers as t (t.id)}
							<button
								class="chip"
								class:variant-filled-primary={(addTierId ?? l.tiers[0].id) === t.id}
								on:click={() => {
									addTierId = t.id;
								}}
							>
								{t.label || 'List'}
							</button>
						{/each}
					</div>
				{/if}
				{#if debouncedQuery.trim() && !results.length}
					<p class="text-xs opacity-60">No matches (tables in this list are hidden).</p>
				{:else if results.length}
					<p class="text-xs opacity-50">
						Drag into a column, or <span class="font-bold">+ Add</span>.{#if hitCap}
							Showing the first {MAX_RESULTS} — narrow your search for more.
						{/if}
					</p>
					<div
						class="flex flex-col gap-1 flex-1 rounded p-1 -m-1 max-h-[65vh] overflow-y-auto"
						data-zone="results"
						use:dnd={{
							items: resultsZone,
							dropTargetStyle: DROP_TARGET_STYLE,
							centreDraggedOnCursor: true
						}}
						on:consider={onConsider}
						on:finalize={onFinalize}
					>
						{#each resultsZone as item (item.id)}
							{#if item.isDndShadowItem}
								<div
									class="p-2 rounded border-2 border-dashed border-primary-500 opacity-70 text-xs text-center"
								>
									Drop here
								</div>
							{:else}
								<div class="flex items-center gap-2 card variant-glass p-2" data-id={item.id}>
									<img
										src={thumbOf(item.id)}
										alt=""
										class="w-8 h-11 object-cover rounded shrink-0 bg-surface-200 dark:bg-surface-700"
										loading="lazy"
										referrerpolicy="no-referrer"
										on:mouseenter={(e) => showPreview(e, item.id)}
										on:mouseleave={() => (preview = undefined)}
									/>
									<div class="flex-1 min-w-0">
										<span class="text-sm font-semibold truncate block">{entryName(item.id)}</span>
										<span class="text-xs opacity-60 block truncate">{entrySub(item.id)}</span>
									</div>
									<button class="btn btn-sm shrink-0" on:click={() => onAddResult(item.id)}>
										+ Add
									</button>
								</div>
							{/if}
						{/each}
					</div>
				{:else}
					<p class="text-xs opacity-40 p-2 text-center">
						Type to search all tables. Tables already in this list are hidden.
					</p>
				{/if}
			</div>
		</div>
	{/if}
</div>

{#if sortSession}
	{@const s = sortSession}
	<!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
	<div
		class="fixed inset-0 z-[60] bg-black/60 flex items-center justify-center p-4"
		role="dialog"
		aria-modal="true"
		tabindex="-1"
		use:focusOnce
		on:keydown={(e) => {
			if (e.key === 'Escape') cancelSort();
			else if (e.key === 'ArrowLeft') answerSort('left');
			else if (e.key === 'ArrowRight') answerSort('right');
			else if (e.key === ' ') {
				e.preventDefault();
				answerSort('unknown');
			}
		}}
	>
		<div
			class="card variant-glass p-6 flex flex-col gap-4 w-[min(94vw,900px)] max-h-[92vh] overflow-y-auto"
		>
			<div class="flex items-center gap-3">
				<h4 class="flex-1 truncate">Sort “{s.label}” by comparison</h4>
				<button class="btn btn-sm btn-icon" title="Close" on:click={cancelSort}>✕</button>
			</div>
			<p class="text-sm opacity-70">
				Which table ranks higher? Each verdict also settles every pair it implies, so the uncertain
				count can drop fast — and a pair already ordered (by score or by your earlier answers) is
				never asked. <span class="font-semibold">Not sure</span> rules the pair out without ordering
				it.
			</p>
			<div>
				<div class="flex justify-between text-xs opacity-70 mb-1">
					<span>{s.resolved} of {s.total} pairs settled</span>
					<span
						>{s.total - s.resolved === 0
							? 'complete'
							: `${s.total - s.resolved} uncertain left`}</span
					>
				</div>
				<div class="h-2 rounded-full bg-surface-300 dark:bg-surface-700">
					<div
						class="h-2 rounded-full bg-primary-500 transition-all"
						style="width:{s.total ? Math.round((s.resolved / s.total) * 100) : 100}%"
					/>
				</div>
			</div>
			{#if s.pair}
				{@const left = s.pair[0]}
				{@const right = s.pair[1]}
				<div class="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] gap-3 items-stretch">
					{#each [left, right] as id (id)}
						{#if id === right && left !== right}
							<div class="self-center justify-self-center text-xl opacity-50 font-bold">vs</div>
						{/if}
						{@const e = index.get(id)}
						<div class="card variant-soft p-3 flex flex-col items-center gap-2 text-center">
							<img
								src={thumbOf(id)}
								alt=""
								class="w-56 max-w-full h-80 object-cover rounded bg-surface-200 dark:bg-surface-700 cursor-zoom-in"
								referrerpolicy="no-referrer"
								on:mouseenter={(e) => showPreview(e, id, BIG_PREVIEW_W, BIG_PREVIEW_H)}
								on:mouseleave={() => (preview = undefined)}
							/>
							{#if e}
								{#if entryUrl(id)}
									<a
										href={entryUrl(id)}
										target="_blank"
										rel="noreferrer noopener"
										title="Open source page in a new window"
										class="text-lg font-semibold leading-tight hover:text-primary-500 hover:underline"
										>{entryName(id)}</a
									>
								{:else}
									<span class="text-lg font-semibold leading-tight">{entryName(id)}</span>
								{/if}
								<span class="text-sm opacity-60">{entrySub(id)}</span>
							{:else}
								<span class="text-sm italic opacity-50">Unknown table</span>
								<span class="text-xs opacity-40">{id}</span>
							{/if}
							{#if list?.entryMeta?.[id]?.score !== undefined}
								<span class="chip chip-sm variant-filled-primary"
									>{list?.entryMeta?.[id]?.score}</span
								>
							{/if}
						</div>
					{/each}
				</div>
				<div class="flex flex-wrap items-center justify-center gap-3">
					<button class="btn variant-filled-primary" on:click={() => answerSort('left')}>
						◀ Left ranks higher
					</button>
					<button class="btn" on:click={() => answerSort('unknown')}>🤷 Not sure</button>
					<button class="btn variant-filled-primary" on:click={() => answerSort('right')}>
						Right ranks higher ▶
					</button>
				</div>
				<p class="text-xs opacity-50 text-center">
					Shortcuts: ← / → to rank, space = not sure, Esc to close.
				</p>
			{:else}
				<p class="text-sm">Nothing left to decide — every pair is ordered or ruled out.</p>
			{/if}
			<div>
				<p class="text-xs opacity-60 mb-1">
					Current ranking
					{#if s.total - s.resolved > 0}
						— undecided pairs keep their current relative order
					{/if}
				</p>
				<ol class="flex flex-col gap-1 max-h-44 overflow-y-auto">
					{#each s.order as id, i (id)}
						<li class="flex items-center gap-2 text-sm">
							<span class="text-xs opacity-50 w-5 shrink-0">{i + 1}</span>
							<img
								src={thumbOf(id)}
								alt=""
								class="w-6 h-8 object-cover rounded shrink-0 bg-surface-200 dark:bg-surface-700"
								referrerpolicy="no-referrer"
							/>
							<span class="truncate flex-1">{entryName(id) || id}</span>
							{#if list?.entryMeta?.[id]?.score !== undefined}
								<span class="text-xs opacity-60">{list?.entryMeta?.[id]?.score}</span>
							{/if}
						</li>
					{/each}
				</ol>
			</div>
			<div class="flex justify-end gap-2">
				<button class="btn btn-sm variant-ghost-error" on:click={cancelSort}>Cancel</button>
				<button class="btn btn-sm variant-filled-primary" on:click={applySort}>
					Apply &amp; finish
				</button>
			</div>
		</div>
	</div>
{/if}

{#if preview}
	<img
		src={preview.src}
		alt=""
		class="fixed z-[70] rounded-lg shadow-2xl border-2 border-primary-500 pointer-events-none bg-surface-200 dark:bg-surface-700"
		style="{preview.style};width:{preview.w}px;height:{preview.h}px;object-fit:cover"
		referrerpolicy="no-referrer"
	/>
{/if}

<style>
	:global(.svelte-dnd-anim) {
		outline: 2px dashed var(--color-primary-500-token);
		outline-offset: 2px;
	}
</style>
