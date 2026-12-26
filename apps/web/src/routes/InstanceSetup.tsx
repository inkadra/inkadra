import type { Diagnostics } from '@inkadra/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api } from '../lib/api.ts';
import { useSession } from '../lib/session.tsx';

export function useInstanceSetup() {
  const { user, instance } = useSession();
  const [checks, setChecks] = useState<Array<{ id: string; ok: boolean }> | null>(null);
  const [error, setError] = useState(false);
  const auth = instance?.auth;
  const collabPath = instance?.collabPath;
  const publicUrl = instance?.publicUrl;
  const providers =
    !!auth && (auth.emailPassword || auth.google || auth.oidc.length > 0 || auth.magicLink);
  const smtp = !!auth?.email;
  // Keyed on the values: every saved setting reads the instance again, and must not probe again.
  useEffect(() => {
    if (user?.role !== 'admin' || collabPath === undefined || publicUrl === undefined) return;
    let alive = true;
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const websocket = new Promise<boolean>((resolve) => {
      try {
        const url = new URL(collabPath, window.location.href);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        socket = new WebSocket(url);
        const finish = (ok: boolean) => {
          clearTimeout(timer);
          if (socket) {
            socket.onopen = socket.onerror = null;
            socket.close();
          }
          resolve(ok);
        };
        socket.onopen = () => finish(true);
        socket.onerror = () => finish(false);
        timer = setTimeout(() => finish(false), 5000);
      } catch {
        resolve(false);
      }
    });
    Promise.all([api.get<Diagnostics>('/diagnostics'), websocket])
      .then(([body, ws]) => {
        if (!alive) return;
        const healthy = (ids: string[]) =>
          ids.every((id) => body.checks.some((c) => c.id === id && c.status === 'ok'));
        setChecks([
          { id: 'providers', ok: providers },
          { id: 'storage', ok: healthy(['storage', 'data_dir_writable']) },
          { id: 'smtp', ok: smtp },
          {
            id: 'domain',
            ok:
              healthy(['public_url_https', 'public_url_matches_request']) &&
              new URL(publicUrl).origin === window.location.origin &&
              ws,
          },
        ]);
      })
      .catch(() => {
        if (alive) setError(true);
      });
    return () => {
      alive = false;
      clearTimeout(timer);
      socket?.close();
    };
  }, [user?.role, collabPath, publicUrl, providers, smtp]);
  return { checks: user?.role === 'admin' ? checks : null, error: user?.role === 'admin' && error };
}

export function InstanceChecklist({ checks, error }: ReturnType<typeof useInstanceSetup>) {
  const { t } = useTranslation();
  if (!error && (!checks || checks.every((c) => c.ok))) return null;
  return (
    <section className="ink-card instance-checklist">
      <h2>{t('onboarding.instanceTitle')}</h2>
      <p className="ink-muted">{t('onboarding.adminOnly')}</p>
      {error ? (
        <p role="alert">{t('home.loadError')}</p>
      ) : (
        <>
          <p>
            {t('onboarding.checkProgress', {
              done: checks?.filter((c) => c.ok).length,
              total: checks?.length,
            })}
          </p>
          <ul>
            {checks?.map((c) => (
              <li key={c.id}>
                <span aria-hidden="true">{c.ok ? '✓' : '○'}</span> {t(`onboarding.checks.${c.id}`)}{' '}
                · {t(c.ok ? 'onboarding.ready' : 'onboarding.needsSetup')}
              </li>
            ))}
          </ul>
        </>
      )}
      <Link to="/diagnostics">{t('auth.diagnostics')}</Link>
    </section>
  );
}
