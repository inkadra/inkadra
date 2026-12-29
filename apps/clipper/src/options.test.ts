// SPDX-License-Identifier: MPL-2.0
// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const authMocks = vi.hoisted(() => ({
  connect: vi.fn<(...args: unknown[]) => Promise<void>>(),
  disconnect: vi.fn<() => Promise<void>>(),
  isStoreInstall: vi.fn<() => boolean>(),
}));

vi.mock('./auth.ts', () => authMocks);

const optionsHtml = readFileSync(resolve(import.meta.dirname, '../options.html'), 'utf8')
  .replace(/<link[^>]+>/g, '')
  .replace(/<script[^>]*><\/script>/g, '');

interface StatusPayload {
  connected: boolean;
  revoked?: boolean;
  serverUrl?: string;
  user?: { name: string; email: string };
}

function setupOptions(opts?: {
  status?: StatusPayload;
  storeInstall?: boolean;
  permissionGranted?: boolean;
  shortcut?: string;
}) {
  document.documentElement.innerHTML = optionsHtml;
  let currentStatus: StatusPayload = opts?.status ?? { connected: false, revoked: false };
  authMocks.isStoreInstall.mockReturnValue(opts?.storeInstall ?? false);
  authMocks.connect.mockReset().mockResolvedValue(undefined);
  authMocks.disconnect.mockReset().mockResolvedValue(undefined);

  const storageListeners: Array<(changes: Record<string, unknown>) => void> = [];
  const permissionsRequest = vi.fn(async () => opts?.permissionGranted ?? true);
  const tabsCreate = vi.fn(async () => ({}));
  const sendMessage = vi.fn(async (msg: { type: string }) => {
    if (msg.type === 'status') return { ok: true, data: currentStatus };
    return { ok: true, data: null };
  });

  (globalThis as unknown as { chrome: unknown }).chrome = {
    i18n: {
      getMessage: (k: string) => k,
      getUILanguage: () => 'en',
    },
    runtime: {
      id: 'ext-id-123',
      sendMessage,
    },
    identity: {
      getRedirectURL: (path: string) => `https://ext-id-123.chromiumapp.org/${path}`,
    },
    permissions: {
      request: permissionsRequest,
    },
    tabs: {
      create: tabsCreate,
    },
    storage: {
      local: {
        onChanged: {
          addListener: (fn: (changes: Record<string, unknown>) => void) => {
            storageListeners.push(fn);
          },
        },
      },
    },
    commands: {
      getAll: vi.fn(async () => [{ name: 'save-page', shortcut: opts?.shortcut ?? '' }]),
    },
  };

  return {
    setStatus: (next: StatusPayload) => {
      currentStatus = next;
    },
    emitStorageChange: (changes: Record<string, unknown>) => {
      for (const listener of storageListeners) listener(changes);
    },
    permissionsRequest,
    tabsCreate,
    sendMessage,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
});

