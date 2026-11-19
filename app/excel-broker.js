'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFile}=require('node:child_process'),{promisify}=require('node:util');
const run=promisify(execFile),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function executeExcelJob(execution,input){
 fs.mkdirSync(execution.queueDir,{recursive:true});
 const directory=fs.mkdtempSync(path.join(execution.queueDir,'job-'));
 fs.writeFileSync(path.join(directory,'request.json'),JSON.stringify(input),{flag:'wx',mode:0o600});
 const resultFile=path.join(directory,'result.json');
 async function dispatch(){
  if(execution.mode==='direct-process'){
   await run(process.execPath,[path.join(execution.appDir,'excel-job.js'),directory],{windowsHide:true,timeout:15*60*1000,maxBuffer:2*1024*1024});return;
  }
  const program=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  await run(program,['-NoProfile','-NonInteractive','-Command','Start-ScheduledTask -TaskName \'HAVIP Docket Excel\''],{windowsHide:true,timeout:15000});
 }
 try{await dispatch();}catch{fs.writeFileSync(path.join(directory,'cancelled'),'1');throw Error('Chưa khởi chạy được tác vụ Excel trong phiên đăng nhập Windows.');}
 let lastDispatch=Date.now();const startDeadline=Date.now()+20000,deadline=Date.now()+15*60*1000;
 while(!fs.existsSync(resultFile)){
  if(Date.now()>deadline)throw Error('Tác vụ Excel chưa chạy xong. Cần có phiên đăng nhập Windows của ADMIN trên máy chủ.');
  if(Date.now()>startDeadline&&!fs.existsSync(path.join(directory,'claimed.lock'))){fs.writeFileSync(path.join(directory,'cancelled'),'1');throw Error('Cần có phiên đăng nhập Windows của ADMIN trên máy chủ để chạy Excel.');}
  if(execution.mode!=='direct-process'&&Date.now()-lastDispatch>5000){await dispatch();lastDispatch=Date.now();}
  await pause(250);
 }
 const result=JSON.parse(fs.readFileSync(resultFile,'utf8'));
 if(result.file){const target=path.resolve(directory,result.file);if(path.dirname(target)!==directory)throw Error('Đường dẫn kết quả Excel không hợp lệ.');result.file=target;}
 return result;
}
module.exports={executeExcelJob};
