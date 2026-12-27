// SPDX-License-Identifier: MIT
// Copyright (c) 2026 lyra XE1POC
// Configuration-only RT-950 Pro protocol. No flash address or raw-memory write is
// exposed. Firmware validates the whole snapshot before switching the active bank.
import { RT950, imageFromNative, imageToNative, hasAdvancedRx } from "./rt950-format.js";
import "./model.js"; // Initialize the native adapter when the transport is imported directly.
import { crc32, u16le, u32le } from "../flasher/bytes.js";

// Editor-only identity. This does not advertise a RadioFoundry flash backend.
export const RT950_RADIO = Object.freeze({ id:"rt950", name:"Radtel RT-950 Pro", model:"RT-950 Pro",
	bands_hz:[[136000000,174000000],[220000000,260000000],[300000000,390000000],[400000000,520000000]],
	codeplug:{names:["RT950"],base:0,end:RT950.trailer+RT950.size,tftp:false} });
export const RT950_CMD = 0x30;
export const RT950_OP = Object.freeze({ INFO:0, READ:1, BEGIN:2, WRITE:3, COMMIT:4, ABORT:5, CLOSE:6 });
const word=(b,p,n)=>{b[p]=n;b[p+1]=n>>>8;b[p+2]=n>>>16;b[p+3]=n>>>24;};
const request=(op,size=1)=>{const b=new Uint8Array(size);b[0]=op;return b;};
const equal=(a,b)=>a?.length===b?.length&&a.every((x,i)=>x===b[i]);
const checkAbort=(signal)=>{if(signal?.aborted)throw new DOMException("RT-950 Pro transfer cancelled.","AbortError");};
const reasons={1:"invalid request",2:"radio busy",3:"configuration range rejected",4:"unsupported operation",
	5:"checksum mismatch",6:"flash write failed",7:"configuration validation failed",8:"configuration changed; read the radio again",9:"expired transfer token"};

