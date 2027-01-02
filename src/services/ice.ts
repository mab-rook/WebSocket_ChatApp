import type { IceServer } from '../../types/events.d.ts';

const STUN: IceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }];
const TWELVE_HOURS = 12 * 60 * 60;

// Browsers in a call connect straight to each other. STUN tells them their own
// public address, which is enough for most networks. The rest need TURN, a
// server that passes everything on, and that takes a (free) Cloudflare key.
export async function iceServers(): Promise<IceServer[]> {
  const { TURN_KEY_ID, TURN_KEY_TOKEN } = process.env;
  if (!TURN_KEY_ID || !TURN_KEY_TOKEN) return STUN;
  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${TURN_KEY_ID}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TURN_KEY_TOKEN}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ ttl: TWELVE_HOURS }),
        signal: AbortSignal.timeout(3000)
      }
    );
    if (!res.ok) throw new Error(`Cloudflare answered ${res.status}`);
    return (await res.json() as { iceServers: IceServer[] }).iceServers;
  } catch (err) {
    console.error('No TURN servers for this call:', err);
    return STUN;
  }
}
