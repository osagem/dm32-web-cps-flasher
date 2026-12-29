// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("published CPS offers D-STAR and reopens a simplex memory as D-STAR", async () => {
 const html = readFileSync(new URL("../en/codeplug/index.html", import.meta.url), "utf8");
 const labels = JSON.parse(html.match(/id="i18n">(.+?)<\/script>/s)[1]);
 const root = new URL("../" + html.match(/static\/cps\/[a-f0-9]+\/js\//)[0], import.meta.url);
 const {channelForm} = await import(new URL("editor/views.js", root));
 const {decode, empty, encode, newChannel} = await import(new URL("codeplug/model.js", root));
 const m = empty(), c = newChannel({number:1, name:"Simplex", rxHz:145670000, txHz:145670000});
 m.channels.push(c);
 const mode = (model, features) => channelForm(model, k=>labels[k]??k, {features}).find(f=>f.key==="mode");
 const offered = (model, features) => mode(model,features).options(model.channels[0]).some(([id,label])=>id==="k9" && label==="D-STAR");
 assert.ok(offered(m, null));
 assert.ok(offered(m, "FM,DSTAR"));
 assert.ok(!offered(m, "FM,DMR"));
 mode(m, "FM,DSTAR").set(c, "k9");
 c.params.ur = "CQCQCQ";
 const read = decode(encode(m));
 assert.equal(read.channels[0].kind,9);
 assert.equal(read.channels[0].params.ur,"CQCQCQ");
 assert.ok(offered(read,"FM,DMR"));
});
