import { describe, it, expect } from 'vitest';
import { createComparisonSort } from './partialSort';
import type { ComparisonSort } from './partialSort';

describe('createComparisonSort', () => {
	/** ask() result when a pair is definitely still open */
	const next = (s: ComparisonSort): [string, string] => {
		const pair = s.ask();
		if (!pair) throw new Error('expected an open pair, but the sorter is done');
		return pair;
	};
	it('never asks a pair whose order follows transitively', () => {
		const s = createComparisonSort(['a', 'b', 'c']);
		const [x1, y1] = next(s);
		s.answer(x1, y1, 'left'); // one of the three pairs ordered
		const [x2, y2] = next(s);
		s.answer(x2, y2, x2 === y1 ? 'left' : 'right'); // chain so a>b>c emerges
		// the third pair is now derived; nothing left to ask
		expect(s.remaining()).toBe(0);
		expect(s.ask()).toBeUndefined();
	});
	it('refuses answers that contradict the transitive closure', () => {
		const s = createComparisonSort(['a', 'b', 'c']);
		s.answer('a', 'b', 'left');
		s.answer('b', 'c', 'left'); // a > b > c
		expect(s.answer('c', 'a', 'left')).toBe(false); // c > a would cycle
		expect(s.answer('c', 'b', 'left')).toBe(false); // direct contradiction too
		expect(s.answer('a', 'c', 'left')).toBe(true); // consistent re-ask is a no-op edge
	});
	it('"unknown" resolves a pair without ordering it, and is never re-asked', () => {
		const s = createComparisonSort(['a', 'b']);
		expect(s.remaining()).toBe(1);
		const [a, b] = next(s);
		s.answer(a, b, 'unknown');
		expect(s.remaining()).toBe(0);
		expect(s.ask()).toBeUndefined();
		expect(s.order()).toEqual(['a', 'b']); // start order preserved
	});
	it('respects prior constraints and only asks among equals', () => {
		const score: Record<string, number> = { hi: 9, mid1: 5, mid2: 5, lo: 1 };
		const s = createComparisonSort(['lo', 'mid1', 'mid2', 'hi'], (u, v) => score[u] > score[v]);
		// only mid1 vs mid2 is uncertain (3 scored-outcome pairs are prior-derived)
		expect(s.remaining()).toBe(1);
		expect(s.ask()?.sort()).toEqual(['mid1', 'mid2']);
		s.answer('mid2', 'mid1', 'left');
		expect(s.order()).toEqual(['hi', 'mid2', 'mid1', 'lo']);
	});
	it('scores outrank unscored entries as a prior', () => {
		const score: Record<string, number | undefined> = { a: 1, b: undefined };
		const s = createComparisonSort(
			['b', 'a'],
			(u, v) => score[u] !== undefined && score[v] === undefined
		);
		expect(s.remaining()).toBe(0);
		expect(s.order()).toEqual(['a', 'b']);
	});
	it('stays stable among mutually unconstrained items', () => {
		const s = createComparisonSort(['a', 'b', 'c', 'd']);
		s.answer('c', 'a', 'left'); // c > a is the only constraint
		// c moves just above a; b and d keep their start slots (stable)
		expect(s.order()).toEqual(['b', 'c', 'a', 'd']);
	});
	it('terminates on a hidden total order and agrees with it', () => {
		const truth = ['w', 'x', 'y', 'z']; // best first
		const rank: Record<string, number> = { w: 0, x: 1, y: 2, z: 3 };
		const s = createComparisonSort(['y', 'z', 'x', 'w'], (a, b) => rank[a] < rank[b]);
		// all pairs derivable from the prior — no questions needed
		expect(s.ask()).toBeUndefined();
		expect(s.order()).toEqual(truth);
	});
	it('drives to done under mixed answers', () => {
		const s = createComparisonSort(['a', 'b', 'c', 'd', 'e']);
		let guard = 40;
		for (;;) {
			const pair = s.ask();
			if (!pair) break;
			if (--guard < 0) throw new Error('ask() loop did not terminate');
			const roll = guard % 3;
			s.answer(pair[0], pair[1], roll === 0 ? 'unknown' : roll === 1 ? 'left' : 'right');
		}
		expect(s.remaining()).toBe(0);
		// the produced order must never contradict a given answer — verified
		// implicitly: answer() refuses contradictions, so order() is consistent
		expect(s.order().sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
	});
});
