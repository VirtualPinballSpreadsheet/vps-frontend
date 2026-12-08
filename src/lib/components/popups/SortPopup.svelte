<script>
	import { Search } from '$lib/stores/SearchStore';
	import { TableLists } from '$lib/stores/TableListStore';
	const { sortBy, isSearchActive, listSort } = Search;
	const { listsStore } = TableLists;

	import { sortOptions } from '$lib/types/Filter';

	/** @param {string} id */
	const listActive = (id) => $sortBy === 'list' && $listSort === id;
</script>

<div class="card 8 shadow-xl popup" data-popup="popupSort">
	<div class="p-4">
		{#each sortOptions as sort}
			{#if sort.sortBy == 'search' && !$isSearchActive}
				<!-- no option for search sort -->
			{:else}
				<label class="flex items-center space-x-2">
					<input
						class="hidden"
						type="radio"
						name="sortBy"
						value={sort.sortBy}
						bind:group={$sortBy}
					/>
					<p class:sort-active={$sortBy == sort.sortBy}>{sort.name}</p>
				</label>
			{/if}
		{/each}
		{#if $listsStore?.length}
			<div class="divider mt-2 mb-1 text-xs font-bold uppercase opacity-60">My Lists</div>
			{#each $listsStore as list (list.id)}
				<label class="flex items-center space-x-2">
					<input
						class="hidden"
						type="radio"
						name="sortBy"
						checked={listActive(list.id)}
						on:change={() => Search.selectListSort(list.id)}
					/>
					<p
						class:sort-active={listActive(list.id)}
						title="Only tables from this list, in its order"
					>
						{list.name}
					</p>
				</label>
			{/each}
		{/if}
	</div>
</div>

<style>
	.sort-active {
		font-weight: bolder;
	}
</style>
