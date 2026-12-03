import { Button } from '@inkadra/ui';
import { Trans, useTranslation } from 'react-i18next';
import { CLIPPER_STORE_URL } from '../lib/clipper.ts';
import { useProjects } from './AppLayout.tsx';
import './projects.css';

/**
 * No project yet, on Home and Projects: the way to the first one and four things worth knowing
 * (they were on the guided setup page, now gone; in-app report 34).
 */
export function ProjectTips() {
  const { t } = useTranslation();
  const { openNewProject, canCreateProjects } = useProjects();
  return (
    <section className="ink-card project-tips" aria-labelledby="project-tips-title">
      <div className="project-tips__start">
        <h2 id="project-tips-title">{t('projectsPage.empty')}</h2>
        <p className="ink-muted">
          {t(canCreateProjects ? 'projectTips.body' : 'projectCreation.emptyBody')}
        </p>
        {canCreateProjects && (
          <Button variant="primary" icon="plus" onClick={() => openNewProject()}>
            {t('projectTips.create')}
          </Button>
        )}
      </div>
      <div className="project-tips__list">
        <h3>{t('onboarding.tipsTitle')}</h3>
        <ul>
          <li>{t('onboarding.tips.search')}</li>
          <li>{t('onboarding.tips.drag')}</li>
          <li>{t('onboarding.tips.phone')}</li>
          <li>
            <Trans
              i18nKey="onboarding.tips.clipper"
              components={{
                store: (
                  // biome-ignore lint/a11y/useAnchorContent: Trans fills it with the link text.
                  <a href={CLIPPER_STORE_URL} target="_blank" rel="noopener" />
                ),
              }}
            />
          </li>
        </ul>
      </div>
    </section>
  );
}
