// Circuit artifact loading (wasm + zkey), extracted from the frontend
// (src/adapters/artifacts.ts) and made environment-agnostic:
//  - gzip artifacts (~half the wire bytes), decompressed in-browser via
//    DecompressionStream; when that API is missing the raw artifact is
//    downloaded instead (larger, same bytes after the integrity check);
//  - SHA-256 integrity check of the decompressed bytes against
//    circuits-manifest.json before anything is cached or used for
//    proving (also validates the Cache Storage copy, so a stale or
//    corrupt cache entry self-heals);
//  - lazy: nothing downloads until a proof is requested or prefetch is
//    explicitly triggered;
//  - parallel wasm+zkey download, in-memory promise cache, optional
//    Cache Storage persistence (browser only; skipped in Node).
// Fallbacks, in order: no manifest / no DecompressionStream / gzip
// fetch or integrity failure -> plain raw download (still
// integrity-checked when a manifest entry exists). A raw download
// that fails integrity is refused.
//
// Safari < 16.4: local proving is NOT supported (see
// detectProverSupport). The raw-artifact fallback above does not fix
// that — integrators must degrade to the deep link (or ask the user
// to upgrade / switch browser) instead of attempting a proof.

export const CIRCUIT_CACHE = 'unnamed-circuits-v4-gzip';
const MANIFEST_NAME = 'circuits-manifest.json';

const memoryCache = new Map();
const manifestPromises = new Map();

const subtle = () => globalThis.crypto?.subtle ?? null;

