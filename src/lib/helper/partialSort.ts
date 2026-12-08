/**
 * Pairwise-comparison ranking that builds a PARTIAL order, so the user may
 * declare any pair incomparable ("not sure") and nothing forces a total order.
 *
 * Invariants:
 * - A pair whose relative order is derivable (from prior constraints or from
 *   earlier answers via transitive closure) is never asked — so an answer can
 *   never contradict transitivity. Contradictory answers are refused anyway.
 * - "unknown" marks the pair incomparable: it is resolved (never re-asked)
 *   but adds no ordering.
 *
 * n is a tier's size (tens at most), so the O(n^3) Floyd–Warshall closure
 * recomputed per answer is plenty fast.
 */

export type Verdict = 'left' | 'right' | 'unknown';

/** transitive closure of an n×n adjacency matrix (Floyd–Warshall, Warshall variant) */
const transitiveClosure = (m: Uint8Array, n: number): Uint8Array => {
	const c = new Uint8Array(m);
	for (let k = 0; k < n; k++)
		for (let i = 0; i < n; i++)
			if (i !== k && c[i * n + k]) for (let j = 0; j < n; j++) if (c[k * n + j]) c[i * n + j] = 1;
	return c;
};

export interface ComparisonSort {
	/** next pair to ask (never one whose outcome is already known), or done */
	ask(): [string, string] | undefined;
	/** record the user's verdict; false if it would contradict what is known */
	answer(left: string, right: string, verdict: Verdict): boolean;
	/** pairs neither ordered nor declared incomparable yet */
	remaining(): number;
	/** all pairs (progress denominator) */
	total(): number;
	/** current tentative ranking: topological order, ties keep start order */
	order(): string[];
}

export const createComparisonSort = (
	ids: string[],
	/** optional known constraint, e.g. higher score ranks above lower */
	priorAbove?: (above: string, below: string) => boolean
): ComparisonSort => {
	const items = [...new Set(ids)];
	const n = items.length;
	const at = new Map(items.map((id, i) => [id, i]));
	const adj = new Uint8Array(n * n); // adj[a*n+b]: a directly known above b
	const incomparable = new Set<number>(); // unordered pair keys i*n+j, i<j
	const pairKey = (i: number, j: number) => (i < j ? i * n + j : j * n + i);

	let closure: Uint8Array | null = null;
	const above = (i: number, j: number) => {
		if (!closure) closure = transitiveClosure(adj, n);
		return closure[i * n + j] === 1;
	};
	const known = (i: number, j: number) =>
		i === j || above(i, j) || above(j, i) || incomparable.has(pairKey(i, j));

	if (priorAbove)
		for (let i = 0; i < n; i++)
			for (let j = 0; j < n; j++) if (i !== j && priorAbove(items[i], items[j])) adj[i * n + j] = 1;

	// Kahn's algorithm with ties broken by the original index: an item goes
	// as high as its known constraints allow, keeping the pre-session order
	// among mutually-unconstrained items (stable).
	const order = (): string[] => {
		const left = new Set(items.map((_, i) => i));
		const out: string[] = [];
		while (left.size) {
			let pick = -1;
			for (const i of left) {
				let blocked = false;
				for (const j of left)
					if (i !== j && above(j, i)) {
						blocked = true;
						break;
					}
				if (!blocked) {
					pick = i;
					break;
				}
			}
			if (pick === -1) pick = [...left][0]; // unreachable while the graph stays acyclic
			left.delete(pick);
			out.push(items[pick]);
		}
		return out;
	};

	const remaining = () => {
		let r = 0;
		for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (!known(i, j)) r++;
		return r;
	};

	// Prefer pairs adjacent in the current tentative ranking, widening the
	// gap only when no adjacent pair is uncertain: questions stay local,
	// and each ordered answer transitivity-prunes many pairs at once.
	const ask = (): [string, string] | undefined => {
		const lin = order();
		for (let d = 1; d < n; d++)
			for (let k = 0; k + d < n; k++) {
				const i = at.get(lin[k]) as number;
				const j = at.get(lin[k + d]) as number;
				if (!known(i, j)) return [items[i], items[j]];
			}
		return undefined;
	};

	const answer = (leftId: string, rightId: string, verdict: Verdict): boolean => {
		const i = at.get(leftId);
		const j = at.get(rightId);
		if (i === undefined || j === undefined) return false;
		if (verdict === 'unknown') {
			if (above(i, j) || above(j, i)) return false;
			incomparable.add(pairKey(i, j));
			return true;
		}
		const [a, b] = verdict === 'left' ? [i, j] : [j, i];
		if (above(b, a)) return false; // would cycle — contradicts known order
		adj[a * n + b] = 1;
		closure = null;
		return true;
	};

	return { ask, answer, remaining, total: () => (n * (n - 1)) / 2, order };
};
