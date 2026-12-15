/**
 * 国家队 ETF 份额历史 —— IndexedDB 本地缓存
 *
 * 为什么需要它：报告期份额（季度口径）变化很慢，而且数据源（天天基金）对密集请求会限流。
 * 一次全量拉 14 只约有 3 只失败；每开一次页面重拉一遍既慢又容易被打。
 * 所以**历史份额只在第一次全量拉，之后按「缺哪只补哪只、缺哪期补哪期」增量更新**。
 *
 * 缓存结构（object store `etfShareHistory`，keyPath `code`）：
 *   {
 *     code: '510300',
 *     rows: [{date, share, netAsset, purchase, redeem}, …],  // 报告期倒序，合并去重后的全量
 *     fetchedAt: '2026-12-11T03:20:00.000Z',                 // 最后一次联网抓取时间
 *   }
 *
 * 为什么用 IndexedDB 而不是 localStorage：
 *   14 只基金各 60~90 个报告期，加上字段，JSON 约 100KB+，localStorage 5MB 上限虽够但同步阻塞、
 *   且没有事务；IndexedDB 异步、容量大、可逐条 put，适合「逐只增量落盘」。
 *
 * 兼容：浏览器禁用 IndexedDB（隐私模式 / 权限）时全部降级为「不缓存」，页面照常工作，只是每次都拉。
 */

const DB_NAME = 'national-team-etf';
const DB_VERSION = 2; // v2：新增逐日份额序列 store
const STORE = 'etfShareHistory';
/** 9/30 以来逐日份额（沪市走上交所逐日快照，一天一次请求，很贵，必须缓存） */
const SERIES_STORE = 'etfShareSeries';

/** 缓存不可用时的统一出口（内存 Map 兜底，刷新即失效） */
const memoryFallback = new Map();
let fallbackMode = false;

/** 打开数据库；失败（隐私模式 / 无 indexedDB）返回 null，调用方降级 */
export function openCacheDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'code' });
      }
      if (!db.objectStoreNames.contains(SERIES_STORE)) {
        db.createObjectStore(SERIES_STORE, { keyPath: 'code' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
}

/** 读取全部缓存，返回 { code: {rows, fetchedAt} }；不可用时返回空对象 */
export async function readAllHistory() {
  if (fallbackMode) return Object.fromEntries(memoryFallback);
  const db = await openCacheDb();
  if (!db) {
    fallbackMode = true;
    return Object.fromEntries(memoryFallback);
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => {
        const out = {};
        for (const rec of req.result || []) out[rec.code] = rec;
        resolve(out);
      };
      req.onerror = () => resolve({});
    } catch {
      resolve({});
    } finally {
      db.close?.();
    }
  });
}

/**
 * 写入单只基金的缓存（逐只落盘：一只拉成功就存一只，中途失败不丢已拿到的）
 *
 * @param {{code:string, rows:Array, fetchedAt?:string}} record
 */
export async function writeHistory(record) {
  const entry = {
    code: record.code,
    rows: record.rows || [],
    fetchedAt: record.fetchedAt || new Date().toISOString(),
  };
  if (fallbackMode) {
    memoryFallback.set(entry.code, entry);
    return true;
  }
  const db = await openCacheDb();
  if (!db) {
    fallbackMode = true;
    memoryFallback.set(entry.code, entry);
    return false;
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(entry);
      tx.oncomplete = () => { db.close?.(); resolve(true); };
      tx.onerror = () => { db.close?.(); resolve(false); };
    } catch {
      db.close?.();
      resolve(false);
    }
  });
}

/** 清空缓存（调试 / 强制全量刷新用） */
export async function clearHistory() {
  memoryFallback.clear();
  if (fallbackMode) return true;
  const db = await openCacheDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => { db.close?.(); resolve(true); };
      tx.onerror = () => { db.close?.(); resolve(false); };
    } catch {
      db.close?.();
      resolve(false);
    }
  });
}


/* ── 逐日份额序列（9/30 以来）─────────────────────────────────────── */

/**
 * 读取逐日序列缓存，返回 { code: {code, points:[{date,share}], throughDate, updatedAt} }
 *
 * `throughDate` 表示这条序列已经取到哪一天；增量更新时只需要补「throughDate 之后」的交易日，
 * 而不是重新拉整段。
 */
export async function readAllSeries() {
  if (fallbackMode) return Object.fromEntries([...seriesFallback].map(([k, v]) => [k, v]));
  const db = await openCacheDb();
  if (!db) return {};
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(SERIES_STORE, 'readonly');
      const req = tx.objectStore(SERIES_STORE).getAll();
      req.onsuccess = () => {
        const out = {};
        for (const rec of req.result || []) out[rec.code] = rec;
        resolve(out);
      };
      req.onerror = () => resolve({});
    } catch {
      resolve({});
    } finally {
      db.close?.();
    }
  });
}

/** 内存兜底（IndexedDB 不可用时） */
const seriesFallback = new Map();

/** 写入单只的逐日序列 */
export async function writeSeries(record) {
  const entry = { ...record, updatedAt: new Date().toISOString() };
  if (fallbackMode) {
    seriesFallback.set(entry.code, entry);
    return true;
  }
  const db = await openCacheDb();
  if (!db) {
    fallbackMode = true;
    seriesFallback.set(entry.code, entry);
    return false;
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(SERIES_STORE, 'readwrite');
      tx.objectStore(SERIES_STORE).put(entry);
      tx.oncomplete = () => { db.close?.(); resolve(true); };
      tx.onerror = () => { db.close?.(); resolve(false); };
    } catch {
      db.close?.();
      resolve(false);
    }
  });
}
