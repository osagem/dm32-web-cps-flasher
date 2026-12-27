// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC
// RT95CP01 is the RT-950 Pro's native, versioned configuration. The common editor
// model is used unchanged; its RadioFoundry byte layout is never sent to this radio.
// A native snapshot follows a projected common image in exported .bin files. Keeping
// the native records also preserves unknown/reserved bytes and all 990 digital modes,
// without squeezing them into RadioFoundry's 4 KiB channel-mode settings area.

import { CodeplugImage, CODEPLUG_SPAN } from "./image.js";
// The model supplies its factories and standard-image encoder after imports.
// Keeping this edge explicit makes the site's offline bundler acyclic as well.
let empty, newChannel, newContact, numberAll, refNumber, encode, decode;
export function configureRt950Model(api) {
	({ empty, newChannel, newContact, numberAll, refNumber, encode, decode } = api);
}
import { parseTone } from "./fields.js";

export const RT950 = Object.freeze({ version: 1, size: 129280, header: 256, record: 128,
	channels: 990, vfos: 3, zones: 10, zoneRecord: 192, zoneChannels: 80,
	vfoOffset: 126976, zoneOffset: 127360, trailer: CODEPLUG_SPAN });
const MAGIC = "RT95CP01";
const CTCSS = [670,693,719,744,770,797,825,854,885,915,948,974,1000,1035,1072,1109,1148,1188,1230,1273,1318,1365,1413,1462,1514,1567,1598,1622,1655,1679,1713,1738,1773,1799,1835,1862,1899,1928,1966,1995,2035,2065,2107,2181,2257,2291,2336,2418,2503,2541];
const DCS = [19,21,22,25,26,30,35,39,41,43,44,53,57,58,59,60,76,77,78,82,85,89,90,92,99,101,106,109,110,114,117,122,124,133,138,147,149,150,163,164,165,166,169,170,173,177,179,181,182,185,188,198,201,205,213,217,218,227,230,233,238,244,245,249,265,266,267,275,281,282,293,294,298,300,301,306,308,309,310,323,326,334,339,342,346,358,373,390,394,404,407,409,410,428,434,436,451,458,467,473,474,476,483,492];
const u16 = (b, p) => b[p] | (b[p + 1] << 8);
const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0;
const put16 = (b, p, v) => { b[p] = v; b[p + 1] = v >>> 8; };
const put32 = (b, p, v) => { put16(b, p, v); put16(b, p + 2, v >>> 16); };
const text = (b, p, n) => String.fromCharCode(...b.subarray(p, p + n)).replace(/[\0\xff].*$/, "").trimEnd();
const putText = (b, p, n, value) => { if (text(b, p, n) === value) return; b.fill(0, p, p + n); for (let i = 0; i < value.length; i++) b[p + i] = value.charCodeAt(i); };
const integer = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const ascii = (s, n) => typeof s === "string" && s.length <= n && /^[\x20-\x7e]*$/.test(s);
const rfBand = (hz) => hz >= 136000000 && hz <= 174000000 ? 1 : hz >= 400000000 && hz <= 520000000 ? 2 : 0;
// Native receive paths are independent of factory TX calibration.
const cbCenter = hz => integer(hz,26965000,27405000) && (hz-26965000)%10000===0 &&
    ![26995000,27045000,27095000,27145000,27195000].includes(hz);
const nativeRx = (hz,mode) => wideDigitalRx(hz) ||
    (mode>=1 && mode<=3 && integer(hz,150000,17999999) && hz%(mode===1?1000:10)===0);
const wideDigitalRx = hz => integer(hz,18000000,999000000) && hz%10===0;
const analogRx = (hz) => Number.isInteger(hz) && [[136000000,174000000],[220000000,260000000],[300000000,390000000],[400000000,520000000]].some(([lo,hi])=>hz>=lo&&hz<=hi);
const channelAddress = (i) => RT950.header + i * RT950.record;

function nativeOffset(bytes) {
	for (const offset of [RT950.trailer, 0]) {
		if (bytes.length >= offset + RT950.size && text(bytes, offset, 8) === MAGIC) return offset;
	}
	return -1;
}

export const isRt950Image = (bytes) => nativeOffset(bytes) >= 0;

