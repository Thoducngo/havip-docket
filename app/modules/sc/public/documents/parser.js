'use strict';
(() => {
  const fold=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').toLowerCase();
  const fields=[['id','Mã hồ sơ'],['loai','Loại'],['sodon','Số đơn'],['ngaynop_iso','Ngày nộp đơn','date'],['ten','Tên sáng chế'],['chudon','Người nộp đơn'],['diachi','Địa chỉ người nộp đơn'],['sobang','Số bằng'],['ngaycap_iso','Ngày cấp bằng','date'],['han_tdnd_iso','Hạn TĐND','date']].map(([key,label,kind])=>({key,label,kind}));
  function date(raw,english){
    let m=String(raw).match(/\b(\d{4})-(\d{2})-(\d{2})\b/),y,mo,d;
    if(m)[,y,mo,d]=m;
    else{
      m=fold(raw).match(/(?:ngay\s*)?(\d{1,2})\s*(?:[/.\-]|thang)\s*(\d{1,2})\s*(?:[/.\-]|nam)\s*(\d{4})/);
      if(!m)return {value:'',reason:'Chưa xác định được ngày; cần kiểm tra nguồn.'};
      [,d,mo,y]=m;
      if(english&&+d<=12&&+mo<=12&&+d!==+mo)return {value:'',reason:'Chưa rõ dd/mm hay mm/dd. Đối chiếu và chọn lại ngày.'};
      if(english&&+mo>12&&+d<=12)[d,mo]=[mo,d];
    }
    const value=[y,String(mo).padStart(2,'0'),String(d).padStart(2,'0')].join('-'),check=new Date(value+'T00:00:00Z');
    return Number.isFinite(+check)&&check.toISOString().slice(0,10)===value?{value,reason:''}:{value:'',reason:'Ngày không hợp lệ; cần kiểm tra nguồn.'};
  }
  const boundary=/^(?:\d{1,2}\s*$|phan loai|nguoi nop don|chu don|tac gia|dai dien|dia chi|address|applicant|inventor|representative|quoc tich|nationality|dien thoai|telephone|phone|email|so can cuoc|ma so thue|so don|application|ngay nop|filing date|date of filing|ten (?:sang che|day du)|title|ho va ten|yeu cau|chi dan|phi[, ]|so chung tu|chu ky|signature|kinh gui|noi nhan|ngay ky|ten co quan|ten nhiem vu|ma so nhiem vu|nguon goc|cong bo|ngoai |nguoi nop don dong thoi|patent number|grant date|page\b)/i;
  function parse(pages){
    const found=[];
    const add=(key,value,page,excerpt,reason='')=>{value=String(value||'').trim();if((!value&&!reason)||value.length>2400||/^\[.*\]$/.test(value))return;found.push({key,value,page:page.page,source:page.source||'',excerpt,reason,ocr:!!page.ocr});};
    for(const page of pages){
      const lines=page.lines.map(s=>String(s).normalize('NFC').replace(/\s+/g,' ').trim()).map(s=>page.ocr?s.replace(/^(?:[^\p{L}\p{N}]*\(?\d{1,2}\)?[.)]?\s+|[^\p{L}\p{N}]+(?=[\p{L}]))/u,''):s).filter(Boolean),all=fold(lines.join('\n'));
      const vietnamese=/to khai|cuc so huu tri tue|ten sang che|ngay nop don/.test(all);
      const priorityPage=/yeu cau huong quyen uu tien|claim(?:ed)? priority/.test(all);
      const hasStamp=/dau nhan don/.test(all),hasStampNumber=/apl\.?\s*no\b/.test(all);
      if(page.ocr&&/dau nhan don/.test(all)&&!priorityPage){
        const end=lines.findIndex(line=>/^nguon goc don\b/.test(fold(line))),stamp=lines.slice(0,end<0?16:Math.min(16,end)).filter(line=>!/(?:quoc te|uu tien|don tach|chuyen doi)/.test(fold(line))),numbers=stamp.flatMap(line=>[...line.matchAll(/\b[12]-\d{4}-\d{4,7}\b/g)].map(m=>({value:m[0],line}))),dates=stamp.flatMap(line=>[...line.matchAll(/\b\d{1,2}[/.]\d{1,2}[/.]\d{4}\b/g)].map(m=>({value:m[0],line})));
        if(new Set(numbers.map(n=>n.value)).size===1)add('sodon',numbers[0].value,page,numbers[0].line,'Kết quả OCR ở dấu nhận đơn; đối chiếu với ảnh gốc.');
        if(new Set(dates.map(n=>n.value)).size===1){const d=date(dates[0].value,false);add('ngaynop_iso',d.value,page,dates[0].line,d.reason||'Kết quả OCR ở dấu nhận đơn; đối chiếu với ảnh gốc.');}
      }
      function nextValue(i,inline,multiline){
        let value=inline.trim(),used=[lines[i]],at=i+1;
        if(!value){
          while(at<lines.length&&/^\(.*\)$/.test(lines[at]))at++;
          if(at<lines.length&&!boundary.test(fold(lines[at]))&&!/^\(.*\)$/.test(lines[at])){value=lines[at++];used.push(value);}
        }
        if(multiline&&value)while(at<Math.min(lines.length,i+6)&&!boundary.test(fold(lines[at]))&&!/^\(.*\)$/.test(lines[at])){value+=' '+lines[at];used.push(lines[at++]);}
        return {value,excerpt:used.join('\n')};
      }
      let section='';
      for(let i=0;i<lines.length;i++){
        const line=lines[i],low=fold(line);
        if(/^(?:\d+[.)]?\s*)?(?:dai dien|tac gia|representative|inventor)\b/.test(low))section='other';
        else if(/^(?:\d+[.)]?\s*)?(?:nguoi nop don|chu don|applicant)(?:\s*\([^)]*\))?\s*[:：]?$/.test(low))section='applicant';
        const ref=line.match(/^\s*((?:\d[\w.\-–]*\/)?\d[\w.\-–]*\/[A-Z]{2}\d+\/(?:VN|KH|LA|MM))\s*$/i);
        if(ref)add('id',ref[1],page,line);
        if(/^\s*[xX✓☒]\s*bang doc quyen giai phap huu ich\b/i.test(low))add('loai','Giải pháp hữu ích',page,line);
        else if(/^\s*[xX✓☒]\s*bang doc quyen sang che\b/i.test(low))add('loai','Sáng chế',page,line);
        const title=/^(?:ten (?:sang che|giai phap huu ich)|title of (?:the )?invention|invention title)\s*[:：]?\s*/i.exec(low);
        if(title){let inline=line.slice(title[0].length);if(/^phan loai/.test(fold(inline)))inline='';const v=nextValue(i,inline,true);if(page.ocr)v.value=v.value.replace(/\s*\(Chi ti[eế]t.*$/i,'');add('ten',v.value,page,v.excerpt);}
        const named=/^(?:ten day du|ho va ten|name)\s*[:：]\s*/.exec(low);
        const applicant=/^(?:nguoi nop don|chu don|applicant(?: name)?|name of applicant)\s*[:：]\s*/.exec(low);
        if(applicant||section==='applicant'&&named){const m=applicant||named,v=nextValue(i,line.slice(m[0].length),true);add('chudon',v.value,page,v.excerpt);}
        const address=/^(?:dia chi nguoi nop don|dia chi chu don|applicant(?:'s)? address|address of applicant)\s*[:：]?\s*/.exec(low)||section==='applicant'&&/^(?:dia chi|address)\s*[:：]\s*/.exec(low);
        if(address){const v=nextValue(i,line.slice(address[0].length),true);add('diachi',v.value,page,v.excerpt);}
        if(!priorityPage){
          const app=/^(?:so don(?: dang ky)?(?: sang che)?|application (?:number|no\.?))\s*[:：/]?\s*/i.exec(low);
          if(app){let value=line.slice(app[0].length),excerpt=line;for(let j=i+1;!/(?:[12]-\d{4}-\d{4,7}|KH\/|PCT\/)/i.test(value)&&j<=i+2&&j<lines.length;j++){if(/^(?:apl\.?\s*no\.?|app\.?\s*no\.?)$/i.test(lines[j])){excerpt+='\n'+lines[j];continue;}value=lines[j];excerpt+='\n'+value;break;}
            const number=value.replace(/[–—−]/g,'-').match(/(?:[12]-\d{4}-\d{4,7}|KH\/[A-Z]\/?\d{4}\/\d{3,8}(?:\s+(?:EP|PCT))?|PCT\/[A-Z]{2}\d{4}\/\d{4,8}|[A-Z]{1,3}\d{4,12})/i);if(number)add('sodon',number[0],page,excerpt);
          }
          const filing=/^(?:ngay nop don\b(?!\s+(?:quoc te|uu tien|goc))|filing date\b|date of filing\b)\s*[:：]?\s*/i.exec(low)||(hasStamp&&hasStampNumber&&/^date(?=\s+\d)\s*/i.exec(low));
          if(filing){let v=nextValue(i,line.slice(filing[0].length),false);if(!v.value&&i+1<lines.length&&/^\d{1,2}[/.\-]\d{1,2}[/.\-]\d{4}$/.test(lines[i+1]))v={value:lines[i+1],excerpt:line+'\n'+lines[i+1]};if(v.value){const d=date(v.value,!vietnamese);add('ngaynop_iso',d.value,page,v.excerpt,d.reason);}}
        }
        for(const [key,re,isDate] of [['sobang',/^(?:so bang(?: doc quyen)?(?: sang che| giai phap huu ich)?|patent (?:number|no\.?))\s*[:：]?\s*/i,false],['ngaycap_iso',/^(?:ngay cap bang|grant date|date of grant)\s*[:：]?\s*/i,true],['han_tdnd_iso',/^(?:han (?:nop )?(?:yeu cau )?(?:tham dinh noi dung|tdnd)|substantive examination deadline)\s*[:：]?\s*/i,true]]){
          const m=re.exec(low);if(!m)continue;const v=nextValue(i,line.slice(m[0].length),false);if(!v.value)continue;
          if(isDate){const d=date(v.value,!vietnamese);add(key,d.value,page,v.excerpt,d.reason);}else if(/^\d[\w/ .-]{0,40}$/.test(v.value))add(key,v.value,page,v.excerpt);
        }
      }
    }
    return fields.map(field=>{
      const options=[...new Map(found.filter(f=>f.key===field.key).map(f=>[(f.value||f.excerpt).toLowerCase(),f])).values()];
      return options.length?{...field,options}:null;
    }).filter(Boolean);
  }
  const api={parse,date,fold};globalThis.DocketDocumentParser=api;if(typeof module!=='undefined')module.exports=api;
})();
