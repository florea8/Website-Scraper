import { test } from "node:test";
import assert from "node:assert/strict";
import http from "http";
import { scrapeDomain } from "./scraper.js";

const cases = [
  {
    name: "BigCommerce",
    real: { html: '<img src="https://cdn11.bigcommerce.com/s-abc123/logo.png">' },
    lookalike: { html: '<a href="https://www.bigcommerce.com/apps/">BigCommerce app</a>' },
  },
  {
    name: "Hotjar",
    real: { html: "<script>h._hjSettings={hjid:1,hjsv:6};</script>" },
    lookalike: { html: "<script>var bots = /headless|hotjar|httrack/;</script>" },
  },
  {
    name: "Segment",
    real: { html: '<script>t.src="https://cdn.segment.com/analytics.js/v1/"+key;</script>' },
    lookalike: { html: "<script>rudderanalytics.load(KEY, URL);</script>" },
  },
  {
    // the same snippet on sites that serve the library from their own domain
    name: "Segment",
    real: { html: "<script>analytics.SNIPPET_VERSION = '4.1.0';</script>" },
    lookalike: { html: "<script>analytics.load('key');</script>" },
  },
  {
    name: "Tidio",
    real: { html: '<script src="//code.tidio.co/abc123.js" async></script>' },
    lookalike: { html: '<link rel="alternate" href="//www.tidio.com/fr/">' },
  },
  {
    name: "Ruby on Rails",
    real: { html: '<meta name="csrf-param" content="authenticity_token" />' },
    // Passenger also serves Node.js and Python apps
    lookalike: { html: "", headers: { Server: "nginx + Phusion Passenger(R) 6.0" } },
  },
  {
    name: "Phusion Passenger",
    real: { html: "", headers: { Server: "nginx + Phusion Passenger(R) 6.0" } },
    lookalike: { html: "<p>Phusion Passenger</p>" },
  },
];

async function detectedNames({ html, headers }) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, headers);
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { technologies } = await scrapeDomain(`127.0.0.1:${server.address().port}`);
  server.close();
  return technologies.map((t) => t.name);
}

for (const { name, real, lookalike } of cases) {
  test(`${name} is detected from its own code, not from lookalikes`, async () => {
    assert.ok((await detectedNames(real)).includes(name), "missed the real thing");
    assert.ok(!(await detectedNames(lookalike)).includes(name), "matched the lookalike");
  });
}