export function nativeBytes(image) {
	const bytes = image.bytes || image;
	const offset = nativeOffset(bytes);
	if (offset < 0) throw new Error("RT-950 Pro: missing RT95CP01 configuration.");
	const b = bytes.slice(offset, offset + RT950.size);
	if (u16(b, 8) !== RT950.version || u16(b, 10) !== RT950.header || u16(b, 12) !== RT950.record ||
		u16(b, 14) !== RT950.channels || u16(b, 16) !== RT950.zones || u16(b, 18) !== RT950.zoneRecord || u32(b, 20) !== RT950.size)
		throw new Error("RT-950 Pro: unsupported configuration version or record sizes.");
	return b;
}

export function blankNative() {
	const b = new Uint8Array(RT950.size);
	putText(b, 0, 8, MAGIC);
	for (const [p, v] of [[8,1],[10,RT950.header],[12,RT950.record],[14,RT950.channels],[16,RT950.zones],[18,RT950.zoneRecord]]) put16(b,p,v);
	put32(b,20,RT950.size); put16(b,66,20); b[68]=1; b[70]=2;
	put16(b,72,0x293); b[74]=1; b[75]=1;
	for (let i=0;i<3;i++) put16(b,78+i*2,0xffff);
	for (let i=0;i<RT950.channels+RT950.vfos;i++) {
		const a=channelAddress(i); b.fill(0xff,a+29,a+33); b[a+24]=1; b[a+25]=1; b[a+28]=3; put16(b,a+20,0x293); put16(b,a+22,0xffff);
		if(i>=RT950.channels){const v=i-RT950.channels,hz=[146520000,446000000,144390000][v];b[a]=1;put32(b,a+4,hz);put32(b,a+8,hz);putText(b,a+56,16,`VFO ${"ABC"[v]}`);}
	}
	for (let i=0;i<RT950.zones;i++) b.fill(0xff,RT950.zoneOffset+i*RT950.zoneRecord+32,RT950.zoneOffset+(i+1)*RT950.zoneRecord);
	return b;
}

function tone(b, a, tx) {
	const ci = b[a + (tx ? 30 : 29)], di=b[a+(tx?32:31)];
	if (ci < CTCSS.length) return (CTCSS[ci]/10).toFixed(1);
	if (di < DCS.length) return `D${DCS[di].toString(8).padStart(3,"0")}${b[a+33] & (tx?2:1) ? "I" : "N"}`;
	return "";
}

function toneIndex(value) {
	const t = parseTone(value);
	if (t === "") return [0xff,0xff,0];
	if (t?.startsWith("D")) { const i=DCS.indexOf(parseInt(t.slice(1,4),8)); return i < 0 ? null : [0xff,i,t.endsWith("I")?1:0]; }
	const i=CTCSS.indexOf(Math.round(Number(t)*10));
	return t && i >= 0 ? [i,0xff,0] : null;
}

export function hasAdvancedRx(b,txOnly=false) {
	for (let a = RT950.header; a < RT950.zoneOffset; a += RT950.record)
		if ((b[a] & 1) && b[a+1] >= 11 && (!txOnly || !(b[a] & 2))) return true;
	return false;
}

function nativeMode(c) {
	if (!c.kind && c.mode === "dmr" && c.rt950NativeMode >= 11) return c.rt950NativeMode;
	if (!c.kind) return c.mode === "dmr" ? (c.rt950Inverted ? 6 : 5) : 0;
	return ({2:7,5:[2,3].includes(c.rt950NativeMode)?c.rt950NativeMode:1,6:c.params?.dt === 3 ? 10 : 8,7:4,9:9})[c.kind];
}

