/* SIAMI evidence file store for the static demonstration.
   Production implementation should map the same UI actions to protected server storage. */
window.SIAMI_EVIDENCE_STORE = (()=>{
  const DB_NAME='siamiEvidenceDB';
  const DB_VERSION=1;
  const STORE='files';

  function openDB(){
    return new Promise((resolve,reject)=>{
      const req=indexedDB.open(DB_NAME,DB_VERSION);
      req.onupgradeneeded=()=>{
        const db=req.result;
        if(!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE,{keyPath:'key'});
      };
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
  }

  async function tx(mode,fn){
    const db=await openDB();
    try{
      return await new Promise((resolve,reject)=>{
        const t=db.transaction(STORE,mode);
        const s=t.objectStore(STORE);
        let result;
        try{ result=fn(s); }catch(err){ reject(err); return; }
        t.oncomplete=()=>resolve(result);
        t.onerror=()=>reject(t.error);
        t.onabort=()=>reject(t.error || new Error('Transaksi dibatalkan'));
      });
    }finally{ db.close(); }
  }

  async function putFile(key,file,meta={}){
    const blob=new Blob([await file.arrayBuffer()],{type:file.type || 'application/pdf'});
    const record={key,name:file.name,type:file.type || 'application/pdf',size:file.size,blob,updatedAt:new Date().toISOString(),...meta};
    await tx('readwrite',store=>store.put(record));
    return record;
  }

  async function getFile(key){
    const db=await openDB();
    try{
      return await new Promise((resolve,reject)=>{
        const req=db.transaction(STORE,'readonly').objectStore(STORE).get(key);
        req.onsuccess=()=>resolve(req.result || null);
        req.onerror=()=>reject(req.error);
      });
    }finally{ db.close(); }
  }

  async function deleteFile(key){
    await tx('readwrite',store=>store.delete(key));
  }

  async function getAll(){
    const db=await openDB();
    try{
      return await new Promise((resolve,reject)=>{
        const req=db.transaction(STORE,'readonly').objectStore(STORE).getAll();
        req.onsuccess=()=>resolve(req.result || []);
        req.onerror=()=>reject(req.error);
      });
    }finally{ db.close(); }
  }

  async function getUnitFiles(unitId){
    return (await getAll()).filter(r=>String(r.key||'').startsWith(unitId+':'));
  }

  function safeName(value){
    return String(value||'dokumen.pdf').replace(/[\\/:*?"<>|]+/g,'_').replace(/\s+/g,' ').trim() || 'dokumen.pdf';
  }

  function triggerDownload(blob,name){
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1200);
  }

  async function downloadFile(key,fallbackName='dokumen.pdf'){
    const rec=await getFile(key);
    if(!rec){ alert('File PDF tidak ditemukan pada penyimpanan dokumen.'); return false; }
    triggerDownload(rec.blob,safeName(rec.name || fallbackName));
    return true;
  }

  // Small dependency-free ZIP writer (STORE/no compression) for browser downloads.
  let crcTable=null;
  function makeCrcTable(){
    const table=new Uint32Array(256);
    for(let n=0;n<256;n++){
      let c=n;
      for(let k=0;k<8;k++) c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1);
      table[n]=c>>>0;
    }
    return table;
  }
  function crc32(bytes){
    if(!crcTable)crcTable=makeCrcTable();
    let c=0xffffffff;
    for(const b of bytes)c=crcTable[(c^b)&0xff]^(c>>>8);
    return (c^0xffffffff)>>>0;
  }
  function dosDateTime(date){
    const d=date instanceof Date?date:new Date(date||Date.now());
    const year=Math.max(1980,d.getFullYear());
    const time=((d.getHours()&31)<<11)|((d.getMinutes()&63)<<5)|((Math.floor(d.getSeconds()/2))&31);
    const day=((year-1980)<<9)|((d.getMonth()+1)<<5)|d.getDate();
    return {time,day};
  }
  function u16(v){const a=new Uint8Array(2);new DataView(a.buffer).setUint16(0,v,true);return a}
  function u32(v){const a=new Uint8Array(4);new DataView(a.buffer).setUint32(0,v>>>0,true);return a}
  function concat(parts){return new Blob(parts,{type:'application/zip'})}

  async function zipBlob(entries){
    const enc=new TextEncoder();
    const locals=[];const centrals=[];let offset=0;
    for(const entry of entries){
      const nameBytes=enc.encode(safeName(entry.name));
      const data=new Uint8Array(await entry.blob.arrayBuffer());
      const crc=crc32(data);const dt=dosDateTime(entry.date);
      const local=[u32(0x04034b50),u16(20),u16(0),u16(0),u16(dt.time),u16(dt.day),u32(crc),u32(data.length),u32(data.length),u16(nameBytes.length),u16(0),nameBytes,data];
      locals.push(...local);
      const localSize=local.reduce((n,p)=>n+(p.size!==undefined?p.size:p.byteLength),0);
      const central=[u32(0x02014b50),u16(20),u16(20),u16(0),u16(0),u16(dt.time),u16(dt.day),u32(crc),u32(data.length),u32(data.length),u16(nameBytes.length),u16(0),u16(0),u16(0),u16(0),u32(0),u32(offset),nameBytes];
      centrals.push(...central);offset+=localSize;
    }
    const centralSize=centrals.reduce((n,p)=>n+(p.size!==undefined?p.size:p.byteLength),0);
    const end=[u32(0x06054b50),u16(0),u16(0),u16(entries.length),u16(entries.length),u32(centralSize),u32(offset),u16(0)];
    return concat([...locals,...centrals,...end]);
  }

  async function downloadUnitZip(unitId,unitName,evidenceMeta={}){
    const files=await getUnitFiles(unitId);
    const entries=[];
    const used=new Map();
    for(const rec of files){
      const parts=String(rec.key||'').split(':');
      const itemNo=parts[1]||'X';
      let name=`Butir_${itemNo}_${safeName(rec.name)}`;
      const count=(used.get(name)||0)+1;used.set(name,count);
      if(count>1){const dot=name.lastIndexOf('.');name=dot>0?`${name.slice(0,dot)}_${count}${name.slice(dot)}`:`${name}_${count}`;}
      entries.push({name,blob:rec.blob,date:rec.updatedAt});
    }
    const links=[];
    Object.entries(evidenceMeta||{}).forEach(([k,v])=>{
      if(!k.startsWith(unitId+':') || !v || !v.linkUrl)return;
      const parts=k.split(':');
      links.push(`Butir ${parts[1]} | ${v.linkUrl}`);
    });
    if(links.length){
      entries.push({name:'DAFTAR_TAUTAN_BUKTI.txt',blob:new Blob([`DAFTAR TAUTAN BUKTI AMI\n${unitName||unitId}\n\n${links.join('\n')}\n`],{type:'text/plain;charset=utf-8'}),date:new Date()});
    }
    if(!entries.length){alert('Belum ada file atau tautan bukti yang dapat dihimpun.');return false;}
    const zip=await zipBlob(entries);
    triggerDownload(zip,`Bukti_AMI_${safeName(unitName||unitId).replace(/\.pdf$/i,'')}.zip`);
    return true;
  }

  return {putFile,getFile,deleteFile,getUnitFiles,downloadFile,downloadUnitZip};
})();
