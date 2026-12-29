import { Icon } from '@inkadra/ui';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

export function NotFound() {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'grid', placeItems: 'center', height: '100%', padding: 32 }}>
      {/* EmptyState's look, with the page's title as its heading. */}
      <div className="ink-empty">
        <Icon name="search" />
        <h1 className="ink-empty__title" style={{ marginBottom: 0, fontSize: 'inherit' }}>
          {t('notFound.title')}
        </h1>
        <div className="ink-muted">
          <Link to="/" className="ink-btn ink-btn--secondary">
            {t('notFound.back')}
          </Link>
        </div>
      </div>
    </div>
  );
}
