// SPDX-License-Identifier: MIT
// Exercises the exact content-addressed editor loaded by the public page.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";

const page = new URL("../codeplug/index.html", import.meta.url);
const entry = new URL(readFileSync(page,"utf8").match(/<script type="module" src="([^"]+\/js\/editor\/app\.js[^"]*)"/)[1],page);
const load = path => import(new URL("../"+path,entry));
const fmt = await load("codeplug/rt950-format.js");
const { RT950, blankNative, nativeBytes, imageFromNative, imageToNative, modelToNative, rt950Problems } = fmt;
const { empty, newChannel, newContact, decode, encode, validate } = await load("codeplug/model.js");
const { setKind } = await load("codeplug/channelmodes.js");
const { CpsSerial } = await load("codeplug/transport.js");
const { Rt950Protocol, RT950_CMD, RT950_OP: OP } = await load("codeplug/rt950-transport.js");
const { CodeplugImage } = await load("codeplug/image.js");
const { crc32, concat, u16le, u32le } = await load("flasher/bytes.js");
const { frame, parseFrames } = await load("flasher/link.js");
const { FakeCpsRadio } = await load("codeplug/fakecps.js");
const { openFile, saveBytes, secretFreeBytes, tftpBytes } = await load("editor/files.js");
const { channelForm, columns, bulkColumns } = await load("editor/views.js");
const fixture = new Uint8Array(readFileSync(new URL("fixtures/rt950-native-default.bin",import.meta.url)));
const FEATURES = "RT950_CPS,FM,DMR,M17,P25,YSF,DSTAR,AM_RX";
const le32 = n => Uint8Array.of(n,n>>>8,n>>>16,n>>>24);
const le16 = n => Uint8Array.of(n,n>>>8);
const reject = status => {throw Object.assign(new Error("radio rejection"),{status});};

function populated(count=11) {
 const m=decode(imageFromNative(fixture));
 Object.assign(m.general,{dmrId:334551,radioName:"XE1POC",rt950DstarCall:"XE1POC",rt950VfoCount:3,rt950ActiveVfo:2,rt950ChannelA:1});
 m.modeSettings[2]={unitId:123456};m.modeSettings[6]={src:"XE1POC",down:"",up:""};m.modeSettings[7]={src:"XE1POC"};
 for(let i=0;i<count;i++)m.contacts.push(newContact({number:i+1,name:`Target ${i+1}`,id:i+1,type:i%2?"private":"group",timeslot:i%3}));
 for(let i=0;i<count;i++){
  const mode=i%11,c=newChannel({number:i+1,name:`CH ${i+1}`,rxHz:446000000,txHz:446000000,power:3,squelch:3});
  if(mode>=1&&mode<=3){setKind(m,c,5);c.rt950NativeMode=mode;}
  if(mode===4)setKind(m,c,7);
  if(mode===5||mode===6){setKind(m,c,0,"dmr");c.rt950Inverted=mode===6;c.txHz=441000000;}
  if(mode===7)setKind(m,c,2);
  if(mode===8||mode===10){setKind(m,c,6);Object.assign(c.params,{dt:mode===10?3:2,txDgid:42,rxDgid:21});}
  if(mode===9){setKind(m,c,9);c.params.ur="CQCQCQ";}
  if([5,6,7].includes(mode))c.contact=m.contacts[i];
  if(mode===4)c.params.can=7;
  m.channels.push(c);
 }
 m.zones=[{name:"All modes",slot:7,channels:m.channels.slice(0,80)}];
 return m;
}

