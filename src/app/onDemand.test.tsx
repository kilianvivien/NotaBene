import { act, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { loadable } from './onDemand';

it('shows a component as soon as its code is there, and loads it once', async () => {
  let arrive!: (component: () => React.JSX.Element) => void;
  const load = vi.fn(
    () => new Promise<() => React.JSX.Element>((resolve) => (arrive = resolve)),
  );
  const Shown = loadable(load);
  const first = render(<Shown />);
  expect(screen.queryByText('Graph')).toBeNull();
  // No timers: React's `lazy` would hold this back for 300 ms.
  await act(async () => arrive(() => <p>Graph</p>));
  expect(screen.getByText('Graph')).toBeTruthy();
  first.unmount();
  render(<Shown />);
  expect(screen.getByText('Graph')).toBeTruthy();
  expect(load).toHaveBeenCalledOnce();
});