function readChannel(b, a, number, contacts) {
	if (!(b[a]&1)) return null;
	const mode=b[a+1];
	if(mode>16)throw new Error("RT-950 Pro: unsupported native channel mode.");
	const kind=({1:5,2:5,3:5,4:7,7:2,8:6,9:9,10:6})[mode] || 0;
	const c=newChannel({number,name:text(b,a+56,16),rxHz:u32(b,a+4),txHz:u32(b,a+8),
		mode:mode===5||mode===6||mode>=11||kind ? "dmr":"fm",kind,power:[3,6,9][b[a+2]]??3,
		bw:b[a+3]?25:12.5,rxOnly:!!(b[a]&2),allSkip:!(b[a]&8),zoneSkip:!(b[a]&8),
		squelch:b[a+28],rxTone:tone(b,a,false),txTone:tone(b,a,true),dmrId:u32(b,a+12),
		colorCode:b[a+24],timeslot:b[a+25],rt950Busy:!!(b[a]&16),rt950Inverted:mode===6,
		rt950SourceCall:text(b,a+36,10),rt950NativeMode:mode});
	if (mode >= 11) {
		if (b[a] & 4) throw new Error("RT-950 Pro: invalid monitor permissions.");
		c.rt950Group = u32(b,a+16);
		if (mode <= 12) c.rt950Ran = b[a+91];
		if (mode === 13) {
			c.rt950Nac = u16(b,a+22);
			c.rt950TxNac = u16(b,a+20);
			c.rt950Wacn = u32(b,a+92) >>> 12;
			c.rt950Sysid = u32(b,a+92) & 4095;
		}
		if (mode === 14) c.rt950Syscode = u32(b,a+92);
		if (mode === 14) {
			c.rt950Base = u32(b,a+120);
			c.rt950First = u16(b,a+124);
			c.rt950Spacing = b[a+126];
		}
		return c;
	}
	const cn=u16(b,a+88);
	c.contact=contacts.find(x=>x.number===cn) || null;
	if (!c.contact && (mode===5||mode===6||mode===7) && u32(b,a+16)) {
		c.rt950Target={id:u32(b,a+16),type:b[a]&4?"private":"group",name:text(b,a+72,16)};
	}
	if (kind) { c.tagTx=!(b[a]&2); c.baseOwn=true; c.system=null; c.fallback=null; }
	if (kind===2) c.params={squelch:0,rxNac:u16(b,a+22)===0xffff?0xf7e:u16(b,a+22),txNac:u16(b,a+20),aes:false,keyId:0};
	if (kind===6) c.params={dt:mode===10?3:2,narrow:false,rxDgid:b[a+90],txDgid:b[a+26],dest:"ALL"};
	if (kind===7) c.params={can:b[a+27],dest:text(b,a+46,10).replace(/^@ALL$/,"ALL")||"ALL"};
	if (kind===9) c.params={ur:text(b,a+46,10)||"CQCQCQ",rpt1:"",rpt2:""};
	return c;
}

export function decodeRt950Image(image) {
	const b=nativeBytes(image), m=empty();
	m.base=image; m.rt950={raw:b};
	m.general.radioName=text(b,28,10); m.general.dmrId=u32(b,24);
	m.general.rt950DstarCall=text(b,48,8); m.general.rt950TxEnable=!!(b[68]&1);
	m.general.rt950VfoCount=b[70]; m.general.rt950ActiveVfo=b[69];
	for(let i=0;i<3;i++)m.general[`rt950Channel${"ABC"[i]}`]=u16(b,78+i*2)===0xffff?0:u16(b,78+i*2)+1;
	m.modeSettings={2:{unitId:u32(b,84)},6:{src:text(b,38,10),down:"",up:""},7:{src:text(b,56,10)}};
	for (let i=0;i<RT950.channels;i++) {
		const a=channelAddress(i)+96;
		if (b[a]&1) m.contacts.push(newContact({number:i+1,name:text(b,a+8,16),id:u32(b,a+4),type:b[a]&2?"private":"group",timeslot:b[a+1]}));
	}
	for(let i=0;i<RT950.channels;i++){const c=readChannel(b,channelAddress(i),i+1,m.contacts);if(c)m.channels.push(c);}
	m.vfo=Array.from({length:RT950.vfos},(_,i)=>readChannel(b,RT950.vfoOffset+i*RT950.record,null,m.contacts));
	for(let i=0;i<RT950.zones;i++){
		const a=RT950.zoneOffset+i*RT950.zoneRecord,name=text(b,a,16),n=u16(b,a+16);
		if(!name&&!n)continue;
		if(n>RT950.zoneChannels)throw new Error("RT-950 Pro: invalid zone membership count.");
		m.zones.push({name,slot:i,channels:Array.from({length:n},(_,j)=>{const id=u16(b,a+32+j*2)+1;return m.channels.find(c=>c.number===id)||id;})});
	}
	return m;
}

const unsupportedLists=["rxLists","dtmfContacts","aprs","systems","keyring"];
const unsupportedChannel=["vox","rxList","aprs","dmrPrivacy","dmrPrivacyKey","dmrAesKid","dmo","roam","aliasTs1","aliasTs2","useLocation","sfr","sfrA","sfrB","toneBurst","aniType","aniSend","aniId","aniDecode","crcRejects","acceptBadCrc","noBeep","noEco"];

