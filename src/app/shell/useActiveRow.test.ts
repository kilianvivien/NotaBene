import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useActiveRow } from './useActiveRow';

describe('useActiveRow', () => {
  const open = (keys: string[]) =>
    renderHook((rows: string[]) => useActiveRow(rows), { initialProps: keys });

  it('follows the row the student moved to when others arrive above it', () => {
    const { result, rerender } = open(['note-a', 'task-b', 'action-c']);
    act(() => result.current[1](2));
    rerender(['note-a', 'task-b', 'note-x', 'note-y', 'action-c']);
    expect(result.current[0]).toBe(4);
  });

  it('stays on the best result until they move', () => {
    const { result, rerender } = open(['action-c']);
    rerender(['note-a', 'action-c']);
    expect(result.current[0]).toBe(0);
  });

  it('falls back to the last row when its own is gone', () => {
    const { result, rerender } = open(['a', 'b', 'c']);
    act(() => result.current[1](2));
    rerender(['a', 'b']);
    expect(result.current[0]).toBe(1);
    rerender([]);
    expect(result.current[0]).toBe(0);
  });
});