class NativeRadio {
 constructor(raw=fixture){this.raw=raw.slice();this.generation=0;this.token=41;this.upload=null;this.commands=[];this.commits=0;this.aborts=0;this.reads=0;this.lostAck=false;this.badAck=false;}
 async request(cmd,q){
  this.commands.push([cmd,q[0]]);
  assert.equal(cmd,RT950_CMD,"native protocol must never access generic flash");
  switch(q[0]){
   case OP.INFO:return concat(le16(1),le16(512),le32(RT950.size),le32(this.generation),le32(crc32(this.raw)),le16(990),Uint8Array.of(3,10),le16(128),le16(192));
   case OP.READ:{this.reads++;const a=u32le(q,1),n=u16le(q,5);return concat(le32(a),this.raw.subarray(a,a+n));}
   case OP.BEGIN:if(u32le(q,9)!==this.generation)return reject(8);this.upload={raw:new Uint8Array(u32le(q,1)),crc:u32le(q,5),offset:0};return le32(this.token);
   case OP.WRITE:{
    if(!this.upload||u32le(q,1)!==this.token)return reject(9);
    const a=u32le(q,5),data=q.subarray(9),u=this.upload;
    if(a===u.offset){u.raw.set(data,a);u.offset+=data.length;}
    else assert.deepEqual(data,u.raw.subarray(a,a+data.length),"only identical prior block may retry");
    if(this.failWrite)return reject(6);
    if(this.lostAck&&!this.didLose){this.didLose=true;throw new Error("no answer");}
    return le32(u.offset+(this.badAck?2:0));
   }
   case OP.COMMIT:if(!this.upload||u32le(q,1)!==this.token)return reject(9);
    assert.equal(this.upload.offset,RT950.size);assert.equal(crc32(this.upload.raw),this.upload.crc);
    if(this.failCommit)return reject(7);
    this.raw=this.upload.raw;this.upload=null;this.generation++;this.commits++;return concat(le32(this.generation),le32(crc32(this.raw)));
   case OP.ABORT:this.upload=null;this.aborts++;return new Uint8Array();
   case OP.CLOSE: this.upload=null;return new Uint8Array();
   default:return reject(4);
  }
 }
 stream(){
  const radio=this;
  return {buf:new Uint8Array(),clear(){this.buf=new Uint8Array();},take(n){const b=this.buf.slice(0,n);this.buf=this.buf.slice(n);return b;},async close(){},async write(bytes){
   const f=parseFrames(bytes)[0];assert.ok(f,"only framed requests accepted");
   let payload;
   if(f.cmd===2)payload=new TextEncoder().encode(`proto=1\nboard=RT950\nfeatures=${FEATURES}\ngit=test\n`);
   else if(f.cmd===0x0b)payload=new Uint8Array(28).fill(17);
   else payload=await radio.request(f.cmd,f.payload);
   this.buf=concat(this.buf,frame(f.cmd|0x80,f.seq,concat(Uint8Array.of(0),payload)));
  }};
 }
}

test("native defaults match the firmware-generated ABI fixture byte for byte",()=>{
 assert.deepEqual(blankNative(),fixture);
 const image=imageFromNative(fixture),m=decode(image);
 assert.equal(m.vfo.length,3);assert.equal(m.vfo[2].rxHz,144390000);
 assert.deepEqual(rt950Problems(m),[]);
 assert.deepEqual(nativeBytes(encode(m)),fixture);
 assert.deepEqual(imageToNative(image),fixture);
});

test("main editor round-trips all 990 channel/contact slots, modes, zones and reserved bytes",()=>{
 const m=populated(990);
 m.zones=Array.from({length:10},(_,i)=>({name:`Zone ${i+1}`,slot:i,channels:m.channels.slice(i*80,i*80+80)}));
 let raw=modelToNative(m);
 raw[200]=0xa1;raw[256+93]=0xb2;raw[256+120]=0xc3;raw[RT950.zoneOffset+20]=0xd4;
 const reopened=decode(imageFromNative(raw));
 assert.equal(reopened.channels.length,990);assert.equal(reopened.contacts[989].number,990);
 assert.deepEqual(nativeBytes(encode(reopened)),raw);
 assert.equal(validate(reopened,{features:FEATURES}).filter(x=>x.level==="error").length,0,"native modes do not consume the generic 4 KiB settings area");
 assert.deepEqual(reopened.channels.slice(0,11).map(c=>c.rt950NativeMode),Array.from({length:11},(_,i)=>i));
 assert.equal(reopened.channels[8].params.rxDgid,21);assert.equal(reopened.channels[10].params.dt,3);
 assert.equal(reopened.channels[4].params.can,7);assert.equal(reopened.contacts[1].timeslot,1);
 assert.equal(reopened.general.rt950ChannelA,1);assert.equal(reopened.modeSettings[2].unitId,123456);
 reopened.channels[989].name="Last updated";const changed=modelToNative(reopened);
 assert.equal(changed[200],0xa1);assert.equal(changed[256+93],0xb2);assert.equal(changed[256+120],0xc3);assert.equal(changed[RT950.zoneOffset+20],0xd4);
 if(process.env.RT950_FIXTURE_OUT)writeFileSync(process.env.RT950_FIXTURE_OUT,changed);
});

