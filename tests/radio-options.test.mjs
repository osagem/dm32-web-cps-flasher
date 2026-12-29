// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const html = readFileSync(new URL("../en/codeplug/index.html",import.meta.url),"utf8");
const base = new URL("../"+html.match(/static\/cps\/[a-f0-9]+\/js\//)[0],import.meta.url);
const {decode,empty,encode,newChannel,validate} = await import(new URL("codeplug/model.js",base));
const {setKind} = await import(new URL("codeplug/channelmodes.js",base));
const {channelForm} = await import(new URL("editor/views.js",base));
test("DM32 settings and four quick messages round-trip and clear", () => {
 const m = empty();
 const values = { splashSeconds:10, hideClock:true, fmBusy:true, tmoLock:true, quickMsg0:"Ontvangen", quickMsg1:"Onderweg", quickMsg2:"Ter plaatse", quickMsg3:"x".repeat(32) };
 Object.assign(m.general, values);
 const r = decode(encode(m));
 for(const [k,v] of Object.entries(values)) assert.equal(r.general[k],v);
 r.general.quickMsg0=null;
 assert.equal(decode(encode(r)).general.quickMsg0,null);
 for(const [k,v] of [["quickMsg0","x".repeat(33)],["quickMsg1","a\nb"],["splashSeconds",11]]) {
  r.general[k]=v;
  assert.ok(validate(r).some(e=>e.field===k));
 }
});
test("P25 Soft ID retains its bit through a codeplug round trip", () => {
 const m=empty(), c=newChannel({number:1,name:"P25",rxHz:145670000,txHz:145670000});
 m.channels.push(c);
 setKind(m,c,2);
 const field=channelForm(m,k=>k).find(f=>f.key==="softId");
 field.set(c,true);
 assert.equal(field.get(decode(encode(m)).channels[0]),true);
});
