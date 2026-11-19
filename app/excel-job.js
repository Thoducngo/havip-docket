'use strict';
const fs=require('node:fs'),path=require('node:path'),{Readable,Writable}=require('node:stream'),{finished}=require('node:stream/promises');
const {createOriginalExports}=require('./excel-original');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
class Response extends Writable{
 constructor(){super();this.parts=[];this.statusCode=200;this.headers={};this.headersSent=false;}
 setHeader(key,value){this.headers[key.toLowerCase()]=value;}
 writeHead(code,headers){this.statusCode=code;for(const[key,value]of Object.entries(headers||{}))this.setHeader(key,value);this.headersSent=true;return this;}
 _write(chunk,encoding,callback){this.parts.push(Buffer.from(chunk));callback();}
}
(async()=>{
 const directory=path.resolve(process.argv[2]),requestFile=path.join(directory,'request.json'),resultFile=path.join(directory,'result.json');
 const fd=fs.openSync(path.join(directory,'claimed.lock'),'wx');fs.closeSync(fd);
 let result;
 try{
  if(fs.existsSync(path.join(directory,'cancelled')))throw Error('Yêu cầu đã hết thời gian chờ và được hủy trước khi chạy.');
  const input=read(requestFile);
  if(!['sc','kdcn'].includes(input.module)||!['GET','POST','PUT'].includes(input.method)||!/^\/api\/export\/(?:config|run|open-folder|download\/(?:master|tdnd|duytri))$/.test(input.route))throw Error('Tác vụ Excel không hợp lệ.');
  const sources={
   sc:{readExportRecords:()=>read(path.join(input.scDataDir,'cases.json'))},
   kdcn:{readExportState:()=>{const state=read(path.join(input.kdDataDir,'state.json'));return {cases:state.cases,sourceHash:state.source_hash};}}
  };
  const handler=createOriginalExports({...input,sources,modulesDir:path.join(__dirname,'modules'),execution:null});
  const req=Readable.from(input.body===undefined?[]:[Buffer.from(JSON.stringify(input.body))]);req.method=input.method;req.headers={'content-type':'application/json',host:'localhost'};
  const res=new Response(),done=finished(res);await handler(input.module,req,input.route,res);await done;
  const content=Buffer.concat(res.parts),type=res.headers['content-type']||'';
  result={status:res.statusCode,headers:res.headers,session:process.env.SESSIONNAME||'',workerPid:process.pid};
  if(type.includes('application/json'))result.body=JSON.parse(content.toString('utf8'));
  else{fs.writeFileSync(path.join(directory,'download.bin'),content,{flag:'wx'});result.file='download.bin';}
 }catch(error){result={status:500,body:{error:'Tác vụ Excel chưa hoàn tất. '+error.message}};}
 const temp=resultFile+'.tmp';fs.writeFileSync(temp,JSON.stringify(result),{flag:'wx'});fs.renameSync(temp,resultFile);
})().catch(error=>{console.error(error.message);process.exitCode=1;});
