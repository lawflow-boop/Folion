// A Web Lock orders writers, but a second renderer can still have an old
// localStorage cache when it acquires the lock. Keep a short-lived receipt
// in the same lock manager. No document or conversation text is sent or stored there.
const receipts = new Map<string, () => void>();

async function fingerprint(raw: string | null) {
  if (raw === null) return 'missing';
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
}

function publish(key: string, name: string) {
  return new Promise<void>((resolve, reject) => {
    void navigator.locks.request(name, () => new Promise<void>(release => {
      receipts.get(key)?.();
      const retire = () => {
        clearTimeout(timer);
        if (receipts.get(key) === retire) receipts.delete(key);
        release();
      };
      const timer = window.setTimeout(retire, 5000);
      receipts.set(key, retire);
      resolve();
    })).catch(reject);
  });
}

async function visibleValue(key: string, expected?: string) {
  const raw = localStorage.getItem(key);
  if (!expected || await fingerprint(raw) === expected) return raw;

  // Listen before re-reading to cover an update during the digest. A
  // timeout is a failed save, never permission to write an old snapshot.
  return new Promise<string | null>((resolve, reject) => {
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener('storage', changed);
    };
    const fail = () => {
      finish();
      reject(new Error('尚未收到另一窗口保存的记录，已暂停写入'));
    };
    const check = async () => {
      const current = localStorage.getItem(key);
      if (await fingerprint(current) === expected && localStorage.getItem(key) === current) {
        finish();
        resolve(current);
      }
    };
    const changed = (event: StorageEvent) => {
      if (event.key === key) void check().catch(fail);
    };
    const timer = window.setTimeout(fail, 1500);
    window.addEventListener('storage', changed);
    void check().catch(fail);
  });
}

// The caller already holds the exclusive write lock for this key.
export async function commitVisible<T>(key: string, commit: () => T | Promise<T>): Promise<T> {
  const prefix = 'folion-receipt/' + encodeURIComponent(key) + '/';
  const {held} = await navigator.locks.query();
  const latest = held?.map(lock=>lock.name ?? '').filter(name=>name.startsWith(prefix)).sort().at(-1);
  const [version, expected] = latest?.slice(prefix.length).split('/') ?? [];
  const before = await visibleValue(key, expected);
  const result = await commit();
  const after = localStorage.getItem(key);
  if (before !== after) {
    const next = String(Number(version ?? 0) + 1).padStart(12,'0');
    await publish(key, prefix + next + '/' + await fingerprint(after));
  }
  return result;
}