export class Rt950Protocol {
	constructor(link,advancedRx=false,advancedTx=false){this.advancedTx=advancedTx;this.advancedRx=advancedRx;this.link=link;this.snapshot=null;this.revision=null;this.moved=0;}
	async command(payload){
		try{return await this.link.request(RT950_CMD,payload);}
		catch(e){throw new Error(`RT-950 Pro: ${reasons[e.status]||e.message}`,{cause:e});}
	}
	async info(){
		const b=await this.command(request(RT950_OP.INFO));
		if(b.length!==24||u16le(b,0)!==RT950.version||u32le(b,4)!==RT950.size||u16le(b,16)!==RT950.channels||
			b[18]!==RT950.vfos||b[19]!==RT950.zones||u16le(b,20)!==RT950.record||u16le(b,22)!==RT950.zoneRecord)
			throw new Error("RT-950 Pro: firmware and editor configuration versions differ.");
		const maxChunk=u16le(b,2);
		if(maxChunk<2||maxChunk>512||(maxChunk&1))throw new Error("RT-950 Pro: invalid transfer block size.");
		return {size:u32le(b,4),generation:u32le(b,8),crc:u32le(b,12),maxChunk};
	}
	async read({progress=()=>{},signal}={}){
		const info=await this.info(),b=new Uint8Array(info.size);
		for(let offset=0;offset<b.length;offset+=info.maxChunk){
			checkAbort(signal);
			const size=Math.min(info.maxChunk,b.length-offset),q=request(RT950_OP.READ,7);
			word(q,1,offset);q[5]=size;q[6]=size>>>8;
			const reply=await this.command(q);
			if(reply.length!==size+4||u32le(reply,0)!==offset)throw new Error("RT-950 Pro: incomplete or out-of-order configuration read.");
			b.set(reply.subarray(4),offset);this.moved+=size;progress(offset+size,b.length);
		}
		const after=await this.info();
		if(after.generation!==info.generation||after.crc!==info.crc)throw new Error("RT-950 Pro: configuration changed during the read; read again.");
		if(crc32(b)!==info.crc)throw new Error("RT-950 Pro: configuration read checksum mismatch.");
		this.snapshot=b;this.revision=info;
		return imageFromNative(b);
	}
	async plan(want,have){
		const native=imageToNative(want,this.snapshot),same=equal(native,this.snapshot);
		if (!this.advancedRx && hasAdvancedRx(native))
			throw new Error("RT-950 Pro: update the firmware before writing NXDN, P25T or DMR Tier III channels.");
		if (!this.advancedTx && hasAdvancedRx(native,true))
			throw new Error("RT-950 Pro: update the firmware before enabling NXDN or trunked TX.");
		const plan=same?[]:[[0,native]];
		plan.rt950=true;plan.native=native;plan.generation=this.revision?.generation;
		return {plan,bytes:same?0:native.length,blocks:0};
	}
	async write(want,have,{progress=()=>{},signal,iddb=false}={}){
		if(iddb)throw new Error("RT-950 Pro: a downloadable ID database is not supported.");
		if(!this.snapshot||!this.revision)throw new Error("RT-950 Pro: read the radio before writing.");
		const {plan,bytes}=await this.plan(want,have),b=plan.native;
		if(!plan.length)return {plan,bytes:0,sectors:0};
		const info=await this.info();
		if(info.generation!==this.revision.generation||info.crc!==this.revision.crc)
			throw new Error("RT-950 Pro: configuration changed since the last read. Read the radio again before writing.");
		checkAbort(signal);
		const crc=crc32(b),begin=request(RT950_OP.BEGIN,13);
		word(begin,1,b.length);word(begin,5,crc);word(begin,9,info.generation);
		const started=await this.command(begin);
		if(started.length!==4)throw new Error("RT-950 Pro: invalid begin response.");
		const token=u32le(started,0);
		try{
			for(let offset=0;offset<b.length;offset+=info.maxChunk){
				checkAbort(signal);
				const size=Math.min(info.maxChunk,b.length-offset),q=request(RT950_OP.WRITE,9+size);
				word(q,1,token);word(q,5,offset);q.set(b.subarray(offset,offset+size),9);
				let r;
				try{r=await this.command(q);}catch(e){
					// Only a lost reply is retryable. Tokens and the sequential offset make
					// the exact preceding block idempotent in firmware.
					if(!/no answer/.test(e.message))throw e;checkAbort(signal);r=await this.command(q);
				}
				if(r.length!==4||u32le(r,0)!==offset+size)throw new Error("RT-950 Pro: write acknowledgement offset mismatch.");
				progress(offset+size,b.length);
			}
			checkAbort(signal);
			const commit=request(RT950_OP.COMMIT,5);word(commit,1,token);
			const done=await this.command(commit);
			if(done.length!==8||u32le(done,4)!==crc)throw new Error("RT-950 Pro: invalid commit checksum.");
			plan.generation=u32le(done,0);plan.crc=crc;
			this.snapshot=b.slice();this.revision={...info,generation:plan.generation,crc};
			return {plan,bytes,sectors:1};
		}catch(e){
			const abort=request(RT950_OP.ABORT,5);word(abort,1,token);
			try{await this.command(abort);}catch{}
			throw e;
		}
	}
	async verify(want,plan,{progress=()=>{}}={}){
		if(!plan.length)return;
		const info=await this.info();
		if(info.generation!==plan.generation||info.crc!==plan.crc)throw new Error("RT-950 Pro: committed configuration verification failed.");
		// Readback verifies the actual active bytes rather than trusting only the
		// commit acknowledgement or the host's staged snapshot.
		await this.read({progress});
		if(!equal(this.snapshot,plan.native))throw new Error("RT-950 Pro: configuration readback differs from the written data.");
	}
	async finish(){await this.command(request(RT950_OP.CLOSE));}
}
