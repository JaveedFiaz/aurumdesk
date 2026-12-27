// A steady beat. Browsers slow down the timers of a page in the background, but not those of a worker.
setInterval(() => postMessage(0), 1000);
