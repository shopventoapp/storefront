import { gzipSync } from "node:zlib";

// What a guest's browser downloads before the first tap in the booking widget.
const limits = { initial: 180_000, loader: 10_000 };
const html = await Bun.file("out/embed/booking/index.html").text();
const scripts = new Set(
  [...html.matchAll(/<script\b[^>]*>/gi)]
    .map(([tag]) => tag)
    .filter((tag) => !/\bnomodule\b/i.test(tag))
    .flatMap((tag) => tag.match(/\bsrc="([^"?]+)/)?.[1] ?? []),
);
async function gzip(path: string) {
  return gzipSync(await Bun.file(`out${path}`).bytes()).length;
}
let initial = 0;
for (const path of scripts) initial += await gzip(path);
const loader = await gzip("/embed/loader.js");
console.log(
  `Embed JavaScript, gzip: initial ${initial} of ${limits.initial} bytes in ${scripts.size} files, loader ${loader} of ${limits.loader} bytes.`,
);
// No scripts at all means the export or its markup changed, not a small widget.
if (!scripts.size || initial > limits.initial || loader > limits.loader) {
  console.error(
    "Embed payload check failed. Load new code after the guest picks an offer.",
  );
  process.exit(1);
}
