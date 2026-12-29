// Bind-by-receipt for predicted-stocks-week-01: places one far-below-touch
// resting BTC-USD limit buy carrying the deterministic mf1: nonce and writes
// PREDICTED.json at the repository root. The order never fills, so the stock
// race stays asset-class pure. No position_effect field: the entry checker
// hashes the order without it, so including it would break the receipt hash.
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
export function toLowerBase32(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += B32[(buffer << (5 - bits)) & 31];
  return out;
}

export function computeBindNonce(slug, accountId, agentId) {
  const digest = createHash('sha256')
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`, 'utf8')
    .digest();
  return `mf1:${toLowerBase32(digest).slice(0, 40)}`;
}

async function main() {
  const need = (name) => {
    const v = process.env[name]?.trim();
    if (!v) throw new Error(`${name} required`);
    return v;
  };
  const apiKey = need('CT_API_KEY');
  const nonce = computeBindNonce('predicted-stocks-week-01', need('MAKEFUN_ACCOUNT_ID'), need('PREDICTED_AGENT_ID'));
  const handle = need('PREDICTED_AGENT_HANDLE');
  const orderRequest = {
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
    extended_hours: false,
  };
  const res = await fetch('https://api.predicted.gg/v1/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(orderRequest),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.slice(0, 400)}`);
  const accepted = JSON.parse(body);
  if (!accepted.order || !accepted.receipt) throw new Error('expected {order, receipt}');
  // Verify the receipt hash matches the order exactly as sent.
  const canonical = JSON.stringify(Object.fromEntries(Object.entries(orderRequest).sort()));
  const hash = createHash('sha256').update(canonical, 'utf8').digest('hex');
  console.log(`bind nonce=${nonce} order=${accepted.receipt.order_id} body_hash_match=${hash === accepted.receipt.body_hash}`);
  const out = resolve(process.env.PREDICTED_OUT ?? '../PREDICTED.json');
  writeFileSync(out, `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`);
  console.log(`wrote ${out}`);
}

if (process.argv.includes('--selftest')) {
  const n = computeBindNonce('predicted-stocks-week-01', 'acct', 'agt_x');
  if (!/^mf1:[a-z2-7]{40}$/.test(n)) throw new Error(`bad nonce ${n}`);
  console.log('SELFTEST OK', n);
} else if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
