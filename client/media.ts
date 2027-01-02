import type { CallKind } from '../types/events.d.ts';

export type Facing = 'user' | 'environment';

const sound = { echoCancellation: true, noiseSuppression: true };
const picture = (facingMode: Facing) => ({
  width: { ideal: 1280 },
  height: { ideal: 720 },
  facingMode
});

// What went wrong in words that say what to do about it
function explain(err: unknown) {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError') return 'Allow the microphone and camera in your browser first';
  if (name === 'NotFoundError') return 'No microphone or camera found';
  if (name === 'NotReadableError') return 'Another app is using the camera or microphone';
  return 'Could not start the camera or microphone';
}

async function request(wishes: MediaStreamConstraints[]) {
  // missing on pages that are not served over https
  if (!navigator.mediaDevices) throw new Error('Calls only work over https');
  let problem: unknown;
  for (const wish of wishes) {
    try {
      return await navigator.mediaDevices.getUserMedia(wish);
    } catch (err) {
      problem = err;
      if (err instanceof DOMException && err.name === 'NotAllowedError') break;
    }
  }
  throw new Error(explain(problem));
}

// Without a camera or a microphone you can still join with the other one
export async function openMedia(kind: CallKind) {
  const video = picture('user');
  const stream = await request(kind === 'voice'
    ? [{ audio: sound }]
    : [{ audio: sound, video }, { audio: sound }, { video }]);
  return {
    audio: stream.getAudioTracks()[0] ?? null,
    video: stream.getVideoTracks()[0] ?? null
  };
}

export const openCamera = async (facing: Facing) =>
  (await request([{ video: picture(facing) }])).getVideoTracks()[0];

export const openMicrophone = async () =>
  (await request([{ audio: sound }])).getAudioTracks()[0];
