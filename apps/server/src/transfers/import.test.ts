// SPDX-License-Identifier: AGPL-3.0-only
import { join } from 'node:path';
import { CURRENT_SCHEMA_VERSION, createBoardDoc } from '@inkadra/doc-schema';
import { PROJECT_ARCHIVE_FORMAT, PROJECT_ARCHIVE_VERSION } from '@inkadra/shared';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { Database } from '../db/client.ts';
import { user } from '../db/schema.ts';
import { localStorage } from '../storage.ts';
import { tempDir } from '../test-tmpdir.ts';
import { importProject } from './import.ts';
import { ArchiveError, writeZip } from './zip.ts';

async function makeArchive(dir: string, name: string) {
  const path = join(dir, name);
  const boardId = '11111111-1111-4111-8111-111111111111';
  const doc = createBoardDoc(boardId);
  const now = '2026-01-01T00:00:00.000Z';
  const zip = writeZip(path);
  await zip.addJson('manifest.json', {
    format: PROJECT_ARCHIVE_FORMAT,
    formatVersion: PROJECT_ARCHIVE_VERSION,
    appVersion: '0.16.0',
    docSchemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt: now,
    counts: { boards: 1, assets: 0, comments: 0, versions: 0 },
  });
  await zip.addJson('project.json', {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Unlimited Import',
    icon: { shape: 'circle', color: 'blue' },
    type: null,
    shootingStart: null,
    shootingEnd: null,
    archived: false,
    createdAt: now,
  });
  await zip.addJson('boards.json', [
    {
      id: boardId,
      parentId: null,
      kind: 'board',
      views: null,
      title: 'Unlimited Import',
      position: 'a0',
      coverAssetId: null,
      icon: null,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
  ]);
  await zip.addBuffer(`boards/${boardId}/document.yjs`, Buffer.from(Y.encodeStateAsUpdate(doc)));
  await zip.close();
  doc.destroy();
  return path;
}

function makeStubDb(userId: string) {
  const queryOf = (rows: unknown[]) => {
    const chain = {
      innerJoin: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      values: () => chain,
      set: () => chain,
      returning: () => chain,
      onConflictDoNothing: () => chain,
      onConflictDoUpdate: () => chain,
      // biome-ignore lint/suspicious/noThenProperty: minimal Drizzle query stub for unit test
      then: <T>(onFulfilled?: (v: unknown[]) => T, onRejected?: (e: unknown) => T) =>
        Promise.resolve(rows).then(onFulfilled, onRejected),
    };
    return chain;
  };
  const db = {
    select: () => ({
      from: (table: unknown) => queryOf(table === user ? [{ id: userId, locale: 'en' }] : []),
    }),
    insert: () => queryOf([]),
    update: () => queryOf([]),
    delete: () => queryOf([]),
    execute: async () => [],
    transaction: async <T>(fn: (tx: Database) => Promise<T>) => fn(db as unknown as Database),
  };
  return db as unknown as Database;
}

describe('importProject importMaxSize', () => {
  it('allows non-empty archives when importMaxSize is 0 (no limit)', async () => {
    const dir = tempDir('inkadra-import-');
    const archive = await makeArchive(dir, 'project.zip');
    const userId = '22222222-2222-4222-8222-222222222222';
    const deps = {
      db: makeStubDb(userId),
      storage: localStorage(join(dir, 'files')),
      jobs: { processAsset: vi.fn(async () => {}) },
      uploadMaxSize: 0,
      importMaxSize: 0,
    };

    const result = await importProject(deps, archive, userId);
    expect(result.projectName).toBe('Unlimited Import');
    expect(result.summary.boards).toBe(1);

    // Positive limits still reject archives larger than importMaxSize.
    const refused = await importProject({ ...deps, importMaxSize: 10 }, archive, userId).catch(
      (err: unknown) => err,
    );
    expect(refused).toBeInstanceOf(ArchiveError);
    expect((refused as ArchiveError).reason).toBe('too_large');
  });
});
