const MAX_ARCHIVE = 3_000_000;
const decoder = new TextDecoder();
const responseHeaders = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

async function readBytes(stream, limit) {
  if (!stream) throw new Error('Missing response body.');
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error('The review exceeded its size limit.');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let position = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, position);
    position += chunk.byteLength;
  }
  return bytes;
}

const expected = new Map([['result.json', 160_000], ['review.patch', 2_000_000], ['activity.txt', 150_000]]);

async function unpackReview(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const uint32 = (at) => view.getUint32(at, true);
  const uint16 = (at) => view.getUint16(at, true);
  let eocd = bytes.length - 22;
  while (eocd >= Math.max(0, bytes.length - 65_557) && uint32(eocd) !== 0x06054b50) eocd--;
  if (eocd < Math.max(0, bytes.length - 65_557)) throw new Error('Invalid review archive.');
  const count = uint16(eocd + 10);
  if (count > 12) throw new Error('Invalid review archive.');
  let offset = uint32(eocd + 16);
  const files = new Map();

  for (let index = 0; index < count; index++) {
    if (offset + 46 > eocd || uint32(offset) !== 0x02014b50) throw new Error('Invalid archive entry.');
    const method = uint16(offset + 10);
    const compressed = uint32(offset + 20);
    const size = uint32(offset + 24);
    const nameLength = uint16(offset + 28);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    const local = uint32(offset + 42);
    offset += 46 + nameLength + uint16(offset + 30) + uint16(offset + 32);

    const limit = expected.get(name);
    if (!limit) continue;
    if (files.has(name) || size > limit || local + 30 >= eocd || uint32(local) !== 0x04034b50) {
      throw new Error('Invalid review archive entry.');
    }
    const start = local + 30 + uint16(local + 26) + uint16(local + 28);
    if (start + compressed > eocd) throw new Error('Truncated review file.');
    const data = bytes.subarray(start, start + compressed);
    let output;
    if (method === 0) output = data;
    else if (method === 8) {
      output = await readBytes(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')), limit);
    } else throw new Error('Unsupported review compression.');
    if (output.byteLength !== size) throw new Error('Invalid review file size.');
    files.set(name, output);
  }
  if (!files.has('result.json') || !files.has('review.patch')) throw new Error('Review files are missing.');
  const result = JSON.parse(decoder.decode(files.get('result.json')));
  const hash = await crypto.subtle.digest('SHA-256', files.get('review.patch'));
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  if (result.digest !== digest || !Array.isArray(result.files) || !Array.isArray(result.checks)) {
    throw new Error('The review failed integrity verification.');
  }
  return { result, patch: decoder.decode(files.get('review.patch')), activity: decoder.decode(files.get('activity.txt')) };
}

function json(body, status = 200) {
  return Response.json(body, { status, headers: responseHeaders });
}

async function readReview(request, repo, artifact) {
  const authorization = request.headers.get('Authorization') || '';
  if (!/^Bearer [A-Za-z0-9_]+$/.test(authorization) || authorization.length > 1200) {
    return json({ error: 'A GitHub session is required.' }, 401);
  }
  const metadata = await fetch('https://api.github.com/repos/' + repo + '/actions/artifacts/' + artifact, {
    headers: { Authorization: authorization, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10' },
    redirect: 'manual',
  });
  if (!metadata.ok) return json({ error: 'GitHub could not authorize access to this review.' }, metadata.status);
  const info = await metadata.json();
  if (info.name !== 'pocket-review' || info.expired || info.size_in_bytes > MAX_ARCHIVE) {
    return json({ error: 'The requested artifact is unavailable or exceeds the review limit.' }, 422);
  }
  const githubDownload = await fetch('https://api.github.com/repos/' + repo + '/actions/artifacts/' + artifact + '/zip', {
    headers: { Authorization: authorization, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10' },
    redirect: 'manual',
  });
  const location = githubDownload.headers.get('Location');
  if (githubDownload.status !== 302 || !location) return json({ error: 'GitHub could not provide the archive.' }, 502);
  const url = new URL(location);
  if (url.protocol !== 'https:' || !/(?:\.blob\.core\.windows\.net|\.actions\.githubusercontent\.com|\.s3\.amazonaws\.com|\.s3\.[a-z0-9-]+\.amazonaws\.com)$/.test(url.hostname)) {
    return json({ error: 'Unsupported GitHub artifact download host.' }, 502);
  }
  // The signed URL authenticates the download. The GitHub token stays on api.github.com.
  const archive = await fetch(url, { redirect: 'error' });
  if (!archive.ok) return json({ error: 'The GitHub download expired. Try again.' }, 502);
  return json(await unpackReview(await readBytes(archive.body, MAX_ARCHIVE)));
}

export default {
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
    const review = path.match(/^\/api\/review\/([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100})\/(\d{1,18})$/);
    if (review) {
      try {
        return await readReview(request, review[1], review[2]);
      } catch {
        return json({ error: 'The review could not be downloaded or verified.' }, 502);
      }
    }
    const asset = Object.hasOwn(assets, path) ? assets[path] : undefined;
    if (!asset) return json({ error: 'Page not found.' }, 404);
    return new Response(asset.body, {
      headers: {
        ...responseHeaders,
        'Content-Type': asset.type,
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https://api.github.com; base-uri 'none'; form-action 'none'",
      },
    });
  },
};