export async function sha256Hex(bytes) {
  const s = subtle();
  if (!s) throw new Error('crypto.subtle unavailable (needs a secure context)');
  const digest = await s.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function gunzip(bytes, DecompressionStreamImpl = globalThis.DecompressionStream) {
  if (!DecompressionStreamImpl) throw new Error('DecompressionStream unavailable');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStreamImpl('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const gzipSupported = (env = globalThis) =>
  typeof env.DecompressionStream !== 'undefined';

/** Parse "Version/16.3 ... Safari/605" style UA. Returns [major, minor]
 *  or null when this is not desktop/iOS Safari (Chrome/Firefox UAs also
 *  contain "Safari", so exclude them first). */
export function safariVersion(userAgent = '') {
  if (!/Safari\//.test(userAgent) || /Chrome\/|Chromium\/|CriOS\/|FxiOS\/|Edg\//.test(userAgent))
    return null;
  const m = userAgent.match(/Version\/(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/**
 * Can this environment generate proofs locally?
 * Returns { supported, gzip, reasons[], fallback }.
 * - Safari < 16.4 -> unsupported, fallback 'deeplink' (upgrade browser
 *   or complete the trade on the website from a supported browser).
 * - No DecompressionStream alone is NOT fatal: raw artifacts load.
 */
export function detectProverSupport(env = globalThis) {
  const reasons = [];
  const ua = env.navigator?.userAgent ?? '';
  const sv = safariVersion(ua);
  if (sv && (sv[0] < 16 || (sv[0] === 16 && sv[1] < 4)))
    reasons.push(`Safari ${sv[0]}.${sv[1]} < 16.4 cannot prove locally`);
  if (typeof env.WebAssembly === 'undefined') reasons.push('WebAssembly unavailable');
  if (!env.crypto?.getRandomValues) reasons.push('crypto.getRandomValues unavailable');
  if (!subtle()) reasons.push('crypto.subtle unavailable (insecure context?)');
  return {
    supported: reasons.length === 0,
    gzip: gzipSupported(env),
    reasons,
    fallback: reasons.length ? 'deeplink' : null,
  };
}

async function loadManifest(artifactAbsUrl, fetchImpl) {
  const manifestUrl = new URL(MANIFEST_NAME, artifactAbsUrl).href;
  let p = manifestPromises.get(manifestUrl);
  if (!p) {
    p = (async () => {
      try {
        const res = await fetchImpl(manifestUrl, { cache: 'no-store' });
        if (!res.ok) return null;
        const data = await res.json();
        return data && typeof data.files === 'object' ? data : null;
      } catch {
        return null;
      }
    })();
    manifestPromises.set(manifestUrl, p);
  }
  return p;
}

async function verify(bytes, entry) {
  if (!entry) return true;
  if (bytes.length !== entry.rawBytes) return false;
  return (await sha256Hex(bytes)) === entry.sha256.toLowerCase();
}

async function cacheRead(abs, cachesImpl) {
  if (!cachesImpl) return null;
  try {
    const cache = await cachesImpl.open(CIRCUIT_CACHE);
    const hit = await cache.match(abs);
    return hit ? new Uint8Array(await hit.arrayBuffer()) : null;
  } catch {
    return null;
  }
}
async function cacheWrite(abs, bytes, cachesImpl) {
  if (!cachesImpl) return;
  try {
    const cache = await cachesImpl.open(CIRCUIT_CACHE);
    await cache.put(abs, new Response(bytes.slice(), {
      headers: { 'content-type': 'application/octet-stream' },
    }));
  } catch { /* non-fatal: quota / insecure origin */ }
}
async function cacheDelete(abs, cachesImpl) {
  if (!cachesImpl) return;
  try {
    const cache = await cachesImpl.open(CIRCUIT_CACHE);
    await cache.delete(abs);
  } catch { /* ignore */ }
}

async function download(url, fetchImpl, onBytes) {
  const res = await fetchImpl(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} (${url})`);
  if (!res.body?.getReader) {
    const buf = new Uint8Array(await res.arrayBuffer());
    onBytes?.(buf.length);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onBytes?.(got);
  }
  const buf = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  return buf;
}

/**
 * Load artifacts in parallel; results keep request order.
 * requests: [{ url, label }] — url absolute, or relative to baseUrl
 * (defaults to the page URL in a browser).
 * opts: { fetchImpl, cachesImpl (default globalThis.caches), baseUrl,
 *         onProgress(label, fraction|null), gunzipImpl }
 */
export async function loadArtifacts(requests, opts = {}) {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  if (!fetchImpl) throw new Error('no fetch available');
  const cachesImpl = opts.cachesImpl ?? globalThis.caches ?? null;
  const base = opts.baseUrl ?? globalThis.location?.href;
  const absUrls = requests.map((r) => new URL(r.url, base).href);
  const manifests = await Promise.all(absUrls.map((u) => loadManifest(u, fetchImpl)));
  const entries = requests.map((r, i) => {
    const name = r.url.split('/').pop() || '';
    return manifests[i]?.files[name] ?? null;
  });
  const canGzip = gzipSupported();
  const wireBytes = entries.map((e) => (e ? (canGzip ? e.gzBytes : e.rawBytes) : 0));
  const totalWire = wireBytes.reduce((a, b) => a + b, 0);
  const gotWire = requests.map(() => 0);
  const report = (label) => {
    if (!opts.onProgress) return;
    if (totalWire > 0) {
      const got = gotWire.reduce((a, b) => a + b, 0);
      const mb = (n) => (n / 1048576).toFixed(1);
      opts.onProgress(
        `Downloading proof files ${mb(got)}MB / ${mb(totalWire)}MB`,
        Math.min(1, got / totalWire)
      );
    } else opts.onProgress(label, null);
  };

  const loadOne = async (idx) => {
    const { label } = requests[idx];
    const abs = absUrls[idx];
    const entry = entries[idx];

    const cached = await cacheRead(abs, cachesImpl);
    if (cached) {
      if (await verify(cached, entry)) {
        gotWire[idx] = wireBytes[idx];
        report(`${label} (cached)`);
        return cached;
      }
      await cacheDelete(abs, cachesImpl); // stale/corrupt: self-heal
    }

    // Preferred: gzip artifact + in-browser decompression.
    if (entry && canGzip) {
      try {
        const gz = await download(abs + '.gz', fetchImpl, (got) => {
          gotWire[idx] = Math.min(got, entry.gzBytes);
          report(label);
        });
        const raw = await (opts.gunzipImpl ?? gunzip)(gz);
        if (!(await verify(raw, entry)))
          throw new Error(`${label} failed integrity check after decompression`);
        gotWire[idx] = wireBytes[idx];
        report(label);
        await cacheWrite(abs, raw, cachesImpl);
        return raw;
      } catch {
        gotWire[idx] = 0; // fall through to the raw artifact
      }
    }

    const raw = await download(abs, fetchImpl, (got) => {
      gotWire[idx] = wireBytes[idx] ? Math.min(got, wireBytes[idx]) : got;
      report(label);
    }).catch((e) => {
      throw new Error(`${label} failed to load: ${e.message}`);
    });
    if (!(await verify(raw, entry)))
      throw new Error(`${label} failed integrity check — refusing to prove with it`);
    gotWire[idx] = wireBytes[idx];
    report(label);
    await cacheWrite(abs, raw, cachesImpl);
    return raw;
  };

  return Promise.all(
    requests.map((r, i) => {
      const abs = absUrls[i];
      let p = memoryCache.get(abs);
      if (!p) {
        p = loadOne(i).catch((e) => {
          memoryCache.delete(abs); // allow retry on next attempt
          throw e;
        });
        memoryCache.set(abs, p);
      } else {
        gotWire[i] = wireBytes[i];
        report(`${r.label} (ready)`);
      }
      return p;
    })
  );
}

/** Drop in-memory artifact bytes (Cache Storage copy remains). */
export function releaseArtifactMemory(urls, baseUrl) {
  const base = baseUrl ?? globalThis.location?.href;
  for (const u of urls) memoryCache.delete(new URL(u, base).href);
}

/** Idle prefetch; errors swallowed — the real proof attempt retries. */
export function prefetchArtifacts(requests, opts = {}) {
  const run = () => { void loadArtifacts(requests, opts).catch(() => undefined); };
  const ric = globalThis.requestIdleCallback;
  if (ric) ric(run);
  else setTimeout(run, 1500);
}