test("native file open/save and browser drafts retain the native payload and VFO settings",async()=>{
 const raw=modelToNative(populated()),image=imageFromNative(raw);
 for(const bytes of [raw,saveBytes(image),secretFreeBytes(image)]){
  const result=await openFile("rt950.bin",bytes);
  assert.equal(result.board,"rt950");assert.deepEqual(nativeBytes(result.image),raw);
 }
 assert.throws(()=>tftpBytes(image),/TFTP/);
});

test("changing a shared contact updates every native TX target while preserving zone slots",()=>{
 const m=decode(imageFromNative(modelToNative(populated())));
 m.channels[6].contact=m.channels[5].contact;
 m.channels[5].contact.id=999;m.channels[5].contact.type="private";m.channels[5].contact.timeslot=2;
 const after=decode(imageFromNative(modelToNative(m)));
 assert.equal(after.channels[5].contact.id,999);assert.equal(after.channels[6].contact.id,999);
 assert.equal(after.channels[6].contact.type,"private");assert.equal(after.channels[6].contact.timeslot,2);
 assert.equal(after.zones[0].slot,7);
});

test("unsupported options are rejected before transmission to the radio",()=>{
 for(const [change,pattern] of [
  [m=>m.rxLists.push({name:"RX",contacts:[]}),/rxLists/],
  [m=>m.channels[8].params.dt=0,/YSF DN/],
  [m=>m.channels[10].params.txDgid=100,/DG-ID/],
  [m=>m.channels[4].txHz=441000000,/simplex/],
  [m=>m.channels[5].power=9,/LOW/],
  [m=>m.channels[5].rxHz=520000010,/digital RX/],
  [m=>m.channels[5].dmrPrivacy=2,/dmrPrivacy/],
  [m=>m.channels[7].params.squelch=1,/talkgroup filtering/],
  [m=>m.channels[9].params.rpt1="W1AW   B",/D-STAR/],
  [m=>m.general.rt950ChannelB=990,/startup channel/],
  [m=>m.channels[0].aniType=1,/aniType/],
  [m=>m.channels[8].rt950SourceCall="BAD CALL",/source callsign/],
  [m=>m.channels[4].params.dest="A B",/M17 destination/],
  [m=>m.channels[0].rxTone="D023N",/identical RX\/TX DCS/],
 ]){const m=populated();change(m);assert.throws(()=>modelToNative(m),pattern);}
});

test("RT950 channel UI exposes supported controls and leaves normal-radio choices intact",()=>{
 const m=populated(),native=channelForm(m,x=>x,{features:FEATURES}),normal=channelForm(empty(),x=>x);
 for(const key of ["rxList","dmrPrivacy","dmrPrivacyKey","vox","dmo","aniType","crcRejects"]){assert.ok(!native.some(f=>f.key===key),key);assert.ok(normal.some(f=>f.key===key),`normal ${key}`);}
 assert.deepEqual(native.find(f=>f.key==="power").options(m.channels[8]).map(([n])=>n),[3]);
 assert.deepEqual(native.find(f=>f.key==="k6.dt").options(m.channels[8]).map(([n])=>n),[2,3]);
 assert.ok(native.some(f=>f.key==="k6.rxDgid"));assert.ok(native.some(f=>f.key==="rt950Busy"));
 assert.ok(!columns("channels",m,x=>x).some(c=>c.key==="rxList"));
 assert.ok(!bulkColumns("channels",m,x=>x,{rows:[m.channels[5]]}).some(c=>c.key.startsWith("bulk")));
});

