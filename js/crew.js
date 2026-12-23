// Spreads work over several processor cores. `work`: { name: function(job, tell) }.
// Without workers (or where they fail) everything is done right here.
// most: the largest number of helpers; fewer need less memory.
export function makeCrew(work, spawn = null, most = 4) {
  const size = spawn ? Math.max(1, Math.min(most, navigator.hardwareConcurrency || 2)) : 0;
  const idle = [];
  const all = new Set();

  // One job in a helper; null if the helper is broken.
  function away(helper, message, tell) {
    return new Promise((resolve, reject) => {
      helper.onmessage = ({ data }) => {
        if (data.part !== undefined) tell(data.part);
        else if (data.error) reject(Object.assign(new Error(data.error), { own: data.own }));
        else resolve({ done: data.done });
      };
      helper.onerror = (event) => {
        event?.preventDefault?.();
        resolve(null);
      };
      helper.postMessage(message);
    });
  }

  return {
    size: Math.max(1, size),
    // Shares out a list, in more parts than helpers: progress shows, and a slow part
    // does not hold up the others.
    split(list, parts = 3 * Math.max(1, size)) {
      const n = Math.min(parts, list.length);
      return Array.from({ length: n }, (_, k) => list.filter((_, i) => i % n === k));
    },
    // One result per job, in order. `shared` is added to each job, but sent only once
    // to each helper. tell(0..1) is told how much of everything is done.
    async run(name, jobs, tell = () => {}, shared = {}) {
      const results = [];
      const parts = jobs.map(() => 0);
      const say = (k) => (part) => {
        parts[k] = Math.max(parts[k], part);
        tell(parts.reduce((a, b) => a + b, 0) / jobs.length);
      };
      const here = (k) => (results[k] = work[name]({ ...shared, ...jobs[k] }, say(k)));
      let next = 0;
      let failed = false;
      const turn = async () => {
        let helper = idle.pop();
        if (!helper) all.add((helper = spawn()));
        let first = true;
        while (next < jobs.length && !failed) {
          const k = next++;
          const answer = await away(helper, { name, job: jobs[k], ...(first ? { shared } : {}) }, say(k)).catch((error) => {
            failed = true;
            throw error;
          });
          first = false;
          if (answer) results[k] = answer.done;
          else {
            helper.terminate();
            all.delete(helper);
            here(k);
            say(k)(1);
            return turn();
          }
          say(k)(1);
        }
        idle.push(helper);
      };
      if (size > 1 && jobs.length > 1) await Promise.all(Array.from({ length: Math.min(size, jobs.length) }, turn));
      else {
        for (let k = 0; k < jobs.length; k++) {
          here(k);
          say(k)(1);
        }
      }
      return results;
    },
    close() {
      for (const helper of all) helper.terminate();
      all.clear();
      idle.length = 0;
    },
  };
}
