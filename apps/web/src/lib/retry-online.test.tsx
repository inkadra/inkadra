// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useRetryOnline } from './retry-online.ts';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

let tries = -1;
function View({ missing, reachable }: { missing: boolean; reachable: boolean }) {
  tries = useRetryOnline(missing, reachable);
  return null;
}

it('tries again when the network or the server is back, once each time', async () => {
  const root = createRoot(document.createElement('div'));
  const render = (missing: boolean, reachable: boolean) =>
    act(async () => root.render(<View missing={missing} reachable={reachable} />));
  const online = () => act(async () => void window.dispatchEvent(new Event('online')));
  await render(true, false);
  expect(tries).toBe(0);
  await online();
  expect(tries).toBe(1);
  await render(true, true);
  expect(tries).toBe(2);
  // Failing again changes nothing here: no loop.
  await render(true, true);
  expect(tries).toBe(2);
  await render(true, false);
  await render(true, true);
  expect(tries).toBe(3);
  await render(false, false);
  await online();
  expect(tries).toBe(3);
  await act(async () => root.unmount());
});
