// allows `limit` requests per key in every window (0 = unlimited);
// the returned function gives the seconds to wait, or 0 when the request may proceed
export function createRateLimiter(limit, windowMs = 60_000, now = Date.now) {
  const counts = new Map();
  let windowEnd = 0;

  return (key) => {
    if (!limit) return 0;
    if (now() >= windowEnd) {
      // all keys share one window, so clearing it also keeps the map from growing forever
      counts.clear();
      windowEnd = now() + windowMs;
    }
    const count = counts.get(key) ?? 0;
    if (count >= limit) return Math.ceil((windowEnd - now()) / 1000);
    counts.set(key, count + 1);
    return 0;
  };
}

// behind a proxy every connection comes from the proxy, which appends the visitor's address to X-Forwarded-For;
// only that last entry can be trusted, the ones before it are sent by the visitor
export function clientAddress(req, trustProxy) {
  const forwarded = trustProxy && req.headers["x-forwarded-for"]?.split(",").at(-1).trim();
  return forwarded || req.socket.remoteAddress;
}
