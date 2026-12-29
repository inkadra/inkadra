import type { TFunction } from 'i18next';
import type { PaletteAction } from './actions.ts';

/** The "?" sheet, for the app's palette and the guest's. */
export const shortcutsAction = (t: TFunction, run: () => void): PaletteAction => ({
  id: 'shortcuts',
  label: t('shortcuts.title'),
  hint: '?',
  icon: 'keyboard',
  run,
});

/** Actions available on every page of the app; each one is offered only to those who may use it. */
export function appActions({
  t,
  admin,
  canCreateBoard,
  theme,
  navigate,
  newProject,
  newBoard,
  toggleTheme,
  openInbox,
  openShortcuts,
}: {
  t: TFunction;
  admin: boolean;
  canCreateBoard: boolean;
  theme: 'light' | 'dark';
  navigate: (to: string) => void;
  /** Missing for people who cannot create projects (decision 0041). */
  newProject?: () => void;
  newBoard: () => void;
  toggleTheme: () => void;
  openInbox: () => void;
  /** Missing on a phone, which has no keyboard to learn. */
  openShortcuts?: () => void;
}): PaletteAction[] {
  return [
    ...(newProject
      ? [{ id: 'new-project', label: t('nav.newProject'), icon: 'plus' as const, run: newProject }]
      : []),
    ...(canCreateBoard
      ? [
          {
            id: 'new-board',
            label: t('home.newBoard.title'),
            icon: 'board' as const,
            run: newBoard,
          },
        ]
      : []),
    { id: 'home', label: t('nav.home'), icon: 'home', run: () => navigate('/') },
    { id: 'projects', label: t('nav.projects'), icon: 'tiles', run: () => navigate('/projects') },
    {
      id: 'settings',
      label: t('nav.settings'),
      icon: 'settings',
      run: () => navigate('/settings'),
    },
    ...(admin
      ? [
          {
            id: 'team',
            label: t('admin.members'),
            icon: 'people' as const,
            run: () => navigate('/settings/team'),
          },
        ]
      : []),
    {
      id: 'theme',
      label: theme === 'dark' ? t('nav.theme.toLight') : t('nav.theme.toDark'),
      icon: theme === 'dark' ? 'sun' : 'moon',
      run: toggleTheme,
    },
    { id: 'inbox', label: t('nav.inbox'), icon: 'inbox', run: openInbox },
    ...(openShortcuts ? [shortcutsAction(t, openShortcuts)] : []),
  ];
}
