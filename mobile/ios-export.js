// SPDX-License-Identifier: MIT
// iOS WKWebView file export: the editor saves backups, codeplugs and CSV files through blob: links, which WKWebView
// cannot download by itself, so the anchor click is handed to the app's share sheet (ios/Sources/App.swift) instead.
(() => {
  "use strict";
  const native = window.webkit?.messageHandlers?.nativeExport;
  if (!native) return;
  const pending = new Map();
  let sequence = 0;
  const exportError = message => new DOMException(message, "NetworkError");
  function call(name, data, timeout = 120000) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { pending.delete(id); reject(exportError("Native file export timed out")); }, timeout);
      pending.set(id, {resolve, reject, timer});
      try { native.postMessage({id, op: "export", name, data}); }
      catch (e) { clearTimeout(timer); pending.delete(id); reject(e); }
    });
  }
  const encode = bytes => {
    let raw = "";
    for (let i = 0; i < bytes.length; i += 8192)
      raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(raw);
  };
  window.__iosExport = {receive(msg) {
    const p = pending.get(msg.id);
    if (!p) return;
    clearTimeout(p.timer); pending.delete(msg.id);
    if (msg.error) p.reject(exportError(msg.error));
    else p.resolve(msg.result);
  }};
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function() {
    if (!this.href.startsWith("blob:") || !this.hasAttribute("download")) return click.apply(this, arguments);
    const name = this.download || "codeplug.bin";
    fetch(this.href).then(r => r.arrayBuffer()).then(buffer => {
      if (buffer.byteLength > 32 * 1024 * 1024) throw exportError("Export exceeds 32 MiB");
      return call(name, encode(new Uint8Array(buffer)));
    }).catch(e => alert(e.message));
  };
})();