// Return actionable errors before beginning any flash transaction. Never silently
// omit a feature which the RT-950 firmware does not implement.
export function rt950Problems(m, original=m.rt950?.raw) {
	// Existing digital power / YOURCALL settings may exceed the editor's
	// capabilities. Only allow verbatim preservation, never a new setting.
	const unchangedNative = c => {
		if (!original || original.length!==RT950.size) return false;
		const i=c.number==null?m.vfo.indexOf(c):c.number-1;
		if (!integer(i,0,(c.number==null?RT950.vfos:RT950.channels)-1)) return false;
		const address=c.number==null?RT950.vfoOffset+i*RT950.record:channelAddress(i);
		return JSON.stringify(c)===JSON.stringify(readChannel(original,address,c.number,m.contacts));
	};
	const out=[];
	const bad=(table,item,field,detail)=>out.push({level:"error",table,item,field,code:"rt950",params:{detail}});
	const g=m.general;
	for(const [list,max] of [["channels",RT950.channels],["contacts",RT950.channels],["zones",RT950.zones]])
		if(m[list].length>max)bad(list,null,null,`${list}: maximum ${max}.`);
	for(const list of unsupportedLists)if(m[list]?.length)bad(list,null,null,`${list} are not supported by RT-950 Pro.`);
	if(m.iddb?.count)bad("iddb",null,null,"The downloadable DMR ID database is not supported by RT-950 Pro.");
	if(!ascii(g.radioName||"",10))bad("general",null,"radioName","Radio name/callsign: at most 10 printable ASCII characters.");
	if(!integer(g.dmrId||0,0,0xffffff))bad("general",null,"dmrId","DMR ID must be 0–16777215.");
	for(const [name,value,n] of [["D-STAR callsign",g.rt950DstarCall||"",8],["YSF callsign",m.modeSettings?.[6]?.src||"",10],["M17 callsign",m.modeSettings?.[7]?.src||"",9]])
		if(!ascii(value,n))bad("general",null,null,`${name}: at most ${n} printable ASCII characters.`);
	if(!integer(m.modeSettings?.[2]?.unitId||0,0,0xffffff))bad("general",null,"unitId","P25 unit ID must be 0–16777215.");
	if(m.modeSettings?.[6]?.down||m.modeSettings?.[6]?.up)bad("general",null,null,"YSF repeater routing callsigns are not supported; use simplex.");
	if(!/^[A-Za-z0-9/.-]{0,9}$/.test(m.modeSettings?.[7]?.src||""))bad("general",null,null,"M17 callsign must use the M17 alphabet, up to 9 characters.");
	for(let i=0;i<3;i++){
		const n=g[`rt950Channel${"ABC"[i]}`];
		if(n!=null&&(!integer(n,0,990)||(n&&!m.channels.some(c=>c.number===n))))bad("general",null,null,`VFO ${"ABC"[i]} startup channel must exist, or be 0 for VFO mode.`);
	}
	if(g.rt950VfoCount!=null&&![2,3].includes(g.rt950VfoCount))bad("general",null,null,"RT-950 supports 2 or 3 active VFOs.");
	if(g.rt950ActiveVfo!=null&&!integer(g.rt950ActiveVfo,0,(g.rt950VfoCount||2)-1))bad("general",null,null,"Active VFO must be among the enabled VFOs.");
	if(m.rt950&&m.vfo.some(c=>!c))bad("general",null,null,"RT-950 requires a valid configuration for all three VFOs.");
	const defaults=empty().general;
	for(const [key,value]of Object.entries(g)){
		if(["radioName","dmrId"].includes(key)||key.startsWith("rt950"))continue;
		if(value!=null&&JSON.stringify(value)!==JSON.stringify(defaults[key])&&value!==""&&value!==0&&value!==false)
			bad("general",null,key,`Radio setting ${key} is not supported by RT-950 Pro.`);
	}
	for(const c of [...m.channels,...m.vfo.filter(Boolean)]){
		const label=c.number?`Channel ${c.number}`:"VFO",mode=nativeMode(c),tx=c.kind?c.tagTx!==false:!c.rxOnly,p=c.params||{};
		if(!ascii(c.name||"",16))bad("channels",c,"name",`${label}: name must be at most 16 printable ASCII characters.`);
		if(mode>=11) {
			if (mode>=15 && tx) bad("channels",c,"rxOnly",label + " TETRA requires RX-only.");
			if (!integer(mode,11,16) || c.contact || c.rt950Target)
				bad("channels",c,"mode",label + " requires a group ID in place of a contact.");
			if (!integer(c.rt950Group ?? 0, 0, mode===14 ? 0xffffff : 0xffff))
				bad("channels",c,"rt950Group",label + " has an invalid talkgroup.");
			if (tx) {
				if (!integer(c.dmrId,1,mode<=12 ? 0xffef : mode===14 ? 0xfffdff : 0xfffffe) ||
					!integer(c.rt950Group,1,mode===14 ? 0xfffdff : 0xffff))
					bad("channels",c,"dmrId",label + " needs an explicit unit ID and group for TX. Otherwise keep RX-only.");
				if (c.txHz % 10 || (mode>=13 && c.txHz===c.rxHz))
					bad("channels",c,"txHz",label + " needs a 10 Hz step and trunking requires a separate control uplink.");
				if (mode===13 && (!integer(c.rt950Wacn,1,0xfffff) || (c.rt950Wacn>>>8)===0xbee ||
					!integer(c.rt950Sysid,1,0xfff) || c.rt950Sysid===10 ||
					![c.rt950Nac,c.rt950TxNac].every(n=>integer(n,0,4095)&&![0xf7e,0xf7f].includes(n))))
					bad("channels",c,"rt950Wacn",label + " needs a TX-capable P25 WACN, system ID and exact RX and TX NAC.");
				if (mode===14 && (!integer(c.rt950Syscode,1,65535) || !(c.rt950Syscode&3) || !c.rt950Base))
					bad("channels",c,"rt950Syscode",label + " needs a Tier III system code including PAR and a fixed mobile TX base.");
			}
			if (mode<=12 && !integer(c.rt950Ran ?? 0,0,63))
				bad("channels",c,"rt950Ran",label + " needs an NXDN RAN from 0 to 63.");
			if (mode===13 && (c.rt950Nac ?? 0xffff)!==0xffff && !integer(c.rt950Nac,0,4095))
				bad("channels",c,"rt950Nac",label + " needs a valid P25 control NAC.");
			if (mode===14 && (c.rt950Base ?? 0)!==0 &&
				(!wideDigitalRx(c.rt950Base) || (tx && !rfBand(c.rt950Base)) ||
				!integer(c.rt950First,1,4094) || !integer(c.rt950Spacing,0,7)))
				bad("channels",c,"rt950Base",label + " needs a valid Tier III base, first channel and spacing.");
			if (c.rxHz % 10) bad("channels",c,"rxHz",label + " needs a 10 Hz tuning step.");
		}
		if(mode==null)bad("channels",c,"mode",`${label}: this digital mode is not supported by RT-950 Pro.`);
		if(c.number!=null&&!integer(c.number,1,RT950.channels))bad("channels",c,"number",`${label}: channel slot must be 1–990.`);
		const cb = mode===0 && c.number!=null && cbCenter(c.rxHz) && cbCenter(c.txHz);
		if (tx && cb && (c.bw!==12.5 || c.txTone)) bad("channels",c,"txHz",label + " CB requires narrow FM without TX tones.");
		if (!tx && mode<4) {
			if (!nativeRx(c.rxHz,mode)) bad("channels",c,"rxHz",label + " requires AM or SSB below 18 MHz. AM uses 1 kHz steps. RX range is 0.150–999 MHz.");
		} else if (mode>=4 && !tx) {
			if (!wideDigitalRx(c.rxHz)) bad("channels",c,"rxHz",label + " needs a digital RX frequency from 18 to 999 MHz in 10 Hz steps.");
		} else if ((!cb && !analogRx(c.rxHz)) || (mode>=4 && !rfBand(c.rxHz))) {
			bad("channels",c,"rxHz",label + (mode>=4 ? " requires RX-only for digital RX outside 136–174 and 400–520 MHz." : " needs RX within 136–174, 220–260, 300–390 or 400–520 MHz."));
		}
		if(tx&&!cb&&(!rfBand(c.txHz)||rfBand(c.txHz)!==rfBand(c.rxHz)))bad("channels",c,"txHz",`${label}: TX and RX must be in the same supported VHF/UHF band.`);
		if(tx&&mode>=1&&mode<=3)bad("channels",c,"rxOnly",`${label}: AM/SSB are receive-only.`);
		if(tx&&mode>=4&&mode<11&&mode!==5&&mode!==6&&c.txHz!==c.rxHz)bad("channels",c,"txHz",`${label}: this digital mode currently requires simplex operation.`);
		if(![0,1,3,6,9,10].includes(c.power))bad("channels",c,"power",`${label}: select Low, Mid or High power.`);
		if(mode>=4&&tx&&c.power>=6&&!unchangedNative(c))bad("channels",c,"power",`${label}: digital TX currently uses calibrated LOW power only.`);
		if(![12.5,25].includes(c.bw))bad("channels",c,"bw",`${label}: bandwidth must be 12.5 or 25 kHz.`);
		if(!integer(c.squelch??0,0,9))bad("channels",c,"squelch",`${label}: native squelch must be 0–9.`);
		if(!integer(c.colorCode??1,0,15)||!integer(c.timeslot??1,1,2))bad("channels",c,"colorCode",`${label}: color code must be 0–15 and timeslot 1 or 2.`);
		if(!integer(c.dmrId||0,0,0xffffff))bad("channels",c,"dmrId",`${label}: source ID must be 0–16777215.`);
		if(!ascii(c.rt950SourceCall||"",mode===9?8:mode===4?9:10))bad("channels",c,null,`${label}: invalid source callsign.`);
		if(mode===4&&!/^[A-Za-z0-9/.-]{0,9}$/.test(c.rt950SourceCall||""))bad("channels",c,null,`${label}: invalid M17 source callsign.`);
		const sourceCall=c.rt950SourceCall||(mode===4?m.modeSettings?.[7]?.src:mode===9?g.rt950DstarCall:m.modeSettings?.[6]?.src)||g.radioName||"";
		if(mode===4&&sourceCall&&!/^[A-Za-z0-9/.-]{1,9}$/.test(sourceCall))bad("channels",c,null,`${label}: M17 source callsign must be 1–9 letters, digits, slash, dash or dot, without spaces.`);
		if([8,9,10].includes(mode)&&sourceCall&&!(mode===9?/^[A-Za-z0-9/]{1,8}$/:/^[A-Za-z0-9/]{1,10}$/).test(sourceCall))bad("channels",c,null,`${label}: source callsign must contain letters, digits or slash (D-STAR max 8; YSF max 10).`);
		if(c.tot&&c.tot!==60)bad("channels",c,"tot",`${label}: digital TX uses the firmware's 60-second timeout.`);
		for(const f of unsupportedChannel)if(c[f])bad("channels",c,f,`${label}: ${f} is not supported by RT-950 Pro.`);
		for(const f of ["rxTone","txTone"])if(!toneIndex(c[f]))bad("channels",c,f,`${label}: ${f} is not in the RT-950 Pro CTCSS/DCS table.`);
		if(c.system!=null||c.fallback)bad("channels",c,"system",`${label}: trunking and fallback systems are not supported.`);
		if(p.aes||p.des||p.keyId)bad("channels",c,"keyId",`${label}: encrypted calls are not supported.`);
		if(c.kind===6){
			if(!integer(p.txDgid??0,0,99))bad("channels",c,"txDgid",`${label}: DG-ID must be 0–99.`);
			if(![2,3].includes(p.dt))bad("channels",c,"dt",`${label}: select YSF DN (V/D Mode 2) or VW.`);
			if(p.narrow)bad("channels",c,"narrow",`${label}: narrow YSF deviation is not supported in TX.`);
			if(!integer(p.rxDgid??0,0,99))bad("channels",c,"rxDgid",`${label}: RX DG-ID must be 0–99 (0 accepts all).`);
			if(p.dest&&p.dest!=="ALL")bad("channels",c,"dest",`${label}: YSF TX currently calls ALL.`);
		}
		if(c.kind===9&&!unchangedNative(c)&&((p.rpt1&&p.rpt1!=="DIRECT")||(p.rpt2&&p.rpt2!=="DIRECT")||(p.ur&&p.ur!=="CQCQCQ")))
			bad("channels",c,"ur",`${label}: D-STAR currently supports simplex CQCQCQ / DIRECT only.`);
		if(c.kind===7&&!integer(p.can??0,0,15))bad("channels",c,"can",`${label}: M17 CAN must be 0–15.`);
		if(c.kind===7&&!/^(?:ALL|@ALL|[A-Za-z0-9/.-]{1,9})$/.test(p.dest||"ALL"))bad("channels",c,"dest",`${label}: invalid M17 destination callsign.`);
		if(mode===0&&(toneIndex(c.rxTone)?.[1]!==0xff||toneIndex(c.txTone)?.[1]!==0xff)&&c.rxTone!==c.txTone)
			bad("channels",c,"rxTone",`${label}: RT-950 currently requires identical RX/TX DCS codes and polarity.`);
		if(c.kind===2){
			const source=c.dmrId||m.modeSettings?.[2]?.unitId||g.dmrId||0,target=c.contact||c.rt950Target;
			if(tx&&(source===0xffffff||(target?.type==="private"&&target.id===0xffffff)))bad("channels",c,"contact",`${label}: P25 unit IDs must not use reserved FFFFFF.`);
			if(p.squelch)bad("channels",c,"squelch",`${label}: P25 talkgroup filtering is not supported; select normal NAC squelch.`);
			if(!integer(p.txNac??0x293,0,0xfff)||[0xf7e,0xf7f].includes(p.txNac))bad("channels",c,"txNac",`${label}: TX NAC must be 000–FFF, excluding the receive wildcard values.`);
			if(!integer(p.rxNac??0xf7e,0,0xfff)&&p.rxNac!==0xffff)bad("channels",c,"rxNac",`${label}: invalid RX NAC.`);
		}
		if(c.kind===2&&c.contact?.type!=="private"&&(c.contact?.id||c.rt950Target?.id||0)>0xffff)bad("channels",c,"contact",`${label}: P25 talkgroup must be 0–65535.`);
		if(c.rt950Target&&(!integer(c.rt950Target.id,0,0xffffff)||!ascii(c.rt950Target.name||"",16)))bad("channels",c,"contact",`${label}: invalid native TX target.`);
		if(c.contact&&(typeof c.contact!=="object"||!m.contacts.includes(c.contact)))bad("channels",c,"contact",`${label}: select an existing contact.`);
	}
	for(const c of m.contacts){
		if(!integer(c.number,1,RT950.channels)||!integer(c.id,1,0xffffff)||!["group","private"].includes(c.type)||!ascii(c.name,16)||!integer(c.timeslot??0,0,2))
			bad("contacts",c,null,"RT-950 contacts require slot 1–990, ID 1–16777215, a group/private type and an ASCII name up to 16 characters.");
	}
	for(const z of m.zones){
		if(!ascii(z.name,16)||z.channels.length>RT950.zoneChannels)bad("zones",z,null,"RT-950 zones hold up to 80 channels and a 16-character ASCII name.");
		if(new Set(z.channels).size!==z.channels.length)bad("zones",z,"channels","A channel may appear only once in each zone.");
		if(z.channels.some(c=>typeof c!=="object"||!m.channels.includes(c)))bad("zones",z,"channels","Zone contains a missing channel.");
	}
	return out;
}

