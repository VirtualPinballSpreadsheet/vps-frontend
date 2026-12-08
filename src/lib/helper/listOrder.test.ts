import { describe, it, expect } from 'vitest';
import { applyListOrder, buildListOrder } from './listOrder';
import { EmptyFile, EmptyGame } from '$lib/types/VPin';
import type { Game, TableFile } from '$lib/types/VPin';
import type { TableList } from '$lib/types/TableList';

const game = (id: string, tables: string[]): Game => ({
	...EmptyGame,
	id,
	name: id,
	tableFiles: tables.map((t): TableFile => ({ ...EmptyFile, tableFormat: 'VPX', id: t }))
});

const list = (tiers: string[][]): TableList => ({
	id: 'l1',
	name: 'My List',
	createdAt: 0,
	tiers: tiers.map((tableIds, i) => ({ id: `t${i}`, label: `Tier ${i}`, tableIds }))
});

describe('buildListOrder', () => {
	it('maps list tables to their games in flat tier order', () => {
		const games = [game('g1', ['tb', 'ta']), game('g2', ['tc']), game('g3', [])];
		const order = buildListOrder(list([['tc', 'ta'], ['tb']]), games);
		// tier order first; g3 absent (no listed table)
		expect([...order]).toEqual([
			['g2', 0],
			['g1', 1]
		]);
	});
	it('keeps the first (highest) position when a game has several tables listed', () => {
		const games = [game('g1', ['ta', 'tb']), game('g2', ['tc'])];
		const order = buildListOrder(list([['tc'], ['tb', 'ta']]), games);
		expect(order.get('g1')).toBe(1); // ta in tier 2 — but tb... first hit wins
		expect(order.get('g2')).toBe(0);
		expect(order.size).toBe(2);
	});
	it('ignores table ids that no longer exist in the db', () => {
		const order = buildListOrder(list([['ghost', 'ta']]), [game('g1', ['ta'])]);
		expect([...order]).toEqual([['g1', 0]]);
	});
	it('keys by table id for the Tables mode (one entry per listed table)', () => {
		const games = [game('g1', ['ta', 'tb']), game('g2', ['tc'])];
		// a game's other, unlisted table (none here) would NOT be included
		const order = buildListOrder(list([['tc', 'tb'], ['ta']]), games, 'tableId');
		expect([...order]).toEqual([
			['tc', 0],
			['tb', 1],
			['ta', 2]
		]);
	});
	it('skips ghost entries in tableId mode too', () => {
		const order = buildListOrder(list([['ghost', 'ta']]), [game('g1', ['ta'])], 'tableId');
		expect([...order]).toEqual([['ta', 0]]);
	});
});

describe('applyListOrder', () => {
	it('filters to listed games and orders by position', () => {
		const order = new Map([
			['gB', 0],
			['gA', 1]
		]);
		const items = [{ id: 'gA' }, { id: 'gC' }, { id: 'gB' }];
		expect(applyListOrder(items, order, (i) => i.id).map((i) => i.id)).toEqual(['gB', 'gA']);
	});
	it('works for file entries keyed by their game', () => {
		const order = new Map([
			['g1', 1],
			['g2', 0]
		]);
		const files = [
			{ id: 'f1', game: { id: 'g1' } },
			{ id: 'f2', game: { id: 'g2' } },
			{ id: 'f3', game: { id: 'gX' } }
		];
		expect(applyListOrder(files, order, (f) => f.game.id).map((f) => f.id)).toEqual(['f2', 'f1']);
	});
});
