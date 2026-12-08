<script lang="ts">
	import { page } from '$app/stores';
	import { getToastStore } from '@skeletonlabs/skeleton';
	import { importListsCsv, importToastMessage } from '$lib/helper/importListsCsv';

	// App-wide "drop a CSV anywhere" import: mounted in the root layout so a
	// list export can be imported from the home page or any search result
	// view, not just /curated.
	const toast = getToastStore();

	let csvDrag = false;
	// /curated runs its own richer drop-import (it also selects the imported
	// list), so stand down there — otherwise both would import the drop.
	$: enabled = !$page.url.pathname.startsWith('/curated');
	$: if (!enabled) csvDrag = false;

	// Guarded on the "Files" drag type: page-level drag & drop (tiers) uses
	// HTML5 drags with its own data types and must stay untouched.
	const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
	const onWindowDragEnter = (e: DragEvent) => {
		if (!enabled || !isFileDrag(e)) return;
		e.preventDefault(); // required for drop to fire
		csvDrag = true;
	};
	const onWindowDragOver = (e: DragEvent) => {
		if (!enabled || !isFileDrag(e)) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
	};
	const onWindowDragLeave = (e: DragEvent) => {
		// a null relatedTarget means the pointer left the window entirely
		if (isFileDrag(e) && !e.relatedTarget) csvDrag = false;
	};
	const onWindowDrop = async (e: DragEvent) => {
		if (!enabled || !isFileDrag(e)) return;
		e.preventDefault();
		csvDrag = false;
		const file = e.dataTransfer?.files?.[0];
		if (!file) return;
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
			toast.trigger(importToastMessage(imp, ' — open them under “My Lists”'));
		} catch (err) {
			toast.trigger({ message: `Import failed: ${err}`, background: 'variant-filled-error' });
		}
	};
</script>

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
			⬇ Drop the CSV anywhere to import it into My Lists
		</div>
	</div>
{/if}
