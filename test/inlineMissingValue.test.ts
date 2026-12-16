import { expect, it } from 'vitest';
import { ListModel } from '../src/inlineList';

it('skips missing values when switching to a single field', () => {
	const model = new ListModel([
		{ id: 'a', name: 'A', subtitle: '', fieldEmpty: true },
		{ id: 'b', name: 'B', subtitle: '', fillCount: 0 },
	]);
	expect(model.choosable).toBe(1);
	model.scope = 'field';
	expect(model.choosable).toBe(0);
	expect(model.key('Enter', false)).toBeNull();
	model.scope = 'all';
	expect(model.activeRow?.row.id).toBe('a');
});