test("RT950 ignores hidden mode fields when saving channels and VFOs",()=>{
 const m=populated(),fields=channelForm(m,x=>x,{features:FEATURES+",RT950_ADV_RX,RT950_ADV_TX"});
 const field=key=>fields.find(f=>f.key===key);
 const mode=field("mode"),first=field("rt950First"),spacing=field("rt950Spacing");
 const hidden=fields.filter(f=>f.key?.startsWith("rt950")&&f.type==="text"&&f.key!=="rt950SourceCall");
 for(const c of [m.channels[5],m.channels[0],m.vfo[0],m.channels[9]]){
  const before={...c};
  for(const f of hidden){
   assert.equal(f.show(c),false,f.key);
   for(const raw of ["","0","bad"])assert.equal(f.parse(c,f.key,raw),undefined,f.key);
  }
  spacing.set(c,0);
  assert.deepEqual(c,before);
 }
 const c=m.channels[0];
 for(const choice of ["rt-rx11","rt-rx12","rt-rx13","rt-rx14","rt-rx15","rt-rx16","dmr"]){
  mode.set(c,choice);
  c.rt950First=0;
  assert.equal(first.show(c),false);
  assert.equal(first.parse(c,first.key,""),undefined);
  assert.equal(first.parse(c,first.key,"9999"),undefined);
  assert.equal(c.rt950First,0);
 }
 assert.doesNotThrow(()=>encode(m));
});

test("RT950 fixed Tier III plan follows the edited base and defaults the optional first channel to 1",()=>{
 const m=populated(),c=m.channels[0],fields=channelForm(m,x=>x);
 const field=key=>fields.find(f=>f.key===key);
 const first=field("rt950First"),spacing=field("rt950Spacing"),base=field("rt950Base");
 field("mode").set(c,"rt-rx14");
 assert.equal(first.show(c),false);
 assert.equal(first.show(c,()=>"438000000"),true);
 assert.equal(spacing.show(c,()=>"438000000"),true);
 assert.equal(base.parse(c,base.key,"438000000"),undefined);
 assert.equal(first.show(c,()=>""),false);
 for(const raw of ["0","4095","1.5","bad"])assert.equal(first.parse(c,first.key,raw),"editor.err.range");
 for(const raw of ["1","4094","73","  ",""]){
  assert.equal(first.parse(c,first.key,raw),undefined);
  spacing.set(c,4);
  const saved=decode(encode(m)).channels[0];
  assert.equal(saved.rt950First,Number(raw.trim()||"1"));
  assert.equal(saved.rt950Spacing,4);
 }
 assert.equal(base.parse(c,base.key,""),undefined);
 assert.equal(first.parse(c,first.key,"4095"),undefined);
 spacing.set(c,0);
 assert.equal(c.rt950First,1);
 assert.equal(c.rt950Spacing,4);
});

test("RT950 form labels and help are translated in both editor pages",()=>{
 for(const path of ["../codeplug/index.html","../en/codeplug/index.html"]){
  const html=readFileSync(new URL(path,import.meta.url),"utf8");
  const strings=JSON.parse(html.match(/id="i18n">(.+?)<\/script>/s)[1]);
  const t=key=>strings[key]??key;
  for(const f of channelForm(populated(),t)){
   for(const label of [f.label,f.help])if(typeof label==="string")assert.doesNotMatch(label,/^editor\.rt950\./,path);
  }
 }
});

test("framed main CPS identifies, reads, writes, and verifies native RT950 without generic flash commands",async(t)=>{
 const radio=new NativeRadio(),transport=new CpsSerial(radio.stream(),{cable:true});t.after(()=>transport.close());
 const found=await transport.identify([]);assert.equal(found.radio.id,"rt950");
 const image=await transport.read(),m=decode(image);m.general.radioName="XE1POC";
 const result=await transport.write(encode(m),image);
 await transport.verify(encode(m),result.plan);await transport.finish();
 assert.equal(radio.commits,1);assert.equal(decode(imageFromNative(radio.raw)).general.radioName,"XE1POC");
 assert.ok(radio.commands.every(([cmd])=>cmd===0x30));assert.equal(transport.fast,null);
 assert.equal((await transport.plan(encode(m),image)).bytes,0);
});

