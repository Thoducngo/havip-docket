'use strict';
(() => {
  const BASE_URL='/sc/documents/',MAX_BYTES=25*1024*1024;
  let state=null,pdfLibrary,zipLibrary,ocrLibrary;
  const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
  const btn=(text,fn,primary=false)=>{const b=el('button','btn'+(primary?' primary':''),text);b.type='button';b.onclick=fn;return b;};
  const current=s=>state===s&&SEL&&(SEL.id||'new')===s.key&&!$('panel').hidden;
  const pending=()=>!!state?.files.some(f=>!f.id);
  const endpoint=id=>'/sc/api/cases/'+encodeURIComponent(id)+'/documents';
  function message(s,text,error=false){
    text=DocketView.notice(text);
    s.message=text;
    s.error=error;
    if(!current(s))return;
    const section=$('caseDocuments');
    const status=$('docStatus');
    if(section)section.hidden=!s.files.length&&!error;
    if(status){
      status.textContent=text;
      status.classList.toggle('doc-error',error);
    }
  }
  function loadScript(name){return new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=BASE_URL+'vendor/'+name;script.onload=resolve;script.onerror=()=>reject(new Error('Chưa tải được bộ đọc tài liệu. Kiểm tra kết nối rồi thử lại.'));document.head.append(script);});}
  const pdfjs=()=>pdfLibrary??=(import(BASE_URL+'vendor/pdf/pdf.mjs').then(lib=>{lib.GlobalWorkerOptions.workerSrc=BASE_URL+'vendor/pdf/pdf.worker.mjs';return lib;}).catch(e=>{pdfLibrary=null;throw e;}));
  const jszip=()=>zipLibrary??=loadScript('jszip.min.js').then(()=>JSZip).catch(e=>{zipLibrary=null;throw e;});
  const tesseract=()=>ocrLibrary??=loadScript('ocr/tesseract.min.js').then(()=>Tesseract).catch(e=>{ocrLibrary=null;throw e;});
  const bytesLabel=n=>n>=1024*1024?(n/1024/1024).toFixed(1)+' MB':Math.max(1,Math.round(n/1024))+' KB';
  async function dispose(){
    const old=state;state=null;if(!old)return;old.generation++;
    await old.worker?.terminate().catch(()=>{});
    for(const file of old.files)await file.doc?.loadingTask.destroy().catch(()=>{});
  }
  async function open(record){
    const key=record.id||'new';
    if(!state||state.key!==key){
      void dispose();state={key,files:[],message:'',error:false,processing:false,generation:0,findings:[],pages:[]};
    }
    const s=state;
    const actions=$('caseDocumentActions');
    const input=el('input');
    input.id='docFiles';
    input.type='file';
    input.accept='.pdf,.docx,.png,.jpg,.jpeg';
    input.multiple=true;
    input.hidden=true;
    input.onchange=()=>{
      const files=[...input.files];
      input.value='';
      choose(files);
    };
    const attach=btn('+ Đính kèm tài liệu',()=>input.click());
    attach.id='docAttach';
    attach.title='PDF, Word .docx, JPG hoặc PNG · tối đa 25 MB/tệp';
    actions?.replaceChildren(attach,input);
    if(actions){
      actions.ondragover=e=>e.preventDefault();
      actions.ondrop=e=>{e.preventDefault();choose([...e.dataTransfer.files]);};
    }
    mount(s);
    if(record.id){
      try{const saved=await request(endpoint(record.id));if(!current(s))return;
        const local=s.files.filter(f=>!f.id);s.files=saved.map(d=>s.files.find(f=>f.id===d.id)||{...d}).concat(local);mount(s);
      }catch(e){if(current(s))message(s,'Chưa tải được danh sách đính kèm: '+e.message,true);}
    }
  }
  async function choose(files){
    const s=state;if(!s||s.processing||BUSY)return;
    if(files.length)message(s,'');
    for(const file of files){
      if(!/\.(pdf|docx|png|jpe?g)$/i.test(file.name)||file.size>MAX_BYTES||!file.size){message(s,'Chọn PDF, Word .docx hoặc ảnh JPG/PNG có nội dung, tối đa 25 MB/tệp.',true);continue;}
      if(s.files.length>=50){message(s,'Mỗi hồ sơ tối đa 50 tệp.',true);break;}
      if(s.files.some(f=>f.name===file.name&&f.size===file.size)){message(s,'Tệp '+file.name+' đã có trong danh sách.');continue;}
      s.files.push({file,name:file.name,size:file.size});
    }
    if(current(s)){mount(s);updateDirty();}
  }
  async function asFile(s,f){
    if(f.file)return f.file;
    const response=await fetch(endpoint(s.key)+'/'+f.id);if(!response.ok)throw new Error('Chưa tải được tệp trên máy chủ.');
    f.file=new File([await response.blob()],f.name,{type:f.type});return f.file;
  }
  async function getPDF(s,f){
    if(f.doc)return f.doc;
    const file=await asFile(s,f),lib=await pdfjs();
    const loading=lib.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,cMapUrl:BASE_URL+'vendor/pdf/cmaps/',cMapPacked:true,standardFontDataUrl:BASE_URL+'vendor/pdf/standard_fonts/',wasmUrl:BASE_URL+'vendor/pdf/wasm/'});
    try{
      const doc=await loading.promise;
      if(doc.numPages>1000)throw new Error('PDF quá 1.000 trang; chia nhỏ tệp để đọc.');
      f.doc=doc;
      return doc;
    }catch(e){
      await loading.destroy().catch(()=>{});
      if(e.name==='PasswordException')throw new Error('PDF có mật khẩu. Dùng bản đã mở khóa để đọc.');
      throw e;
    }
  }
  function linesFrom(items){
    // Content-stream order keeps the fields in each form cell together; sorting
    // all items by Y would merge two unrelated columns and reorder the stamp.
    const lines=[];let line='';
    for(const item of items){line+=(item.str||'')+' ';if(item.hasEOL){if(line.trim())lines.push(line.replace(/\s+/g,' ').normalize('NFC').trim());line='';}}
    if(line.trim())lines.push(line.replace(/\s+/g,' ').normalize('NFC').trim());return lines;
  }
  async function pdfCanvas(doc,number,scale=1.6){
    const page=await doc.getPage(number),base=page.getViewport({scale:1}),bounded=Math.min(scale,2200/base.width,3000/base.height),view=page.getViewport({scale:bounded});
    const canvas=document.createElement('canvas');canvas.width=Math.ceil(view.width);canvas.height=Math.ceil(view.height);
    await page.render({canvasContext:canvas.getContext('2d'),viewport:view}).promise;return canvas;
  }
  async function ocr(s,image){
    const generation=s.generation;if(!current(s))throw new Error('Đã đóng tài liệu.');
    if(!s.worker){const lib=await tesseract();if(generation!==s.generation||!current(s))throw new Error('Đã dừng đọc tài liệu.');const worker=await lib.createWorker('vie+eng',1,{workerPath:BASE_URL+'vendor/ocr/worker.min.js',corePath:BASE_URL+'vendor/ocr/core',langPath:BASE_URL+'vendor/ocr/tessdata',gzip:false,workerBlobURL:false,cacheMethod:'none',logger:m=>{if(generation===s.generation&&m.status==='recognizing text')message(s,'Đang nhận dạng ảnh… '+Math.round(m.progress*100)+'%');}});if(generation!==s.generation||!current(s)){await worker.terminate();throw new Error('Đã dừng đọc tài liệu.');}s.worker=worker;}
    const result=await s.worker.recognize(image);return result.data.text.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  }
  async function docxLines(file){
    const lib=await jszip(),zip=await lib.loadAsync(await file.arrayBuffer());
    const xmlFile=zip.file('word/document.xml');
    if(!xmlFile||xmlFile._data?.uncompressedSize>5*1024*1024)throw new Error('DOCX không hợp lệ hoặc quá lớn để đọc.');
    const xml=await xmlFile.async('string');if(xml.length>5*1024*1024||/<!DOCTYPE|<!ENTITY/i.test(xml))throw new Error('DOCX không hợp lệ.');
    const dom=new DOMParser().parseFromString(xml,'application/xml');if(dom.querySelector('parsererror'))throw new Error('Không đọc được nội dung Word.');
    return [...dom.getElementsByTagNameNS('*','p')].map(p=>[...p.getElementsByTagNameNS('*','t')].map(t=>t.textContent).join('').trim()).filter(Boolean);
  }
  async function read(f,force=false){
    const s=state;if(!s||s.processing||BUSY)return;s.processing=true;s.selected=f;s.findings=[];s.pages=[];
    const generation=++s.generation;mount(s);message(s,'Đang đọc '+f.name+'…');
    try{
      const file=await asFile(s,f),pages=[];let textPages=0,ocrPages=0;
      if(/\.pdf$/i.test(f.name)){
        const doc=await getPDF(s,f),from=Number(f.from||1),to=Number(f.to||Math.min(5,doc.numPages));f.from=from;f.to=to;
        if(!Number.isInteger(from)||!Number.isInteger(to)||from<1||to<from||to>doc.numPages||to-from+1>(force?5:10))throw new Error('Chọn tối đa 10 trang/lần, hoặc 5 trang khi bật OCR.');
        for(let n=from;n<=to;n++){
          if(generation!==s.generation)return;
          message(s,'Đang đọc trang '+n+'/'+to+'…');
          const page=await doc.getPage(n),text=await page.getTextContent(),lines=linesFrom(text.items);
          const useOCR=force||lines.join('').length<35;
          if(useOCR){if(ocrPages>=5)throw new Error('Mỗi lần OCR tối đa 5 trang. Thu hẹp dải trang và đọc lại.');pages.push({page:n,lines:await ocr(s,await pdfCanvas(doc,n,2)),source:f.name,ocr:true});ocrPages++;}
          else{pages.push({page:n,lines,source:f.name});textPages++;}
        }
      }else if(/\.docx$/i.test(f.name)){pages.push({page:null,lines:await docxLines(file),source:f.name});textPages++;}
      else{
        const bitmap=await createImageBitmap(file);if(bitmap.width*bitmap.height>24e6){bitmap.close();throw new Error('Ảnh quá lớn. Thu nhỏ ảnh xuống dưới 24 triệu điểm ảnh.');}
        const canvas=document.createElement('canvas'),scale=Math.min(1,2400/bitmap.width,3200/bitmap.height);canvas.width=Math.round(bitmap.width*scale);canvas.height=Math.round(bitmap.height*scale);canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
        pages.push({page:1,lines:await ocr(s,canvas),source:f.name,ocr:true});ocrPages++;
      }
      if(generation!==s.generation||!current(s))return;
      s.pages=pages;s.resultFile=f;s.findings=DocketDocumentParser.parse(pages);
      const readLabel=/\.docx$/i.test(f.name)?'nội dung Word':(textPages+ocrPages)+' trang'+(ocrPages?' (OCR '+ocrPages+' trang)':'');
      message(s,'Đã đọc '+readLabel+' · tìm thấy '+s.findings.length+' trường. '+(s.findings.length?'Đối chiếu trước khi điền.':'Có thể xem chữ đã đọc và nhập tay, hoặc bật OCR để đọc lại.'));
    }catch(e){if(generation===s.generation&&current(s))message(s,e.message||'Chưa đọc được tài liệu này. Có thể giữ tệp và nhập tay.',true);}
    finally{if(generation===s.generation){s.processing=false;if(current(s))mount(s);if(s.worker){const worker=s.worker;s.worker=null;await worker.terminate().catch(()=>{});}}}
  }
  async function cancel(){const s=state;if(!s)return;s.generation++;s.processing=false;if(s.worker){await s.worker.terminate().catch(()=>{});s.worker=null;}if(current(s)){message(s,'Đã dừng đọc. Tệp vẫn được giữ để đính kèm.');mount(s);}}
  async function showSource(s,f,page){
    if(!current(s))return;
    s.viewFile=f;
    const viewer=$('docViewer'),wrap=$('docCanvasWrap'),token={};s.viewToken=token;viewer.hidden=false;wrap.replaceChildren(el('p','doc-help','Đang mở tài liệu…'));
    const active=()=>current(s)&&s.viewToken===token&&viewer.isConnected;
    const pdf=/\.pdf$/i.test(f.name);$('docPrev').hidden=!pdf;$('docNext').hidden=!pdf;
    try{
      if(pdf){
        const doc=await getPDF(s,f);f.page=Math.max(1,Math.min(doc.numPages,page||f.page||1));
        const canvas=await pdfCanvas(doc,f.page,1.4);if(!active())return;
        $('docPageLabel').textContent='Trang '+f.page+' / '+doc.numPages;$('docPrev').disabled=f.page===1;$('docNext').disabled=f.page===doc.numPages;wrap.replaceChildren(canvas);
      }else if(/\.(png|jpe?g)$/i.test(f.name)){
        const bitmap=await createImageBitmap(await asFile(s,f)),canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;canvas.getContext('2d').drawImage(bitmap,0,0);bitmap.close();if(active()){$('docPageLabel').textContent='Ảnh đính kèm';wrap.replaceChildren(canvas);}
      }else{const lines=await docxLines(await asFile(s,f));if(active()){wrap.replaceChildren(el('pre','',lines.join('\n')));$('docPageLabel').textContent='Nội dung Word';}}
    }catch(e){if(active())wrap.replaceChildren(el('p','doc-error',e.message));}
    if(active())viewer.scrollIntoView({block:'nearest'});
  }
  async function remove(s,f){
    if(s.processing||BUSY)return;
    if(f.id&&!confirm('Gỡ tệp “'+f.name+'” khỏi hồ sơ trên máy chủ?'))return;
    try{if(f.id)await request(endpoint(s.key)+'/'+f.id,{method:'DELETE'});
      s.files=s.files.filter(x=>x!==f);
      await f.doc?.loadingTask.destroy().catch(()=>{});
      if(s.selected===f){s.selected=null;s.findings=[];s.pages=[];}
      if(!s.files.length)message(s,'');
      if(current(s)){mount(s);updateDirty();}
    }catch(e){message(s,'Chưa gỡ được tệp: '+e.message,true);}
  }
  function review(s,body){
    if(!s.findings.length)return;
    const numbers=s.findings.find(f=>f.key==='sodon')?.options.map(o=>o.value)||[],currentNo=$('p_sodon')?.value.trim();
    const numberConflict=numbers.length>1||(numbers.length>0&&currentNo&&!numbers.includes(currentNo));
    if(numberConflict)body.append(el('p','doc-reason',numbers.length>1?'Tài liệu có nhiều số đơn. Kiểm tra và chỉ chọn thông tin của đơn này.':'Số đơn trong tài liệu khác số đơn đang nhập. Kiểm tra trước khi điền.'));
    const review=el('div','doc-review');
    for(const field of s.findings){
      const option=field.options[0],row=el('div','doc-review-row'),check=el('input');check.type='checkbox';check.dataset.docField=field.key;check.setAttribute('aria-label','Điền '+field.label);
      const old=$('p_'+field.key)?.value||'';check.checked=!numberConflict&&!old&&!!option.value&&!option.reason&&!option.ocr&&field.options.length===1;
      const label=el('label','',field.label),input=el('input');input.id='docValue_'+field.key;label.htmlFor=input.id;input.type=field.kind==='date'?'date':'text';input.value=option.value;
      const proposed=el('div','doc-proposed'),source=el('div','doc-source'),reason=el('div','doc-reason');
      const sourceFile=s.resultFile;
      const show=opt=>{source.replaceChildren(btn(opt.page?'Trang '+opt.page:'Đoạn trong Word',()=>showSource(s,sourceFile,opt.page)));source.append(document.createTextNode((opt.ocr?' · OCR':'')+' · '+opt.excerpt.slice(0,700)));reason.textContent=opt.reason||(field.options.length>1?'Có nhiều giá trị; chọn đúng thông tin của đơn này.':old&&old!==opt.value?'Ô hiện có thông tin. Chỉ ghi đè nếu chọn trường này.':'');};
      if(field.options.length>1){const select=el('select');select.setAttribute('aria-label','Chọn '+field.label+' từ tài liệu');field.options.forEach((o,i)=>{const n=el('option','',o.value||o.excerpt);n.value=i;select.append(n);});select.onchange=()=>{const opt=field.options[select.value];input.value=opt.value;check.checked=false;show(opt);count();};proposed.append(select);}
      show(option);check.onchange=count;input.oninput=count;proposed.append(input,source,reason);row.append(check,label,proposed);review.append(row);
    }
    body.append(review);const actions=el('div','doc-apply'),apply=btn('Điền các trường đã chọn',()=>applySelected(s),true);apply.id='docApply';const selected=el('span');selected.id='docSelectedCount';actions.append(apply,selected);body.append(actions);queueMicrotask(count);
  }
  function count(){const selected=[...document.querySelectorAll('#caseDocuments [data-doc-field]:checked')];if($('docSelectedCount'))$('docSelectedCount').textContent=selected.length+' trường · bấm Lưu để ghi nhận';if($('docApply'))$('docApply').disabled=!selected.length||state.processing||BUSY;}
  function applySelected(s){
    if(!current(s)||s.processing||BUSY)return;
    const selected=[...document.querySelectorAll('#caseDocuments [data-doc-field]:checked')],changes=[];
    for(const check of selected){const key=check.dataset.docField,source=$('docValue_'+key),target=$('p_'+key);if(!target||!source.value.trim()||!source.validity.valid){message(s,'Kiểm tra giá trị và ngày của các trường đã chọn.',true);return;}if(target.tagName==='SELECT'&&![...target.options].some(o=>o.value===source.value)){message(s,'Giá trị '+source.value+' chưa có trong danh mục. Chọn lại trong biểu mẫu.',true);return;}if(key==='id'&&!parseEditableReference(source.value)){message(s,'Mã hồ sơ cần đầy đủ, ví dụ 1790/SG005/VN.',true);return;}changes.push({target,value:source.value.trim()});}
    if(changes.some(c=>c.target.value&&c.target.value!==c.value)&&!confirm('Một số trường đang có thông tin. Ghi đè các trường đã chọn từ tài liệu?'))return;
    for(const change of changes){change.target.value=change.value;change.target.dispatchEvent(new Event('input',{bubbles:true}));change.target.dispatchEvent(new Event('change',{bubbles:true}));change.target.classList.add('doc-filled');}
    message(s,'Đã điền '+changes.length+' trường. Kiểm tra biểu mẫu rồi bấm Lưu.');toast('Đã điền '+changes.length+' trường từ tài liệu.');
  }
  function mount(s){
    if(!current(s))return;$('caseDocuments')?.remove();
    const attach=$('docAttach');
    if(attach)attach.disabled=s.processing||BUSY;
    const section=el('section');section.id='caseDocuments';section.setAttribute('aria-label','Tờ khai và tài liệu đính kèm');
    section.hidden=!s.files.length&&!s.error;
    const body=el('div','doc-body');body.append(el('p','doc-help','PDF, Word .docx, JPG/PNG · tối đa 25 MB/tệp. Đọc thông tin → đối chiếu → chọn trường để điền. Tệp được lưu trên máy chủ khi bấm Lưu.'));
    const list=el('div','doc-files');
    for(const f of s.files){
      const row=el('div','doc-file');row.append(el('span','doc-file-name',f.name),el('small','',bytesLabel(f.size)+' · '+(f.id?'Đã lưu':'Chờ lưu')));
      row.append(btn('Đọc thông tin',()=>read(f)),btn('Xem',()=>{s.selected=f;showSource(s,f,1);}));
      if(f.id){const a=el('a','btn','Tải về');a.href=endpoint(s.key)+'/'+f.id+'?download=1';a.download=f.name;row.append(a);}
      row.append(btn('Gỡ',()=>remove(s,f)));list.append(row);
    }
    body.append(list);
    const f=s.selected;
    if(f){const range=el('div','doc-range');
      if(/\.pdf$/i.test(f.name)&&f.doc){range.append(document.createTextNode('Trang'));for(const [key,value]of [['from',f.from||1],['to',f.to||Math.min(5,f.doc.numPages)]]){const n=el('input');n.type='number';n.min=1;n.max=f.doc.numPages;n.value=value;n.setAttribute('aria-label',key==='from'?'Từ trang':'Đến trang');n.onchange=()=>f[key]=Number(n.value);range.append(n);if(key==='from')range.append(document.createTextNode('đến'));}}
      const label=el('label'),force=el('input');force.type='checkbox';force.id='docForceOCR';label.append(force,document.createTextNode('OCR ảnh/scan (tối đa 5 trang)'));if(/\.pdf$/i.test(f.name))range.append(label);
      range.append(btn('Đọc lại',()=>read(f,force.checked)));body.append(range);
    }
    const status=el('div','doc-status'+(s.error?' doc-error':''),s.message);status.id='docStatus';status.setAttribute('role','status');body.append(status);if(s.processing)body.append(btn('Dừng đọc',cancel));
    if(!s.processing)review(s,body);
    if(s.pages.length){const details=el('details'),summary=el('summary','','Xem toàn bộ chữ đã đọc');details.append(summary,el('pre','',s.pages.map(p=>(p.page?'Trang '+p.page:'Word')+'\n'+p.lines.join('\n')).join('\n\n')));body.append(details);}
    const viewer=el('div','doc-preview');viewer.id='docViewer';viewer.hidden=true;const nav=el('div','doc-preview-nav'),label=el('span');label.id='docPageLabel';const prev=btn('‹',()=>showSource(s,s.viewFile,(s.viewFile?.page||1)-1)),next=btn('›',()=>showSource(s,s.viewFile,(s.viewFile?.page||1)+1));prev.id='docPrev';prev.setAttribute('aria-label','Trang trước');next.id='docNext';next.setAttribute('aria-label','Trang sau');nav.append(prev,label,next,btn('Ẩn tài liệu',()=>viewer.hidden=true));const canvas=el('div','doc-canvas-wrap');canvas.id='docCanvasWrap';viewer.append(nav,canvas);body.append(viewer);
    section.append(body);$('panelBody').insertBefore(section,$('pform'));
    section.ondragover=e=>e.preventDefault();section.ondrop=e=>{e.preventDefault();choose([...e.dataTransfer.files]);};
    if(s.processing)for(const button of section.querySelectorAll('button,input'))if(button.textContent!=='Dừng đọc')button.disabled=true;
  }
  async function persist(caseId){
    const s=state;if(!s)return '';s.key=caseId;
    const errors=[];
    for(const f of s.files.filter(f=>!f.id)){
      try{const response=await fetch(endpoint(caseId),{method:'POST',headers:DocketView.requestHeaders('POST',{'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(f.name)}),body:f.file});const result=await response.json();if(!response.ok)throw new Error(result.error||'Tải tệp thất bại');Object.assign(f,result);}
      catch(e){errors.push(f.name+': '+DocketView.notice(e.message));}
    }
    if(errors.length){s.message='Hồ sơ đã lưu. Có '+errors.length+' tệp chưa lưu; bấm Lưu để thử lại.\n'+errors.join('\n');s.error=true;return s.message;}
    s.message=s.files.length?'Đã lưu '+s.files.length+' tài liệu trên máy chủ.':'';s.error=false;return '';
  }
  globalThis.DocketDocuments={open,close:dispose,pending,persist,isProcessing:()=>!!state?.processing};
  if(typeof SEL!=='undefined'&&SEL&&!$('panel').hidden)void open(SEL);
})();
