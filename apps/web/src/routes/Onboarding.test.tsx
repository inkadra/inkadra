// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { expect, it, vi } from 'vitest';
import i18n from '../i18n/index.ts';
import { Onboarding } from './Onboarding.tsx';
import { ProjectTips } from './ProjectTips.tsx';

const openNewProject = vi.hoisted(() => vi.fn());
vi.mock('./AppLayout.tsx', () => ({
  useProjects: () => ({ openNewProject, canCreateProjects: true }),
}));

it('opens New project over the Projects page from a saved /onboarding link', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/onboarding']}>
        <Routes>
          <Route path="/onboarding" element={<Onboarding />} />
          <Route path="/projects" element={<p>projects</p>} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  expect(host.textContent).toBe('projects');
  expect(openNewProject).toHaveBeenCalledOnce();
  act(() => root.unmount());
});

it('links the clipper tip to the Chrome Web Store', async () => {
  await i18n.changeLanguage('en');
  const html = renderToStaticMarkup(<ProjectTips />);
  expect(html).toContain(
    'From the browser, save with <a href="https://chromewebstore.google.com/detail/inkadra-clipper/hdajoikapihpjfbgioeagenmoalckjkh" target="_blank" rel="noopener">Inkadra Clipper ↗</a>',
  );
});