test("native transfers retry one lost block acknowledgment, reject stale generation and abort failed commits",async()=>{
 const radio=new NativeRadio(),p=new Rt950Protocol(radio);const old=await p.read();const m=decode(old);m.general.radioName="TEST";const want=encode(m);
 radio.lostAck=true;await p.write(want,old);assert.equal(radio.commits,1);assert.equal(radio.didLose,true);
 m.general.radioName="TEST2";radio.generation++;await assert.rejects(()=>p.write(encode(m),old),/changed since/);assert.equal(radio.commits,1);
 await p.read();radio.failCommit=true;await assert.rejects(()=>p.write(encode(m),old),/validation failed/);assert.equal(radio.aborts,1);assert.equal(radio.commits,1);
});

test("cancelled or malformed transfers never commit",async()=>{
 for(const kind of ["cancel","badAck","failWrite"]){
  const radio=new NativeRadio(),p=new Rt950Protocol(radio),old=await p.read(),m=decode(old);m.general.radioName="TEST";
  const ctl=new AbortController();radio[kind]=true;
  await assert.rejects(()=>p.write(encode(m),old,{signal:ctl.signal,progress:()=>{if(kind==="cancel")ctl.abort();}}));
  assert.equal(radio.commits,0);assert.equal(radio.aborts,1);assert.deepEqual(radio.raw,fixture);
 }
});

test("a native file cannot be accidentally written through a normal radio's raw flash transport",async()=>{
 const fake=new FakeCpsRadio(),p=new CpsSerial(fake.stream());
 await assert.rejects(()=>p.plan(imageFromNative(fixture),CodeplugImage.blank()),/only be written/);
 await assert.rejects(()=>p.write(imageFromNative(fixture),CodeplugImage.blank()),/only be written/);
 assert.deepEqual(fake.writes,[]);assert.equal(fake.commits,0);
});

test("RT950 monitors are RX-only, survive edits and require a capable radio",async()=>{
 const m=populated(), features=FEATURES+",RT950_ADV_RX";
 const fields=channelForm(m,x=>x,{features}),find=k=>fields.find(f=>f.key===k);
 const mode=find("mode"),old=channelForm(m,x=>x,{features:FEATURES}).find(f=>f.key==="mode");
 const list=[...m.channels.slice(0,4),m.vfo[0]];
 for(const [i,c] of list.entries()) {
  const key="rt-rx"+(11+i%4);
  assert.ok(!old.options(c).some(([v])=>v===key));
  assert.ok(mode.options(c).some(([v])=>v===key));
  mode.set(c,key);
  assert.equal(mode.get(c),key);
  assert.ok(c.rxOnly&&find("rxOnly").disabled(c));
  find("rxOnly").set(c,false);
  assert.ok(c.rxOnly);
  c.rt950Group=9;
  if(i<2)c.rt950Ran=7;
  if(i===2)c.rt950Nac=0x293;
  if(i===3)Object.assign(c,{rt950First:1,rt950Base:438000000,rt950Spacing:3});
 }
 const image=encode(m),restored=decode(image);
 assert.deepEqual(restored.channels.slice(0,4).map(c=>c.rt950NativeMode),[11,12,13,14]);
 assert.equal(restored.vfo[0].rt950NativeMode,11);
 assert.equal(restored.channels[0].rt950Ran,7);
 assert.equal(restored.channels[2].rt950Nac,0x293);
 assert.equal(restored.channels[3].rt950Base,438000000);
 assert.equal(restored.contacts[3].id,4);
 assert.ok(restored.channels.slice(0,4).every(c=>c.rxOnly&&c.rt950Group===9));
 assert.deepEqual(nativeBytes(encode(restored)),nativeBytes(image));
 const radio=new NativeRadio(),legacy=new Rt950Protocol(radio);
 await assert.rejects(legacy.plan(image),/update the firmware/);
 assert.ok(!radio.commands.some(([,op])=>op===OP.BEGIN));
 const current=new Rt950Protocol(radio,true),prior=await current.read();
 const result=await current.write(image,prior);
 await current.verify(image,result.plan);
 const c=m.channels[0];
 c.rt950Ran=64;assert.throws(()=>encode(m),/RAN/);c.rt950Ran=0;
 c.rxOnly=false;assert.throws(()=>encode(m),/RX-only/);c.rxOnly=true;
 m.channels[3].rt950First=0;assert.throws(()=>encode(m),/Tier III/);
 mode.set(c,"dmr");assert.equal(mode.get(c),"dmr");assert.equal(find("rt950Ran").show(c),false);
 if(process.env.RT950_ADV_OUT)writeFileSync(process.env.RT950_ADV_OUT,nativeBytes(image));
});

