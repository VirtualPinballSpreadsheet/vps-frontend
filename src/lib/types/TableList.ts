/**
 * User-curated lists of table files ("My Lists").
 *
 * A plain list is a TableList with exactly one Tier whose label is ''.
 * Entries reference TableFile ids; the DB is the source of truth for
 * everything else. Order inside a tier is the user's rank.
 */

export interface TableListTier {
	id: string;
	label: string; // 'S', 'A', … or '' for a plain list
	tableIds: string[]; // ordered: index 0 = rank 1
}

/** optional per-entry data, keyed by tableId (unique within a list) */
export interface TableListEntryMeta {
	score?: number;
	comment?: string;
}

export interface TableList {
	id: string;
	name: string;
	createdAt: number;
	tiers: TableListTier[];
	/** keep at most one table per game (pick the best table of each game) */
	onePerGame?: boolean;
	/** show a numeric score input per entry; entering a value re-sorts its tier */
	showScores?: boolean;
	/** show a free-text comment input per entry */
	showComments?: boolean;
	entryMeta?: Record<string, TableListEntryMeta>;
}
