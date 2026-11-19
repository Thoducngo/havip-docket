'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const MAX_BYTES=25*1024*1024;
function isDocx(bytes){
  // Inspect the central directory without inflating untrusted ZIP entries.
  let end=-1;for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(bytes.readUInt32LE(i)===0x06054b50){end=i;break;}
  if(end<0)return false;
  const count=bytes.readUInt16LE(end+10),offset=bytes.readUInt32LE(end+16),names=new Set();let at=offset,total=0;
  if(count>3000||offset>=end)return false;
  for(let i=0;i<count;i++){
    if(at+46>end||bytes.readUInt32LE(at)!==0x02014b50)return false;
    const size=bytes.readUInt32LE(at+24),length=bytes.readUInt16LE(at+28),extra=bytes.readUInt16LE(at+30),comment=bytes.readUInt16LE(at+32);
    if(at+46+length>end)return false;
    const name=bytes.toString('utf8',at+46,at+46+length);total+=size;
    if(total>100*1024*1024||name==='word/document.xml'&&size>5*1024*1024||/vbaProject\.bin$/i.test(name))return false;
    names.add(name);at+=46+length+extra+comment;
  }
  return names.has('[Content_Types].xml')&&names.has('word/document.xml');
}
function fileType(name,bytes){
  const ext=path.extname(name).toLowerCase();
  if(ext==='.pdf'&&bytes.subarray(0,1024).includes(Buffer.from('%PDF-')))return 'application/pdf';
  if(ext==='.png'&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
  if(['.jpg','.jpeg'].includes(ext)&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg';
  if(ext==='.docx'&&isDocx(bytes))return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  return '';
}
function createDocuments({dataDir,loadCases,readJSON,writeAtomic,fault,json}){
  const root=path.join(dataDir,'documents');let uploads=0;
  function folderFor(id){
    if(!/^c\d+$/.test(id))throw fault(404,'Không tìm thấy hồ sơ.');
    if(!loadCases().some(c=>c.id===id))throw fault(404,'Hồ sơ đã bị xóa hoặc không tồn tại.');
    const dir=path.join(root,id);
    // Do not follow a junction placed in the storage tree.
    for(const p of [root,dir])if(fs.existsSync(p)&&fs.lstatSync(p).isSymbolicLink())throw fault(500,'Kho tài liệu chưa sẵn sàng.');
    return dir;
  }
  const indexFor=dir=>path.join(dir,'index.json');
  function list(dir){const index=indexFor(dir);if(fs.existsSync(index)&&fs.lstatSync(index).isSymbolicLink())throw fault(500,'Kho tài liệu chưa sẵn sàng.');return fs.existsSync(index)?readJSON(index):[];}
  function writeList(dir,docs){writeAtomic(indexFor(dir),JSON.stringify(docs,null,2)+'\n');}
  function rawBody(req){return new Promise((resolve,reject)=>{
    let size=0,overflow=Number(req.headers['content-length']||0)>MAX_BYTES;const chunks=[];
    req.on('data',b=>{size+=b.length;if(size>MAX_BYTES){overflow=true;chunks.length=0;}else if(!overflow)chunks.push(b);});
    req.on('end',()=>overflow?reject(fault(413,'Mỗi tệp tối đa 25 MB.')):resolve(Buffer.concat(chunks)));
    req.on('aborted',()=>reject(fault(400,'Tải tệp bị ngắt. Anh bấm Lưu để thử lại.')));req.on('error',reject);
  });}
  return async(req,res,pathname)=>{
    const match=/^\/api\/cases\/(c\d+)\/documents(?:\/([a-f0-9]{32}))?$/.exec(pathname);
    if(!match)return json(res,{error:'Không tìm thấy tài liệu.'},404);
    const [,caseId,docId]=match,dir=folderFor(caseId);
    if(req.method!=='GET'){
      const origin=req.headers.origin;
      if(origin&&origin!=='http://'+req.headers.host&&origin!=='https://'+req.headers.host)throw fault(403,'Yêu cầu phải xuất phát từ trang ứng dụng.');
    }
    if(req.method==='GET'&&!docId)return json(res,list(dir));
    if(req.method==='POST'&&!docId){
      if(uploads>=4)throw fault(429,'Máy chủ đang nhận tài liệu. Anh thử Lưu lại sau ít giây.');
      if(!/^application\/octet-stream(?:;|$)/i.test(req.headers['content-type']||''))throw fault(415,'Định dạng tải tệp không hợp lệ.');
      let name;try{name=decodeURIComponent(req.headers['x-file-name']||'').normalize('NFC');}catch{throw fault(400,'Tên tệp không hợp lệ.');}
      if(!name||name.length>180||/[\u0000-\u001f\u007f\\/:*?"<>|]/.test(name)||/[. ]$/.test(name)||name==='.'||name==='..')throw fault(400,'Tên tệp không hợp lệ.');
      uploads++;
      try{
        const bytes=await rawBody(req),type=fileType(name,bytes);
        if(!type)throw fault(415,'Chọn PDF, Word .docx hoặc ảnh JPG/PNG hợp lệ.');
        folderFor(caseId);const docs=list(dir),sha256=crypto.createHash('sha256').update(bytes).digest('hex');
        const duplicate=docs.find(d=>d.sha256===sha256&&d.name===name);if(duplicate)return json(res,duplicate);
        if(docs.length>=50||docs.reduce((sum,d)=>sum+d.size,0)+bytes.length>250*1024*1024)throw fault(413,'Hồ sơ đã đạt giới hạn 50 tệp hoặc 250 MB.');
        fs.mkdirSync(dir,{recursive:true});
        const doc={id:crypto.randomBytes(16).toString('hex'),name,type,size:bytes.length,sha256,created_at:new Date().toISOString()};
        const file=path.join(dir,doc.id+'.bin');
        const fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        try{writeList(dir,[...docs,doc]);}catch(e){fs.unlinkSync(file);throw e;}
        return json(res,doc,201);
      }finally{uploads--;}
    }
    const docs=list(dir),doc=docs.find(d=>d.id===docId);
    if(!doc)throw fault(404,'Tài liệu đã bị gỡ hoặc không tồn tại.');
    const file=path.join(dir,docId+'.bin');
    if(!fs.existsSync(file)||fs.lstatSync(file).isSymbolicLink())throw fault(404,'Chưa tìm thấy tệp trên máy chủ.');
    if(req.method==='GET'){
      const inline=['application/pdf','image/png','image/jpeg'].includes(doc.type)&&!new URL(req.url,'http://localhost').searchParams.has('download');
      res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; sandbox");
      res.writeHead(200,{'Content-Type':doc.type,'Content-Length':fs.statSync(file).size,'Content-Disposition':(inline?'inline':'attachment')+'; filename="document'+path.extname(doc.name)+'"; filename*=UTF-8\'\''+encodeURIComponent(doc.name)});
      fs.createReadStream(file).on('error',()=>res.destroy()).pipe(res);return;
    }
    if(req.method==='DELETE'){
      writeList(dir,docs.filter(d=>d.id!==docId));
      try{fs.unlinkSync(file);}catch(e){console.error('Chưa dọn được tệp đính kèm',docId,e.code);}
      return json(res,{ok:true});
    }
    return json(res,{error:'Thao tác không được hỗ trợ.'},405);
  };
}
module.exports={createDocuments,fileType};