test("Advanced TX is opt-in, pins site and identity, and is blocked before BEGIN on RX-only images",async()=>{
 const m=populated(), features=FEATURES+",RT950_ADV_RX,RT950_ADV_TX";
 const fields=channelForm(m,x=>x,{features}),find=k=>fields.find(f=>f.key===k);
 for(const [i,c] of m.channels.slice(0,4).entries()){
  find("mode").set(c,"rt-rx"+(11+i));
  assert.equal(c.rxOnly,true);
  assert.ok(find("dmrId").show(c));
  assert.ok(!find("rxOnly").disabled(c));
  find("rxOnly").set(c,false);
  assert.equal(c.rxOnly,false);
  Object.assign(c,{rxHz:438000000,txHz:433000000,dmrId:123,rt950Group:9});
  if(i<2)c.rt950Ran=7;
  if(i===2)Object.assign(c,{rt950Wacn:0xa4c21,rt950Sysid:0x123,rt950Nac:0x293,rt950TxNac:0x294});
  if(i===3)Object.assign(c,{rt950Syscode:0xb003,rt950Base:433000000,rt950First:1,rt950Spacing:3});
 }
 const image=encode(m),restored=decode(image);
 assert.ok(restored.channels.slice(0,4).every(c=>!c.rxOnly&&c.dmrId===123&&c.rt950Group===9));
 assert.equal(restored.channels[2].rt950Wacn,0xa4c21);
 assert.equal(restored.channels[2].rt950Sysid,0x123);
 assert.equal(restored.channels[2].rt950TxNac,0x294);
 assert.equal(restored.channels[3].rt950Syscode,0xb003);
 assert.deepEqual(nativeBytes(encode(restored)),nativeBytes(image));
 const radio=new NativeRadio();
 await assert.rejects(new Rt950Protocol(radio,true,false).plan(image),/update the firmware/);
 assert.ok(!radio.commands.some(([,op])=>op===OP.BEGIN));
 const current=new Rt950Protocol(radio,true,true), prior=await current.read();
 const result=await current.write(image,prior);
 await current.verify(image,result.plan);
 for(const [i,key,value,re] of [[0,"dmrId",0,/unit ID/],[1,"dmrId",0xfff0,/unit ID/],
    [2,"rt950Wacn",0xbee00,/WACN/],[2,"rt950Nac",0xf7e,/NAC/],
    [3,"rt950Syscode",0,/system code/],[3,"rt950Base",0,/base/],[3,"txHz",438000000,/uplink/]]){
  const c=m.channels[i],old=c[key];c[key]=value;
  assert.throws(()=>encode(m),re);
  c[key]=old;
 }
 if(process.env.RT950_TX_OUT)writeFileSync(process.env.RT950_TX_OUT,nativeBytes(image));
});

test("Rosa 1.50b round-trips extended digital RX and keeps the original TX bands",()=>{
 const m=populated(), fields=channelForm(m,x=>x,{features:FEATURES+",RT950_ADV_RX"});
 const setMode=fields.find(f=>f.key==="mode").set;
 for(const [i,hz] of [18000000,392400000,852450000,999000000].entries()){
  const c=m.channels[i];
  setMode(c,"rt-rx"+(11+i));
  Object.assign(c,{rxHz:hz,txHz:hz,rt950Group:9});
  if(i===3)Object.assign(c,{rt950Base:852462500,rt950First:1,rt950Spacing:3});
 }
 const d=m.channels[5];
 Object.assign(d,{rxOnly:true,rxHz:852462500,txHz:852462500});
 const image=encode(m), read=decode(image);
 assert.deepEqual(read.channels.slice(0,4).map(c=>c.rxHz),[18000000,392400000,852450000,999000000]);
 assert.equal(read.channels[3].rt950Base,852462500);
 assert.equal(read.channels[5].rxHz,852462500);
 assert.ok([0,1,2,3,5].every(i=>read.channels[i].rxOnly));
 assert.deepEqual(nativeBytes(encode(read)),nativeBytes(image));
 d.rxOnly=false;
 assert.throws(()=>encode(m),/RX-only/);
 d.rxOnly=true;
 for (const hz of [17999990,999000010,852462501]){
  d.rxHz=hz;
  assert.throws(()=>encode(m),/digital RX/);
 }
});

