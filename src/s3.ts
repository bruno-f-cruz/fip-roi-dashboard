export const BUCKET = 'aind-open-data';
export const origin = `https://${BUCKET}.s3.us-west-2.amazonaws.com`;
export const objectUrl = (key: string) => `${origin}/${key.split('/').map(encodeURIComponent).join('/')}`;
const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const values = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map(m => decode(m[1]));
export async function list(prefix: string, delimiter = '', onPage?: (n: number) => void): Promise<{ keys: { key: string; size: number }[]; prefixes: string[] }> {
  const keys: { key: string; size: number }[] = [], prefixes: string[] = [];
  let token = '', pages = 0;
  do {
    const q = new URLSearchParams({ 'list-type': '2', prefix });
    if (delimiter) q.set('delimiter', delimiter);
    if (token) q.set('continuation-token', token);
    const response = await fetch(`${origin}/?${q}`);
    if (!response.ok) throw new Error(`S3 listing failed: HTTP ${response.status}`);
    const xml = await response.text();
    for (const block of values(xml, 'Contents')) keys.push({ key: values(block, 'Key')[0] ?? '', size: Number(values(block, 'Size')[0] ?? 0) });
    for (const block of values(xml, 'CommonPrefixes')) prefixes.push(values(block, 'Prefix')[0] ?? '');
    token = values(xml, 'IsTruncated')[0] === 'true' ? (values(xml, 'NextContinuationToken')[0] ?? '') : '';
    onPage?.(++pages);
  } while (token);
  return { keys, prefixes };
}
export async function range(key: string, start: number, end: number): Promise<ArrayBuffer> {
  const response = await fetch(objectUrl(key), { headers: { Range: `bytes=${start}-${end}` } });
  if (response.status !== 206) throw new Error(`Range read failed for ${key}: HTTP ${response.status}. Check bucket CORS and Range support.`);
  return response.arrayBuffer();
}
export function parsePrefix(value: string): string {
  const v = value.trim();
  if (!v) return '';
  if (v.startsWith(`s3://${BUCKET}/`)) return v.slice(`s3://${BUCKET}/`.length);
  if (v.startsWith(`${origin}/`)) return decodeURIComponent(v.slice(origin.length + 1));
  return v.replace(/^\/+/, '');
}
