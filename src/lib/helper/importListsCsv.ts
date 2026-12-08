import { get } from 'svelte/store';
import { read, utils } from 'xlsx';
import { TableLists } from '$lib/stores/TableListStore';
import { rowsToTables, unmatchedIds } from './tableListCsv';
import type { TableList } from '$lib/types/TableList';

// One import pipeline shared by the /curated page's file picker + drop and
// the app-wide CSV drop (CsvDropImport). Reads the file, rebuilds the lists
// and adds them as NEW lists. Throws on unreadable files; `lists` is empty
// when the file holds no usable tableId rows.

export interface ListsImport {
	lists: TableList[];
	rows: number;
	skipped: number; // rows without a tableId
	unmatched: number; // ids not in the DB (kept as placeholders)
}

export const importListsCsv = async (file: File): Promise<ListsImport> => {
	const wb = read(await file.text(), { type: 'string' });
	const sheet = wb.Sheets[wb.SheetNames[0]];
	const raw = sheet
		? (utils.sheet_to_json(sheet, { defval: '' }) as Record<string, unknown>[])
		: [];
	const { lists: parsed, rows, skipped } = rowsToTables(raw);
	if (!parsed.length) return { lists: [], rows: 0, skipped, unmatched: 0 };
	parsed.forEach((l) =>
		TableLists.addList(l.name, l.tiers, {
			onePerGame: l.onePerGame,
			showScores: l.showScores,
			showComments: l.showComments,
			entryMeta: l.entryMeta
		})
	);
	const unmatched = unmatchedIds(parsed, get(TableLists.tableIndex)).length;
	return { lists: parsed, rows, skipped, unmatched };
};

// The toast payload summarizing a finished import.
export const importToastMessage = (
	imp: ListsImport,
	suffix = ''
): { message: string; background: string } => ({
	message: `Imported ${imp.lists.length} list(s), ${imp.rows} entries${
		imp.unmatched ? ` — ${imp.unmatched} id(s) not in the DB (kept as placeholders)` : ''
	}${imp.skipped ? `, ${imp.skipped} row(s) skipped` : ''}${suffix}.`,
	background: imp.unmatched ? 'variant-filled-warning' : 'variant-filled-success'
});