describe('options page', () => {
  it('renders disconnected state, self-host details, revoked banner and unset shortcut', async () => {
    setupOptions({
      status: { connected: false, revoked: true, serverUrl: 'https://ink.example.com' },
      storeInstall: false,
      shortcut: '',
    });
    await import('./options.ts');
    await flush();

    expect((document.getElementById('connect-panel') as HTMLElement).hidden).toBe(false);
    expect((document.getElementById('connected') as HTMLElement).hidden).toBe(true);
    expect((document.getElementById('revoked') as HTMLElement).hidden).toBe(false);
    expect((document.getElementById('selfhost') as HTMLElement).hidden).toBe(false);
    expect((document.getElementById('server-url') as HTMLInputElement).value).toBe(
      'https://ink.example.com',
    );
    expect(document.getElementById('extension-id')?.textContent).toBe('ext-id-123');
    expect(document.getElementById('redirect-uri')?.textContent).toBe(
      'https://ext-id-123.chromiumapp.org/auth',
    );
    expect(document.getElementById('shortcut')?.textContent).toBe('help_shortcut_unset');
  });

  it('renders connected state and hides self-host details on store installs', async () => {
    setupOptions({
      status: {
        connected: true,
        revoked: false,
        serverUrl: 'https://studio.example.com',
        user: { name: 'Giulia', email: 'giulia@example.com' },
      },
      storeInstall: true,
      shortcut: 'Alt+Shift+S',
    });
    await import('./options.ts');
    await flush();

    expect((document.getElementById('connect-panel') as HTMLElement).hidden).toBe(true);
    expect((document.getElementById('connected') as HTMLElement).hidden).toBe(false);
    expect((document.getElementById('selfhost') as HTMLElement).hidden).toBe(true);
    expect(document.getElementById('connected-user')?.textContent).toBe(
      'Giulia · giulia@example.com',
    );
    expect(document.getElementById('connected-server')?.textContent).toBe(
      'https://studio.example.com',
    );
    expect(document.getElementById('shortcut')?.textContent).toBe('Alt+Shift+S');
  });

  it('validates server URL, handles denied permission and connects on valid submit', async () => {
    const env = setupOptions({ permissionGranted: false });
    await import('./options.ts');
    await flush();

    const form = document.getElementById('connect-form') as HTMLFormElement;
    const input = document.getElementById('server-url') as HTMLInputElement;
    const errorBox = document.getElementById('error') as HTMLParagraphElement;
    const button = document.getElementById('connect') as HTMLButtonElement;

    // Invalid URL fails before requesting permissions.
    input.value = 'not a url';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(env.permissionsRequest).not.toHaveBeenCalled();
    expect(errorBox.hidden).toBe(false);
    expect(errorBox.textContent).toBe('error_invalid_server');

    // Denied host permission surfaces permission_denied and re-enables button.
    input.value = 'https://studio.example.com';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(env.permissionsRequest).toHaveBeenCalledWith({
      origins: ['https://studio.example.com/*'],
    });
    expect(errorBox.textContent).toBe('error_permission_denied');
    expect(button.disabled).toBe(false);

    // Auth failure on non-store install appends the extension ID hint.
    const { ClipperError } = await import('./errors.ts');
    env.permissionsRequest.mockResolvedValueOnce(true);
    authMocks.connect.mockRejectedValueOnce(new ClipperError('auth_failed'));
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(errorBox.textContent).toBe('error_auth_failed connect_hint_ids');

    // Successful connect updates the panel.
    env.permissionsRequest.mockResolvedValueOnce(true);
    authMocks.connect.mockImplementationOnce(async () => {
      env.setStatus({
        connected: true,
        serverUrl: 'https://studio.example.com',
        user: { name: 'Giulia', email: 'giulia@example.com' },
      });
    });
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(authMocks.connect).toHaveBeenLastCalledWith('https://studio.example.com');
    expect((document.getElementById('connected') as HTMLElement).hidden).toBe(false);
    expect(button.disabled).toBe(false);
  });

  it('disconnects, opens shortcuts tab, and re-renders on connection storage changes', async () => {
    const env = setupOptions({
      status: {
        connected: true,
        serverUrl: 'https://studio.example.com',
        user: { name: 'Giulia', email: 'giulia@example.com' },
      },
    });
    await import('./options.ts');
    await flush();

    // Shortcuts button opens Chrome shortcuts page.
    (document.getElementById('shortcuts') as HTMLButtonElement).click();
    expect(env.tabsCreate).toHaveBeenCalledWith({ url: 'chrome://extensions/shortcuts' });

    // Disconnect button disconnects and renders disconnected state.
    authMocks.disconnect.mockImplementationOnce(async () => {
      env.setStatus({ connected: false, revoked: false });
    });
    (document.getElementById('disconnect') as HTMLButtonElement).click();
    await flush();
    expect(authMocks.disconnect).toHaveBeenCalledTimes(1);
    expect((document.getElementById('connect-panel') as HTMLElement).hidden).toBe(false);

    // Unrelated storage key does not re-fetch status; 'connection' key does.
    const before = env.sendMessage.mock.calls.length;
    env.emitStorageChange({ unrelated: { newValue: 1 } });
    await flush();
    expect(env.sendMessage).toHaveBeenCalledTimes(before);

    env.setStatus({
      connected: true,
      serverUrl: 'https://studio.example.com',
      user: { name: 'Ada', email: 'ada@example.com' },
    });
    env.emitStorageChange({ connection: { newValue: {} } });
    await flush();
    expect(env.sendMessage).toHaveBeenCalledTimes(before + 1);
    expect(document.getElementById('connected-user')?.textContent).toBe('Ada · ada@example.com');
  });
});
