import type { EditorSelection } from '@codemirror/state';

export function checkSelectionAndRangeOverlap(selection: EditorSelection, from: number, to: number): boolean {
	return selection.ranges.some(range => range.from <= to && from <= range.to);
}
