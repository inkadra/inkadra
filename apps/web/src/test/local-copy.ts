import * as Y from 'yjs';

/** A copy as stored on the device, read past the code under test; null when there is none. */
export async function onDevice(name: string) {
  if (!(await indexedDB.databases()).some((db) => db.name === name)) return null;
  return new Promise<{ meta: Record<string, unknown>; unsaved: unknown } | null>(
    (resolve, reject) => {
      const open = indexedDB.open(name);
      // Deleted since it was listed: never create it.
      open.onupgradeneeded = () => open.transaction?.abort();
      open.onerror = () => (open.error?.name === 'AbortError' ? resolve(null) : reject(open.error));
      open.onsuccess = () => {
        const tx = open.result.transaction(['updates', 'custom']);
        const rows = tx.objectStore('updates').getAll();
        const flag = tx.objectStore('custom').get('unsaved');
        open.result.close();
        tx.oncomplete = () => {
          const doc = new Y.Doc();
          for (const row of rows.result) Y.applyUpdate(doc, row);
          resolve({ meta: doc.getMap('meta').toJSON(), unsaved: flag.result });
        };
      };
    },
  );
}

/** Holds the lock of a copy, as a slow device does, until the returned function runs. */
export function holdLock(name: string): () => void {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  void navigator.locks.request(`inkadra-copy:${name}`, {}, () => held);
  return () => letGo();
}

/** Whether nobody holds the lock of a copy. */
export const lockFree = (name: string): Promise<boolean> =>
  navigator.locks.request(`inkadra-copy:${name}`, { ifAvailable: true }, (lock) => !!lock);

let native: Pick<IDBObjectStore, 'add' | 'put'> | undefined;
/** There is room on the disk again. */
export function freeDisk() {
  if (native) Object.assign(IDBObjectStore.prototype, native);
}
/**
 * Fills the disk, until the returned function runs: a transaction that writes is undone once its
 * requests are over, as Chromium does when it commits past the quota.
 */
export function fillDisk(error = 'QuotaExceededError'): () => void {
  freeDisk();
  const store = IDBObjectStore.prototype;
  const { add, put } = store;
  native = { add, put };
  const undone = (write: typeof add): typeof add =>
    function (this: IDBObjectStore, ...args) {
      const request = write.apply(this, args);
      let left = 5;
      const last = () => {
        if (left-- > 0) this.count().onsuccess = last;
        else (this.transaction as unknown as { _abort(name: string): void })._abort(error);
      };
      request.addEventListener('success', last);
      return request;
    };
  store.add = undone(add);
  store.put = undone(put);
  return freeDisk;
}
