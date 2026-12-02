// @vitest-environment happy-dom

import { CALENDAR_CALL_WRAP_CAPABILITY } from '@inkadra/shared';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api, RequestError } from '../lib/api.ts';
import type { SessionState } from '../lib/session.tsx';
import { SessionContext } from '../lib/session-context.ts';
import { CalendarSettings } from './CalendarSettings.tsx';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const modules = vi.hoisted(() => ({ off: [] as string[] }));
vi.mock('../lib/modules.ts', async () => {
  const { offered } = await import('@inkadra/shared');
  return {
    useModules: () => ({
      offers: (part: 'calendar', name: string) => offered(modules.off, part, name),
    }),
  };
});
const preferences = vi.hoisted(() => ({
  calendarCallWrap: true,
  update: vi.fn((_patch: Record<string, unknown>) => Promise.resolve()),
}));
vi.mock('../lib/preferences.ts', () => ({
  usePreferences: () => ({ calendarCallWrap: preferences.calendarCallWrap }),
  updatePreferences: (patch: Record<string, unknown>) => preferences.update(patch),
}));
afterEach(() => {
  vi.restoreAllMocks();
  modules.off = [];
  preferences.update.mockClear();
});

it.each([
  [[], true],
  [['production'], false],
])('lists shooting days only while Production is on (off: %j)', async (off, shown) => {
  modules.off = off;
  vi.spyOn(api, 'get').mockResolvedValue({ enabled: true, url: 'https://x/calendar/t.ics' });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<CalendarSettings />));
  expect(host.textContent?.includes('calendar.shooting')).toBe(shown);
  expect(host.textContent).toContain('calendar.tasks');
  await act(async () => root.unmount());
  host.remove();
});
it.each([
  [409, 'calendar.rotated'],
  [500, 'calendar.error'],
])('explains a failed %i answer', async (status, message) => {
  vi.spyOn(api, 'get').mockRejectedValue(new RequestError(status, 'conflict', 'x'));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<CalendarSettings />));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(message);
  await act(async () => root.unmount());
  host.remove();
});

it.each([
  [[CALENDAR_CALL_WRAP_CAPABILITY], [], true],
  [[], [], false],
  [[CALENDAR_CALL_WRAP_CAPABILITY], ['production'], false],
])(
  'offers Include call and wrap times with the capability %j and Production on (off: %j)',
  async (capabilities, off, shown) => {
    modules.off = off;
    vi.spyOn(api, 'get').mockResolvedValue({ enabled: true, url: 'https://x/calendar/t.ics' });
    const session: SessionState = {
      instance: null,
      user: null,
      loading: false,
      refresh: async () => {},
      capabilities,
    };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <SessionContext.Provider value={session}>
          <CalendarSettings />
        </SessionContext.Provider>,
      ),
    );
    const toggle = host.querySelector<HTMLInputElement>('[aria-label="calendar.callWrap"]');
    expect(!!toggle).toBe(shown);
    if (toggle) {
      expect(toggle.checked).toBe(true);
      await act(async () => toggle.click());
      expect(preferences.update).toHaveBeenCalledWith({ calendarCallWrap: false });
    }
    await act(async () => root.unmount());
    host.remove();
  },
);
