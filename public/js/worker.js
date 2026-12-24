// Heavy sound work away from the interface.
import { synth } from './music.js';
import { analyzeBeats } from './beat.js';
import { mix, songGain } from './sound.js';

export const jobs = {
  synth: ({ id, beats }) => synth(id, beats),
  beats: ({ left, right, rate }) => ({ ...analyzeBeats([left, right], rate), gain: songGain(left) }),
  mix,
};

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data: { n, job, args } }) => {
    try {
      const r = jobs[job](args);
      self.postMessage({ n, r }, [r.left?.buffer, r.right?.buffer].filter(Boolean));
    } catch (e) {
      self.postMessage({ n, error: String(e?.message || e) });
    }
  };
}
