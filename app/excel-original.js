'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFile}=require('node:child_process');
const {createExcelExport:createPatentExport}=require('./modules/sc/excel_original');
const {createExcelExport:createDesignExport,FILE_NAME}=require('./modules/kdcn/excel_export');
const readJSON=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const fault=(status,message)=>Object.assign(Error(message),{status});
function writeAtomic(file,content){
 const temp=file+'.export-'+require('node:crypto').randomUUID()+'.tmp';
 fs.writeFileSync(temp,content,{flag:'wx'});
 try{fs.renameSync(temp,file);}catch(error){try{fs.unlinkSync(temp);}catch{}throw error;}
}
async function readBody(req){
 const parts=[];let size=0;
 for await(const part of req){size+=part.length;if(size<=2*1024*1024)parts.push(part);}
 if(size>2*1024*1024)throw fault(413,'Nội dung vượt giới hạn.');
 try{return JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw fault(400,'Nội dung JSON không hợp lệ.');}
}
function json(res,data,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));}
function createOriginalExports({sources,modulesDir,scDataDir,kdDataDir,configFiles={},execution}){
 let scRecords=[];
 const scExport=createPatentExport({dataDir:scDataDir,loadCases:()=>scRecords,readJSON,writeAtomic,readBody,fault,json});
 const kdConfigFile=configFiles?.kdcn||path.join(path.dirname(kdDataDir),'config.json');
 const busy=new Set();let cached;
 function kdConfig(){try{return readJSON(kdConfigFile);}catch(error){if(error.code==='ENOENT')return {};throw error;}}
 function design(file){
  if(!cached||cached.path!==file){
   try{cached={path:file,exporter:createDesignExport({path:file},{dataDir:kdDataDir,seedDir:path.join(modulesDir,'kdcn','seed'),load:()=>cached.records})};}
   catch{throw fault(400,'Đường dẫn phải là file '+FILE_NAME+' tại ổ đĩa hoặc thư mục mạng hợp lệ.');}
  }
  return cached.exporter;
 }
 function download(res,file){
  const stream=fs.createReadStream(file);
  stream.once('error',()=>{if(!res.headersSent)json(res,{error:'Không đọc được file Excel.'},500);else res.destroy();});
  stream.once('open',()=>{res.writeHead(200,{'Content-Type':'application/vnd.ms-excel','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(path.basename(file))});stream.pipe(res);});
  res.once('close',()=>stream.destroy());
 }
 return async function handle(module,req,route,res){
  try{
   if(execution?.enabled){
    const serialized=req.method==='PUT'||(req.method==='POST'&&route==='/api/export/run');
    if(serialized&&busy.has(module))throw fault(409,'Đang xuất hoặc lưu cấu hình Excel cho module này.');
    const body=['PUT','POST'].includes(req.method)?await readBody(req):undefined;
    if(serialized&&busy.has(module))throw fault(409,'Đang xuất hoặc lưu cấu hình Excel cho module này.');
    if(serialized)busy.add(module);
    try{
     const result=await require('./excel-broker').executeExcelJob(execution,{module,method:req.method,route,body,scDataDir,kdDataDir,configFiles});
     if(result.file){res.writeHead(result.status,result.headers);fs.createReadStream(result.file).pipe(res);return;}
     return json(res,result.body,result.status);
    }finally{if(serialized)busy.delete(module);}
   }
   if(module==='sc'){
    if(req.method==='POST'&&route==='/api/export/run'){
     if(busy.has('sc'))throw fault(409,'Đang xuất Excel cho module này.');busy.add('sc');
     try{
      scRecords=sources.sc.readExportRecords?sources.sc.readExportRecords():await sources.sc.readCases();
      scRecords=scRecords.map(record=>Object.hasOwn(record,'han_duytri_iso_raw')?{...record,han_duytri_iso:record.han_duytri_iso_raw}:record);
      return await scExport(req,res,route);
     }finally{busy.delete('sc');}
    }
    return await scExport(req,res,route);
   }
   const cfg=kdConfig(),file=cfg.excelExport?.path||'',exporter=design(file),view=await exporter.configView();
   if(req.method==='GET'&&route==='/api/export/config')return json(res,{cfg:{master:file},exists:{master:view.exists},folder:view.folder});
   if(req.method==='GET'&&route==='/api/export/download/master'){
    if(!view.exists)throw fault(404,'Chưa tìm thấy file Excel gốc.');download(res,file);return;
   }
   const save=req.method==='PUT'&&route==='/api/export/config',run=req.method==='POST'&&route==='/api/export/run',open=req.method==='POST'&&route==='/api/export/open-folder';
   if(!save&&!run&&!open)throw fault(404,'Không tìm thấy chức năng xuất này.');
   if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw fault(415,'Nội dung gửi lên phải là application/json.');
   if(busy.has('kdcn'))throw fault(409,'Đang xuất Excel cho module này.');
   const input=await readBody(req);
   if(busy.has('kdcn'))throw fault(409,'Đang xuất Excel cho module này.');
   if(save){
    const proposed=input.master??input.path;
    if(typeof proposed!=='string')throw fault(400,'Nhập đường dẫn file Excel gốc.');design(proposed.trim());
    cfg.excelExport={...cfg.excelExport,path:proposed.trim()};writeAtomic(kdConfigFile,JSON.stringify(cfg,null,2)+'\n');return json(res,{ok:true});
   }
   if(open){
    if(!view.exists)throw fault(400,'Chưa tìm thấy file Excel gốc.');
    await new Promise((resolve,reject)=>{const child=execFile(path.join(process.env.SystemRoot||'C:\\Windows','explorer.exe'),[view.folder],{windowsHide:false});child.once('error',reject);child.once('spawn',()=>{child.unref();resolve();});});
    return json(res,{ok:true,folder:view.folder});
   }
   if(input.cfg?.master!==file)throw fault(409,'Đường dẫn đã thay đổi. Mở lại cửa sổ xuất để kiểm tra.');
   busy.add('kdcn');
   try{
    const state=await sources.kdcn.readExportState();cached.records=state;
    const result=await exporter.exportWorkbook({path:file});return json(res,result,result.error?500:200);
   }finally{busy.delete('kdcn');}
  }catch(error){
   if(res.headersSent){res.destroy();return;}
   const message=error.status?error.message:'Chưa hoàn tất xuất Excel. '+String(error.message||'').slice(0,700);
   json(res,{error:message},error.status||500);
  }
 };
}
module.exports={createOriginalExports};
