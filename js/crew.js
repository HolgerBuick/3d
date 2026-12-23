// Spreads work over several processor cores. `work`: { name: function(job) }.
// Without workers (or where they fail) everything is done right here.
export function makeCrew(work, spawn = null) {
  const size = spawn ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2)) : 1;

  function away(name, job) {
    return new Promise((resolve, reject) => {
      const helper = spawn();
      const finish = (action, value) => {
        helper.terminate();
        action(value);
      };
      helper.onmessage = ({ data }) => (data.error ? finish(reject, new Error(data.error)) : finish(resolve, { done: data.done }));
      helper.onerror = () => finish(resolve, null);
      helper.postMessage({ name, job });
    });
  }

  return {
    size,
    // Shares out a list, as evenly as possible.
    split: (list) => Array.from({ length: Math.max(1, Math.min(size, list.length)) }, (_, k) => list.filter((_, i) => i % size === k)),
    // One result per job, in order. The last job is done here.
    async run(name, jobs) {
      const others = jobs.slice(0, -1).map((job) => (size > 1 ? away(name, job) : Promise.resolve(null)));
      const settled = Promise.allSettled(others);
      const own = jobs.length ? work[name](jobs.at(-1)) : null;
      const results = [];
      for (const [k, { status, value, reason }] of (await settled).entries()) {
        if (status === 'rejected') throw reason;
        results.push(value ? value.done : work[name](jobs[k]));
      }
      if (jobs.length) results.push(own);
      return results;
    },
  };
}
