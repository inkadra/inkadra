import type { BackendModule, i18n as I18n, ReadCallback } from 'i18next';
import { isChunkError, reloadForUpdate } from '../lib/chunks.ts';

type Messages = { [key: string]: string | Messages };

/** Long enough for a slow connection; past it the app carries on in English. */
const LOAD_TIMEOUT_MS = 10_000;

/**
 * Spanish, French, Portuguese and Italian have a CLDR `many` form (1 000 000), which i18next looks
 * for and does not find, so such a count would come out in English. It reads as `_other` unless
 * the catalogue writes its own.
 * French and Portuguese read 0 as singular: a singular that does not show the number ("your
 * video") would then say one where there is none, so 0 reads as `_other` there.
 */
export function withPluralForms(messages: Messages): Messages {
  const filled: Messages = {};
  for (const [key, value] of Object.entries(messages)) {
    filled[key] = typeof value === 'string' ? value : withPluralForms(value);
    const stem = key.endsWith('_other') ? key.slice(0, -'_other'.length) : null;
    if (stem && typeof value === 'string' && !(`${stem}_many` in messages))
      filled[`${stem}_many`] = value;
    const one = stem && messages[`${stem}_one`];
    if (typeof one === 'string' && !one.includes('{{count}}') && !(`${stem}_zero` in messages))
      filled[`${stem}_zero`] = value;
  }
  return filled;
}

/**
 * Loads a language's catalogue when it is needed. A failure or a stalled download is reported as a
 * failed load: i18next then answers from the fallback language instead of waiting, and
 * `retryOnline` asks again when the network is back.
 */
export function localeBackend(
  loaders: Record<string, () => Promise<{ default: object }>>,
  timeoutMs = LOAD_TIMEOUT_MS,
): BackendModule {
  return {
    type: 'backend',
    init() {},
    read(language: string, _namespace: string, callback: ReadCallback) {
      const load = loaders[language];
      if (!load) {
        callback(new Error(`No catalogue for ${language}`), false);
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stalled = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out loading ${language}`)), timeoutMs);
      });
      void Promise.race([load(), stalled])
        .then(
          (module) => callback(null, withPluralForms(module.default as Messages)),
          (error: Error) => callback(error, false),
        )
        .finally(() => clearTimeout(timer));
    },
  };
}

/**
 * i18next does not ask twice for a language that failed: this asks again once the network is back,
 * or once on focus/visibilitychange if the failure happened while already online, and offers a
 * reload when an online chunk failure points to a deploy.
 */
export function retryOnline(i18n: I18n) {
  const waiting = new Set<string>();
  const onlineRetried = new Set<string>();
  i18n.on('loaded', (loaded) => {
    for (const language of Object.keys(loaded)) onlineRetried.delete(language);
  });
  i18n.on('failedLoading', (language, _ns, error: unknown) => {
    const online = typeof navigator !== 'undefined' && navigator.onLine === true;
    if (online && isChunkError(error)) void reloadForUpdate(error);
    if (waiting.has(language)) return;
    const retry = () => {
      waiting.delete(language);
      void i18n
        .reloadResources(language)
        // Shown only by a language change, even to the one already chosen.
        .then(async () => {
          if (i18n.language === language) await i18n.changeLanguage(language);
        })
        .catch(() => {});
    };
    waiting.add(language);
    if (online && !onlineRetried.has(language)) {
      onlineRetried.add(language);
      const onFocus = () => run();
      const onVisible = () => {
        if (typeof document === 'undefined' || document.visibilityState === 'visible') run();
      };
      const run = () => {
        window.removeEventListener('focus', onFocus);
        if (typeof document !== 'undefined')
          document.removeEventListener('visibilitychange', onVisible);
        retry();
      };
      window.addEventListener('focus', onFocus);
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
      return;
    }
    window.addEventListener('online', retry, { once: true });
  });
}