function writeChannel(b,a,c,m){
	// Contact slots occupy +96..119 independently, even when this channel is empty.
	if(!c){b[a]&=~1;return;}
	const mode=nativeMode(c),p=c.params||{},target=c.contact||c.rt950Target,
		tx=c.kind?c.tagTx!==false:!c.rxOnly;
	b[a]=(b[a]&0xe0)|1|(tx?0:2)|(target?.type==="private"?4:0)|(!c.allSkip&&!c.zoneSkip?8:0)|(c.rt950Busy?16:0);
	b[a+1]=mode;b[a+2]=c.power>=9?2:c.power>=6?1:0;b[a+3]=c.bw===25?1:0;
	put32(b,a+4,c.rxHz);put32(b,a+8,c.txHz);put32(b,a+12,c.dmrId||0);put32(b,a+16,target?.id||0);
	put16(b,a+20,p.txNac??0x293);put16(b,a+22,[0xf7e,0xf7f].includes(p.rxNac)?0xffff:p.rxNac??0xffff);
	if (mode >= 11) put32(b,a+16,c.rt950Group ?? 0);
	if (mode === 11 || mode === 12) b[a+91] = c.rt950Ran ?? 0;
	if (mode === 13) {
		put16(b,a+22,c.rt950Nac ?? 0xffff);
		put16(b,a+20,c.rt950TxNac ?? 0x293);
		put32(b,a+92,((c.rt950Wacn ?? 0)<<12) | (c.rt950Sysid ?? 0));
	}
	if (mode === 14) put32(b,a+92,c.rt950Syscode ?? 0);
	if (mode === 14) {
		put32(b,a+120,c.rt950Base ?? 0);
		put16(b,a+124,c.rt950First ?? 1);
		b[a+126] = c.rt950Spacing ?? 3;
	}
	b[a+24]=c.colorCode??1;b[a+25]=c.timeslot??1;b[a+26]=p.txDgid??0;b[a+27]=p.can??0;b[a+28]=c.squelch??0;
	const rx=toneIndex(c.rxTone),tt=toneIndex(c.txTone);
	b[a+29]=rx[0];b[a+31]=rx[1];b[a+30]=tt[0];b[a+32]=tt[1];b[a+33]=(b[a+33]&0xfc)|rx[2]|(tt[2]<<1);
	putText(b,a+36,10,c.rt950SourceCall||"");
	putText(b,a+46,10,c.kind===7?(p.dest==="ALL"?"@ALL":p.dest||"@ALL"):c.kind===9?"CQCQCQ":"");
	putText(b,a+56,16,c.name||"");putText(b,a+72,16,target?.name||"");put16(b,a+88,refNumber(c.contact));b[a+90]=p.rxDgid??0;
}

