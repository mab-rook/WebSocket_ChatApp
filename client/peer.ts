import type { CallSignal, IceServer } from '../types/events.d.ts';

interface Tracks {
  audio: MediaStreamTrack | null;
  video: MediaStreamTrack | null;
}

interface Options {
  ice: IceServer[];
  // Of every two people the one who joined last makes the offers. With only
  // one side offering, two offers can never cross.
  offers: boolean;
  direction: RTCRtpTransceiverDirection;
  tracks: () => Tracks;
  send: (signal: CallSignal) => void;
  changed: () => void;
}

export type Peer = ReturnType<typeof createPeer>;

// The connection to one other person. Sound and picture each get a line when it
// opens, even if there is nothing to send yet, so that turning on a camera later
// only has to swap the track.
export function createPeer({ ice, offers, direction, tracks, send, changed }: Options) {
  const pc = new RTCPeerConnection({ iceServers: ice });
  const stream = new MediaStream();
  let queue = Promise.resolve();
  let round = 0;
  let retry = 0;
  let cap = { bitrate: 1_500_000, scale: 1 };

  // one thing at a time, in the order it came in
  function enqueue(job: () => Promise<void>) {
    queue = queue.then(() => (pc.signalingState === 'closed' ? undefined : job())).catch((err) => {
      if (pc.signalingState !== 'closed') console.error(err);
    });
  }

  async function attach(transceiver: RTCRtpTransceiver) {
    const kind = transceiver.receiver.track.kind as keyof Tracks;
    transceiver.direction = direction;
    await transceiver.sender.replaceTrack(tracks()[kind]);
  }

  function offer() {
    enqueue(async () => {
      round += 1;
      await pc.setLocalDescription(await pc.createOffer({ iceRestart: round > 1 }));
      send({ round, description: pc.localDescription as CallSignal['description'] });
      retryUnlessConnected();
    });
  }

  function retryUnlessConnected() {
    clearTimeout(retry);
    if (!offers || ['connected', 'closed'].includes(pc.connectionState)) return;
    const waits: Partial<Record<RTCPeerConnectionState, number>> = { failed: 1000, disconnected: 4000 };
    retry = window.setTimeout(offer, waits[pc.connectionState] ?? 12_000);
  }

  function applyCap() {
    enqueue(async () => {
      for (const { sender, receiver } of pc.getTransceivers()) {
        const settings = sender.getParameters();
        if (receiver.track.kind !== 'video' || !settings.encodings?.length) continue;
        settings.encodings[0].maxBitrate = cap.bitrate;
        settings.encodings[0].scaleResolutionDownBy = cap.scale;
        await sender.setParameters(settings);
      }
    });
  }

  pc.addEventListener('track', ({ track }) => {
    stream.addTrack(track);
    changed();
  });
  pc.addEventListener('icecandidate', ({ candidate }) => {
    if (candidate) send({ candidate: candidate.toJSON() });
  });
  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'connected') applyCap();
    retryUnlessConnected();
    changed();
  });

  if (offers) {
    for (const kind of ['audio', 'video']) pc.addTransceiver(kind, { direction });
    enqueue(async () => { await Promise.all(pc.getTransceivers().map(attach)); });
    offer();
  }

  return {
    stream,
    connected: () => pc.connectionState === 'connected',

    receive(signal: CallSignal) {
      enqueue(async () => {
        const { description, candidate } = signal;
        if (description?.type === 'offer' && !offers) {
          await pc.setRemoteDescription(description);
          await Promise.all(pc.getTransceivers().map(attach));
          await pc.setLocalDescription();
          send({
            round: signal.round,
            description: pc.localDescription as CallSignal['description']
          });
        } else if (description?.type === 'answer') {
          // an answer to an offer that has been replaced since
          if (signal.round !== round || pc.signalingState !== 'have-local-offer') return;
          await pc.setRemoteDescription(description);
        } else if (candidate && pc.remoteDescription) {
          await pc.addIceCandidate(candidate);
        }
      });
    },

    refresh() {
      enqueue(async () => { await Promise.all(pc.getTransceivers().map(attach)); });
    },

    limit(bitrate: number, scale: number) {
      if (bitrate === cap.bitrate && scale === cap.scale) return;
      cap = { bitrate, scale };
      if (pc.connectionState === 'connected') applyCap();
    },

    // after the server lost track of us there may be an offer that went nowhere
    nudge() {
      if (offers && pc.connectionState !== 'connected') offer();
    },

    close() {
      clearTimeout(retry);
      pc.close();
    }
  };
}