test("Keep unedited high-power and D-STAR echo memories when saving a different RX channel",()=>{
 const native=modelToNative(populated());
 const dmr=256+5*128, star=256+9*128;
 native[dmr+2]=2;
 native.set(new TextEncoder().encode("       E"),star+46);
 const m=decode(imageFromNative(native));
 const rx=m.channels[6];
 Object.assign(rx,{rxOnly:true,rxHz:852450000,txHz:852450000});
 const saved=nativeBytes(encode(m));
 for(const off of [dmr,star])assert.deepEqual(saved.slice(off,off+96),native.slice(off,off+96));
 m.channels[9].params.ur="OTHER";
 assert.throws(()=>encode(m),/D-STAR/);
});

test("Rosa 1.50e UWV1 keeps VFO, TMO/DMO, HF, CB and expanded UHF channel pairs",()=>{
 const m=populated(),fields=channelForm(m,x=>x,{features:FEATURES+",RT950_ADV_RX,RT950_ADV_TX"});
 const field = k=>fields.find(f=>f.key===k);
 for (const [i,hz] of [392400000,999000000].entries()){
  const c=m.channels[i+2];
  field("mode").set(c,"rt-rx"+(15+i));
  Object.assign(c,{rxHz:hz,txHz:999000000});
  assert.ok(c.rxOnly && field("rxOnly").disabled(c));
  field("rxOnly").set(c,false);
  assert.ok(c.rxOnly);
 }
 Object.assign(m.channels[0],{rxHz:27185000,txHz:26965000,bw:12.5,txTone:null,rxOnly:false});
 Object.assign(m.channels[1],{rxHz:150000,txHz:392400000,tagTx:false});
 Object.assign(m.channels[5],{rxHz:500000000,txHz:510000000});
 Object.assign(m.vfo[1],{rxHz:999000000,txHz:999000000,rxOnly:true});
 const b=nativeBytes(encode(m)), r=decode(imageFromNative(b));
 assert.deepEqual(r.channels.slice(0,4).map(c=>c.rxHz),[27185000,150000,392400000,999000000]);
 assert.equal(r.vfo[1].rxHz,999000000);
 assert.equal(r.channels[5].txHz,510000000);
 assert.deepEqual(r.channels.slice(2,4).map(c=>c.rt950NativeMode),[15,16]);
 assert.deepEqual(nativeBytes(encode(r)),b);
 r.channels[3].rxOnly=false;
 assert.throws(()=>encode(r),/TETRA requires RX-only/);
 r.channels[3].rxOnly=true;
 r.channels[1].rxHz=150010;
 assert.throws(()=>encode(r),/1 kHz/);
 r.channels[1].rxHz=150000;
 r.channels[0].txHz=26995000;
 assert.throws(()=>encode(r),/TX and RX|needs RX/);
});

test("Rosa downloads use the published release digest as a cache key",async (t)=>{
 const root=new URL("../flash/rt950/",import.meta.url);
 const {assets}=JSON.parse(readFileSync(new URL("edition.json",root),"utf8"));
 const {webImage}=await import(new URL("rosa.js",root));
 const stop=new Error("stop before fetching");
 const seen=[];
 t.mock.method(globalThis,"fetch",(url,options)=>{
   assert.equal(options.credentials,"omit");
   assert.equal(options.cache,"no-store");
   const prefix=new URL("rosa/1.50e/",root).pathname;
   assert.ok(url.pathname.startsWith(prefix));
   const key=url.pathname.slice(prefix.length);
   assert.equal(url.search,"?sha256="+assets[key].sha256);
   seen.push(key);
   throw stop;
 });
 for(const lang of ["es","en"])await assert.rejects(()=>webImage(lang),e=>e===stop);
 assert.deepEqual(seen.sort(),Object.keys(assets).filter(k=>k.endsWith(".btf")).sort());
});