export function modelToNative(m, previous=null){
	numberAll(m);
	const issues=rt950Problems(m,previous?nativeBytes(previous):m.rt950?.raw);if(issues.length)throw new Error(`RT-950 Pro: ${issues.map(p=>p.params.detail).slice(0,8).join(" ")}`);
	const b=previous?nativeBytes(previous):m.rt950?.raw?m.rt950.raw.slice():blankNative(),g=m.general;
	put32(b,24,g.dmrId||0);putText(b,28,10,g.radioName||"");putText(b,38,10,m.modeSettings?.[6]?.src||"");
	putText(b,48,8,g.rt950DstarCall??g.radioName??"");putText(b,56,10,m.modeSettings?.[7]?.src||"");
	b[68]=(b[68]&0xfe)|(g.rt950TxEnable===false?0:1);
	if(integer(g.rt950ActiveVfo,0,2))b[69]=g.rt950ActiveVfo;
	if([2,3].includes(g.rt950VfoCount))b[70]=g.rt950VfoCount;
	put32(b,84,m.modeSettings?.[2]?.unitId||0);
	for(let i=0;i<3;i++){const n=g[`rt950Channel${"ABC"[i]}`];if(integer(n,0,990))put16(b,78+i*2,n?n-1:0xffff);}
	const before=decodeRt950Image(new CodeplugImage(b)),unchanged=(a,c)=>JSON.stringify(a)===JSON.stringify(c);
	const channels=new Map(m.channels.map(c=>[c.number,c])),contacts=new Map(m.contacts.map(c=>[c.number,c]));
	for(let i=0;i<RT950.channels;i++){
		const a=channelAddress(i),cnow=channels.get(i+1),cold=before.channels.find(c=>c.number===i+1);
		if((cnow||cold)&&!unchanged(cnow,cold))writeChannel(b,a,cnow,m);
		const c=contacts.get(i+1);b[a+96]=c?1|(c.type==="private"?2:0):0;b[a+97]=c?.timeslot||0;
		put32(b,a+100,c?.id||0);putText(b,a+104,16,c?.name||"");
	}
	for(let i=0;i<RT950.vfos;i++)if(m.vfo[i]&&!unchanged(m.vfo[i],before.vfo[i]))writeChannel(b,RT950.vfoOffset+i*RT950.record,m.vfo[i],m);
	const zones=new Map(),pending=[];
	for(const z of m.zones){if(integer(z.slot,0,RT950.zones-1)&&!zones.has(z.slot))zones.set(z.slot,z);else pending.push(z);}
	for(const z of pending){let i=0;while(zones.has(i))i++;zones.set(i,z);}
	for(let i=0;i<RT950.zones;i++){
		const a=RT950.zoneOffset+i*RT950.zoneRecord,z=zones.get(i);putText(b,a,16,z?.name||"");put16(b,a+16,z?.channels.length||0);
		for(let j=0;j<RT950.zoneChannels;j++)put16(b,a+32+j*2,z?.channels[j]?refNumber(z.channels[j])-1:0xffff);
	}
	return b;
}

