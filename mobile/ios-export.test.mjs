// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";

const source = fs.readFileSync(new URL("./ios-export.js", import.meta.url), "utf8");

function fixture({reply = {result: null}, href = "blob:http://localhost/1", download = "backup.bin"} = {}) {
  const messages = [];
  const alerts = [];
  let ordinaryClicks = 0;
  const window = {
    webkit: {messageHandlers: {nativeExport: {postMessage(message) {
      messages.push(message);
      queueMicrotask(() => window.__iosExport.receive({id: message.id, ...reply}));
    }}}},
  };
  class Anchor {
    constructor() { this.href = href; this.download = download; }
    hasAttribute(name) { return name === "download" && this.download !== undefined; }
    click() { ordinaryClicks++; }
  }
  const context = {
    window, HTMLAnchorElement: Anchor,
    fetch: async () => ({arrayBuffer: async () => Uint8Array.of(1, 2, 3).buffer}),
    btoa, DOMException, Uint8Array, setTimeout, clearTimeout, queueMicrotask,
    alert: message => alerts.push(message),
  };
  vm.runInNewContext(source, context);
  return {window, Anchor, messages, alerts, ordinaryClicks: () => ordinaryClicks};
}

test("iOS blob downloads are exported through the share-sheet bridge", async () => {
  const f = fixture();
  new f.Anchor().click();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.messages.length, 1);
  assert.equal(f.messages[0].op, "export");
  assert.equal(f.messages[0].name, "backup.bin");
  assert.equal(f.messages[0].data, "AQID");
  assert.equal(f.ordinaryClicks(), 0);
});

test("native export errors surface to the user", async () => {
  const f = fixture({reply: {error: "Export cancelled."}});
  new f.Anchor().click();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(f.alerts, ["Export cancelled."]);
});

test("ordinary links keep their normal click behaviour", async () => {
  const f = fixture({href: "https://example.com/", download: undefined});
  new f.Anchor().click();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.messages.length, 0);
  assert.equal(f.ordinaryClicks(), 1);
});
