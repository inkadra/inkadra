import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import {
  asset,
  assetVariant,
  board,
  boardAsset,
  boardAssetApproval,
  boardDoc,
  boardVersion,
  projectExportSettings,
  sharePick,
  viewfinderPhoto,
} from '../db/schema.ts';
import { animatedVariantKey } from '../storage.ts';
import { renditionFiles } from './hls.ts';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Deletes a file whose logo was replaced or whose photo was deleted, once that row no longer names
 * it, when nothing else may show it: no board shows it or approved it (a card just added is there
 * before its document is stored, decision 0150), no board cover, no guest pick, not the export
 * logo nor a viewfinder photo (decision 0158), and its id in no board document or version of the
 * project (a version restore brings cards and their files back, decision 0013). The id is looked
 * for in the stored bytes, where Yjs keeps strings as UTF-8: a false match only keeps the file.
 * Returns the storage keys to remove.
 */
export async function dropUnusedFile(
  tx: Tx,
  projectId: string,
  assetId: string,
): Promise<string[]> {
  const needle = Buffer.from(assetId, 'utf8');
  const boards = tx.select({ id: board.id }).from(board).where(eq(board.projectId, projectId));
  const [shown] = await tx
    .select({ id: boardAsset.boardId })
    .from(boardAsset)
    .where(eq(boardAsset.assetId, assetId))
    .limit(1);
  const [approved] = await tx
    .select({ id: boardAssetApproval.boardId })
    .from(boardAssetApproval)
    .where(eq(boardAssetApproval.assetId, assetId))
    .limit(1);
  const [cover] = await tx
    .select({ id: board.id })
    .from(board)
    .where(and(eq(board.projectId, projectId), eq(board.coverAssetId, assetId)))
    .limit(1);
  const [pick] = await tx
    .select({ id: sharePick.boardId })
    .from(sharePick)
    .where(eq(sharePick.assetId, assetId))
    .limit(1);
  const [logo] = await tx
    .select({ id: projectExportSettings.projectId })
    .from(projectExportSettings)
    .where(eq(projectExportSettings.logoAssetId, assetId))
    .limit(1);
  const [photo] = await tx
    .select({ id: viewfinderPhoto.id })
    .from(viewfinderPhoto)
    .where(eq(viewfinderPhoto.assetId, assetId))
    .limit(1);
  const [inDoc] = await tx
    .select({ id: boardDoc.boardId })
    .from(boardDoc)
    .where(
      and(inArray(boardDoc.boardId, boards), sql`position(${needle} in ${boardDoc.state}) > 0`),
    )
    .limit(1);
  const [inVersion] = await tx
    .select({ id: boardVersion.id })
    .from(boardVersion)
    .where(
      and(
        inArray(boardVersion.boardId, boards),
        sql`position(${needle} in ${boardVersion.state}) > 0`,
      ),
    )
    .limit(1);
  if (shown || approved || cover || pick || logo || photo || inDoc || inVersion) return [];
  // Locked by the caller (share mode or more): a reprocess saving copies now is read below or waits.
  const [file] = await tx.select().from(asset).where(eq(asset.id, assetId));
  if (!file) return [];
  const variants = await tx
    .select({ key: assetVariant.storageKey, size: assetVariant.size })
    .from(assetVariant)
    .where(eq(assetVariant.assetId, assetId));
  const renditions = await renditionFiles(tx, [assetId]);
  await tx.delete(asset).where(eq(asset.id, assetId));
  return [
    file.storageKey,
    ...renditions,
    ...variants.flatMap((v) => [v.key, animatedVariantKey(assetId, v.size)]),
  ];
}