function projectNative(m,b){
	const projected=empty();
	projected.general={...m.general};
	for(const k of Object.keys(projected.general))if(k.startsWith("rt950"))delete projected.general[k];
	projected.channels=m.channels.map(c=>({...c,kind:0,mode:"fm",params:null,system:null,fallback:null}));
	projected.contacts=m.contacts;projected.zones=m.zones;projected.vfo=m.vfo.slice(0,2).map(c=>c?{...c,kind:0,mode:"fm"}:null);
	const common=encode(projected),bytes=new Uint8Array(RT950.trailer+RT950.size).fill(0xff);
	bytes.set(common.bytes.subarray(0,RT950.trailer));bytes.set(b,RT950.trailer);
	return new CodeplugImage(bytes);
}

export function encodeRt950Model(m){return projectNative(m,modelToNative(m));}
export function imageFromNative(raw){const image=new CodeplugImage(nativeBytes(raw));return projectNative(decodeRt950Image(image),image.bytes);}
export function imageToNative(image,previous=null){return modelToNative(decode(image),previous);}

export function keepRt950Identity(want,have){
	const m=decode(want),g=decode(have).general;
	m.general.radioName=g.radioName;m.general.dmrId=g.dmrId;
	return m.rt950?encodeRt950Model(m):encode(m);
}
