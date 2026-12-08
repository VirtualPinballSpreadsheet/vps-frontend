import { describe, it, expect } from 'vitest';
import { sortIdsByScore } from './tableListUtils';

describe('sortIdsByScore', () => {
	it('sorts by score descending', () => {
		const scores: Record<string, number> = { a: 5, b: 9.5, c: 7 };
		expect(sortIdsByScore(['a', 'b', 'c'], (id) => scores[id])).toEqual(['b', 'c', 'a']);
	});
	it('keeps unscored entries in order at the end', () => {
		const scores: Record<string, number> = { b: 1 };
		expect(sortIdsByScore(['a', 'b', 'c', 'd'], (id) => scores[id])).toEqual(['b', 'a', 'c', 'd']);
	});
	it('is stable for equal scores', () => {
		const scores: Record<string, number> = { a: 5, b: 5, c: 5 };
		expect(sortIdsByScore(['c', 'a', 'b'], (id) => scores[id])).toEqual(['c', 'a', 'b']);
	});
	it('leaves the input array untouched', () => {
		const ids = ['x', 'y'];
		sortIdsByScore(ids, (id) => (id === 'y' ? 1 : undefined));
		expect(ids).toEqual(['x', 'y']);
	});
});
