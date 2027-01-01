(() => {
"use strict";
const API=window.ERINA_APPLICATION_FORM_API;
if(!API){console.error("ERINA BUSINESSの注文データに接続できません。");return;}
const REF_W=1086,REF_H=1448;
const ROWS=[513,536,559,582,605,629,653,676,700,724,746,769,792,816,839,861,885,908,931,955,978,1002,1026,1049,1072,1096];
const LEFT=[
["K01",["フェーシャルスクラブクリーム"]],["K02",["ジェントルウォッシュ"]],["K03",["トーナー＆フレッシュナー","トーナーアンドフレッシュナー"]],["K04",["モイスチャライザー"]],["K06",["Jオイル","ジェイオイル"]],["K08",["ナイトクリーム"]],["K20",["サンスクリーンモイスチャライザー","サンスクリーン"]],["K21",["RJリゾートメントシャンプー","RJリペアメントシャンプー"]],["K27",["GWSエッセンス"]],["K29",["スキンライトナークリーム"]],["K36",["フェースコンディショニングパウダー"]],["K42",["ベータシンセンAOディクーナー","ベータシンセンAOトナー","ベータシンセンA0ディクーナー"]],["K45",["ベータシンセンAOデイクリーム","ベータシンセンA0デイクリーム"]],["K49",["P歯磨き","歯磨き2本入り"]],["K50",["エリナシャンプー"]],["K51",["エリナコンディショナー"]],["K52",["ヘアリアクティブ"]],["K72",["オールパーパスクリーナー"]],["K73",["エリナバイオホワイトエッセンス"]],["92W",["ケリーナII浄水器","ケリーナ2浄水器"]],["92B",["カーボリンII","カーボリン2"]],["90C",["セラリン"]]
];
const RIGHT=[
["E10",["Aプロテインブレンド","Aプロティンブレンド"]],["E11",["Bファイバーブレンド"]],["E12",["Cナチュラルエナジー"]],["E17",["ビー・ボラン","ビーボラン"]],["E22",["エスシーエム"]],["E24",["ローヤルゼリー"]],["E25",["プロポリス"]],["E30",["メガカルシウム"]],["E33",["キャサンファイバードリンク"]],["F/T34",["エリナ高麗人参エキス","高麗人参エキス"]],["E39",["エリナグリーン"]],["E46",["ジョイントジョイ"]],["E47",["ロイヤルナチュラルタブレット"]],["E48",["エリナアイケア"]],["E54",["エリナ果菜"]],["E56",["ABCクイック"]],["E58",["ファットファイヤー"]],["E59",["ザ・ビューティーラーニングカプセル","ビューティーラーニングカプセル"]],["E63",["メガオメガ3","メガオメガ３"]],["E66",["レモンアロエ濃縮ジュース"]],["E67",["アップルピーチアロエ濃縮ジュース","アップルピーチアロエ"]],["E68",["クランベリーアロエ濃縮ジュース","クランベリーアロエ"]],["E69",["エリナノビルチンプラス"]],["E75",["イムノバリア"]],["E76",["エリラックス"]]
];
const norm=v=>String(v||"").normalize("NFKC").toUpperCase().replace(/[\s　・･、。，．,._‐-]/g,"").replace(/\//g,"");
const findProduct=item=>API.getProducts().find(p=>String(p.id)===String(item.productId));
function codeFor(item){
 const p=findProduct(item),all=[...LEFT,...RIGHT],known=new Map(all.map(([c])=>[norm(c),c]));
 const vals=[item.productCode,item.product_code,item.code,item.itemCode,item.item_code,item.sku,p&&p.product_code,p&&p.productCode,p&&p.code,p&&p.item_code,p&&p.itemCode,p&&p.sku];
 for(const v of vals){const k=norm(v);if(k&&known.has(k))return known.get(k);}
 const name=norm(item.name||(p&&p.name)||"");
 for(const [c,aliases] of all)if(aliases.some(a=>{const z=norm(a);return z.length>=4&&name.includes(z);}))return c;
 return "";
}
function fmtDate(v){const m=String(v||"").match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);return m?m[1]+"年"+Number(m[2])+"月"+Number(m[3])+"日":String(v||"");}
function formatMemberNumber(value){
 return String(value||"").replace(/\D/g,"").slice(0,9);
}
function formatPhoneNumber(value){
 const digits=String(value||"").replace(/\D/g,"");
 const match=digits.match(/^(080|090)(\d{4})(\d{4})$/);
 return match?{area:match[1],first:match[2],last:match[3],formatted:true}:{area:"",first:"",last:"",formatted:false,raw:String(value||"")};
}
function putText(ctx,s,l,t,v,x,y,w,fs,align){
 if(v===null||v===undefined||String(v)==="")return;
 const txt=String(v),max=w*s,family='"Noto Sans JP","Hiragino Kaku Gothic ProN","Yu Gothic",sans-serif';
 // 記入欄の余白が目立たないよう基準サイズを約22%拡大。長文・大きな金額は枠幅に合わせて自動縮小。
 let size=fs*s*1.22;ctx.textAlign=align||"left";ctx.textBaseline="middle";ctx.fillStyle="#171313";ctx.font="600 "+size+"px "+family;
 while(ctx.measureText(txt).width>max&&size>10*s){size-=.5*s;ctx.font="600 "+size+"px "+family;}
 ctx.fillText(txt,l+x*s,t+y*s,max);
}
function recolorTemplateInk(ctx,s,left,top,x1,y1,x2,y2,color){
 const px=Math.round(left+x1*s),py=Math.round(top+y1*s),w=Math.round((x2-x1)*s),h=Math.round((y2-y1)*s);
 const imageData=ctx.getImageData(px,py,w,h),d=imageData.data;
 for(let i=0;i<d.length;i+=4){
  if(d[i]<244&&d[i+1]<219&&d[i+2]<219){d[i]=color[0];d[i+1]=color[1];d[i+2]=color[2];}
 }
 ctx.putImageData(imageData,px,py);
}
function restoreOriginalRedInk(ctx,s,left,top){
 const red=[205,109,109],redLower=[198,65,60],redPhrase=[194,82,85];
 // 申込書上部の赤い注意書き（枠と3行の本文）を元の赤色に戻す。
 recolorTemplateInk(ctx,s,left,top,64,64,842,124,red);
 // 下部の受領文にある赤文字「金額」と「商品と引き換えに、現金にて」。
 recolorTemplateInk(ctx,s,left,top,642,1198,676,1218,redLower);
 recolorTemplateInk(ctx,s,left,top,716,1198,894,1218,redPhrase);
 // 「新規・継続」欄の赤い枠線。文字には触れないよう枠だけを描き直す。
 ctx.save();ctx.strokeStyle="rgb(198,65,60)";ctx.lineWidth=1.6*s;
 ctx.strokeRect(left+64*s,top+19*s,155*s,34*s);ctx.restore();
}
function createFormPage(order,image){
 const c=document.createElement("canvas");c.width=2480;c.height=3508;const ctx=c.getContext("2d");
 ctx.fillStyle="#fff";ctx.fillRect(0,0,c.width,c.height);
 const s=c.height/REF_H;
 const renderedWidth=image.naturalWidth*s;
 const cropLeft=(renderedWidth-c.width)/2;
 const left=-cropLeft,top=0;
 ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality="high";
 ctx.drawImage(image,left,top,renderedWidth,c.height);
 // 元画像で赤印刷だった箇所を、単色化された共通画像から色復元する。
 restoreOriginalRedInk(ctx,s,left,top);
 // E17 ビー・ボランは1.25pt。元の「1」だけを消し、罫線は残して印字する。
 ctx.fillStyle="#f6ddda";
 ctx.fillRect(left+765*s,top+583*s,35*s,18*s);
 putText(ctx,s,left,top,"1.25",783,592,36,15,"center");
 const customer=API.getCustomers().find(v=>String(v.id)===String(order.customerId))||{};
 const customerName=order.customerName||customer.name||"";
 const memberNumber=formatMemberNumber(order.customerMemberNumber||customer.memberNumber||"");
 const customerAddress=order.customerAddress||customer.address||"";
 const referrer=API.getCustomers().find(v=>String(v.id)===String(order.referrerCustomerId))||{};
 const referrerName=order.referrerName||referrer.name||customer.referrerName||"";
 const referrerNumber=formatMemberNumber(order.referrerMemberNumber||referrer.memberNumber||customer.referrerMemberNumber||"");
 const phone=formatPhoneNumber(order.customerPhone||customer.phone||"");

 // お客様氏名・会員番号・住所はラベルの右側に、帳票本文と同程度の大きさで配置。
 putText(ctx,s,left,top,customerName,230,181,250,23,"left");
 putText(ctx,s,left,top,memberNumber.slice(0,2),207,201,48,19,"center");
 putText(ctx,s,left,top,memberNumber.slice(2,4),300,201,48,19,"center");
 putText(ctx,s,left,top,memberNumber.slice(4,9),416,201,88,19,"center");
 putText(ctx,s,left,top,customerAddress,155,246,360,18,"left");

 // 紹介者は伝票右上の「紹介会員」欄に印字する。
 putText(ctx,s,left,top,referrerName,785,181,235,21,"left");
 putText(ctx,s,left,top,referrerNumber.slice(0,2),765,201,45,17,"center");
 putText(ctx,s,left,top,referrerNumber.slice(2,4),850,201,45,17,"center");
 putText(ctx,s,left,top,referrerNumber.slice(4,9),935,201,78,17,"center");

 // 携帯番号は（080）1234-5678の形に分け、先頭3桁だけを括弧内へ配置。
 if(phone.formatted){
  putText(ctx,s,left,top,phone.area,220,263,55,19,"center");
  putText(ctx,s,left,top,phone.first,335,263,65,19,"center");
  putText(ctx,s,left,top,phone.last,430,263,65,19,"center");
 }else{
  putText(ctx,s,left,top,phone.raw,190,263,500,18,"left");
 }
 const fixed=[],extra=[];
 (Array.isArray(order.items)?order.items:[]).forEach(item=>{
  const promo=API.isPromotionalProduct(item),code=codeFor(item),qty=Math.max(0,Number(item.quantity||0)),unit=Number(item.unitPrice||0),amount=Number(item.subtotal!==undefined?item.subtotal:unit*qty),p=findProduct(item);
  const unitPt=promo?0:Number(item.unitPoints||(p&&p.points)||0),points=promo?0:Number(item.subtotalPoints!==undefined?item.subtotalPoints:unitPt*qty);
  const row={item,code,promo,qty,unit,amount,unitPt,points};if(code&&!promo)fixed.push(row);else extra.push(row);
 });
 const leftMap=new Map(LEFT.map(([c],i)=>[norm(c),i])),rightMap=new Map(RIGHT.map(([c],i)=>[norm(c),i]));
 fixed.forEach(row=>{
  const k=norm(row.code);let side="left",i=leftMap.get(k);if(i===undefined){side="right";i=rightMap.get(k);}if(i===undefined){extra.push(row);return;}
  const y=(ROWS[i]+ROWS[i+1])/2,col=side==="left"?{unit:356,qty:405,amount:462,pt:521}:{unit:835,qty:883,amount:943,pt:1004};
  putText(ctx,s,left,top,row.unit.toLocaleString("ja-JP"),col.unit,y,55,15,"center");
  putText(ctx,s,left,top,String(row.qty),col.qty,y,40,15,"center");
  putText(ctx,s,left,top,row.amount.toLocaleString("ja-JP"),col.amount,y,72,15,"center");
  putText(ctx,s,left,top,row.points?String(Number(row.points.toFixed(2))):"0",col.pt,y,38,14,"center");
 });
 const slots=[{code:95,name:245,point:380,qty:422,amount:500,y:333},{code:95,name:245,point:380,qty:422,amount:500,y:384},{code:590,name:730,point:860,qty:900,amount:970,y:333},{code:590,name:730,point:860,qty:900,amount:970,y:384}];
 extra.slice(0,4).forEach((r,i)=>{const a=slots[i];putText(ctx,s,left,top,r.code,a.code,a.y,55,14,"center");putText(ctx,s,left,top,r.item.name||"商品",a.name,a.y,205,15,"center");putText(ctx,s,left,top,r.promo?"0":String(Number(r.unitPt.toFixed(2))),a.point,a.y,35,14,"center");putText(ctx,s,left,top,String(r.qty),a.qty,a.y,38,15,"center");putText(ctx,s,left,top,r.amount.toLocaleString("ja-JP"),a.amount,a.y,90,15,"center");});
 // 申込日は空欄のままにします。
 putText(ctx,s,left,top,Number(order.points||0).toFixed(2).replace(/\.00$/,""),980,1138,65,18,"right");
 // 金額欄の印字位置はラベル末尾と「円（税込）」の間の空欄中央に合わせる。
 putText(ctx,s,left,top,Number(order.totalPrice||0).toLocaleString("ja-JP"),830,1177,150,19,"center");
 return {canvas:c,extra};
}
function createSupplement(order,rows,page){
 const c=document.createElement("canvas");c.width=1654;c.height=2339;const ctx=c.getContext("2d");ctx.fillStyle="#fff";ctx.fillRect(0,0,c.width,c.height);ctx.fillStyle="#171313";ctx.textBaseline="middle";
 ctx.font='bold 50px "Noto Sans JP","Hiragino Kaku Gothic ProN",sans-serif';ctx.fillText("申込書 別紙明細",110,130);
 ctx.font='29px "Noto Sans JP","Hiragino Kaku Gothic ProN",sans-serif';ctx.fillText("お客様："+(order.customerName||"一般購入"),110,195);ctx.fillText("注文日："+fmtDate(order.date),110,240);
 const heads=["商品コード","商品名","区分","単価","数量","金額","獲得pt"],widths=[160,470,220,190,140,250,150],x0=110,y0=320,rh=68;
 ctx.fillStyle="#f2f2f2";ctx.fillRect(x0,y0,widths.reduce((a,b)=>a+b,0),rh);ctx.strokeStyle="#777";ctx.lineWidth=2;ctx.font='bold 26px "Noto Sans JP","Hiragino Kaku Gothic ProN",sans-serif';let x=x0;
 heads.forEach((v,i)=>{ctx.strokeRect(x,y0,widths[i],rh);ctx.fillStyle="#171313";ctx.fillText(v,x+10,y0+rh/2);x+=widths[i];});
 rows.slice((page-1)*24,page*24).forEach((r,i)=>{const y=y0+rh*(i+1),vals=[r.code||"",r.item.name||"商品",r.promo?"販促品・集計対象外":"通常商品",r.unit.toLocaleString("ja-JP")+"円",r.qty+"個",r.amount.toLocaleString("ja-JP")+"円",r.promo?"0":Number(r.points||0).toFixed(2)+"pt"];let xx=x0;
 vals.forEach((v,j)=>{ctx.strokeRect(xx,y,widths[j],rh);ctx.font='24px "Noto Sans JP","Hiragino Kaku Gothic ProN",sans-serif';ctx.fillStyle="#171313";ctx.fillText(String(v),xx+8,y+rh/2,widths[j]-16);xx+=widths[j];});});
 return c;
}
function jpegBytes(canvas){const b64=canvas.toDataURL("image/jpeg",1).split(",")[1],binary=atob(b64),bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);return bytes;}
function makePdf(canvases){
 const enc=new TextEncoder(),count=2+canvases.length*3,parts=[],offsets=[0];let off=0;const pb=b=>{parts.push(b);off+=b.length;},pt=s=>pb(enc.encode(s));pt("%PDF-1.4\n");
 const pages=canvases.map((_,i)=>3+3*i),kids=pages.map(n=>n+" 0 R").join(" "),objects=[];objects[1]="<< /Type /Catalog /Pages 2 0 R >>";objects[2]="<< /Type /Pages /Kids ["+kids+"] /Count "+canvases.length+" >>";
 canvases.forEach((c,i)=>{const p=pages[i],im=p+1,co=p+2,j=jpegBytes(c);objects[p]="<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.276 841.89] /Resources << /XObject << /Im0 "+im+" 0 R >> >> /Contents "+co+" 0 R >>";objects[im]={image:true,bytes:j,width:c.width,height:c.height};const stream="q\n595.276 0 0 841.89 0 0 cm\n/Im0 Do\nQ\n";objects[co]="<< /Length "+enc.encode(stream).length+" >>\nstream\n"+stream+"endstream";});
 for(let id=1;id<=count;id++){offsets[id]=off;pt(id+" 0 obj\n");const o=objects[id];if(o&&o.image){pt("<< /Type /XObject /Subtype /Image /Width "+o.width+" /Height "+o.height+" /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length "+o.bytes.length+" >>\nstream\n");pb(o.bytes);pt("\nendstream\nendobj\n");}else pt(o+"\nendobj\n");}
 const xref=off;pt("xref\n0 "+(count+1)+"\n0000000000 65535 f \n");for(let id=1;id<=count;id++)pt(String(offsets[id]).padStart(10,"0")+" 00000 n \n");pt("trailer\n<< /Size "+(count+1)+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF");return new Blob(parts,{type:"application/pdf"});
}
const TEMPLATE_PARTS=[
 "./assets/erina-application-form-template-01.b64?v=application-form-shared-template-binaryfix-20261225",
 "./assets/erina-application-form-template-02.b64?v=application-form-shared-template-binaryfix-20261225",
 "./assets/erina-application-form-template-03.b64?v=application-form-shared-template-binaryfix-20261225",
 "./assets/erina-application-form-template-04.b64?v=application-form-shared-template-binaryfix-20261225",
 "./assets/erina-application-form-template-05.b64?v=application-form-shared-template-binaryfix-20261225",
 "./assets/erina-application-form-template-06.b64?v=application-form-shared-template-binaryfix-20261225"
];
let sharedTemplateImagePromise=null;
async function loadSharedTemplateImage(){
 // GitHubに保存した6分割ファイルはBase64文字列ではなく、PNGの生バイト列。
 // それぞれをArrayBufferで取得し、バイト単位で結合してから画像として開く。
 const buffers=await Promise.all(TEMPLATE_PARTS.map(async path=>{
  const response=await fetch(path,{cache:"no-store"});
  if(!response.ok)throw new Error("共通申込書画像を読み込めませんでした。");
  return response.arrayBuffer();
 }));
 const totalBytes=buffers.reduce((sum,buffer)=>sum+buffer.byteLength,0);
 if(!totalBytes)throw new Error("共通申込書画像のデータが空です。");
 const imageBytes=new Uint8Array(totalBytes);
 let offset=0;
 for(const buffer of buffers){
  imageBytes.set(new Uint8Array(buffer),offset);
  offset+=buffer.byteLength;
 }
 const imageBlob=new Blob([imageBytes],{type:"image/png"});
 const imageUrl=URL.createObjectURL(imageBlob);
 const image=new Image();
 image.src=imageUrl;
 try{
  await new Promise((resolve,reject)=>{
   image.onload=resolve;
   image.onerror=()=>reject(new Error("共通申込書画像を開けませんでした。"));
  });
 }finally{
  URL.revokeObjectURL(imageUrl);
 }
 if(Math.abs(image.naturalWidth/image.naturalHeight-REF_W/REF_H)>.035)
  throw new Error("共通申込書画像のサイズが正しくありません。");
 return image;
}
function getSharedTemplateImage(){
 if(!sharedTemplateImagePromise)sharedTemplateImagePromise=loadSharedTemplateImage();
 return sharedTemplateImagePromise;
}
async function downloadPdf(id){
 const order=API.getOrder(id);
 if(!order){alert("注文が見つかりません。");return;}
 try{
  const image=await getSharedTemplateImage();
  const result=createFormPage(order,image),canvases=[result.canvas],rest=result.extra.slice(4);
  for(let i=0;i<rest.length;i+=24)canvases.push(createSupplement(order,rest.slice(i,i+24),Math.floor(i/24)+1));
  const blob=makePdf(canvases),url=URL.createObjectURL(blob),a=document.createElement("a"),name=String(order.customerName||"一般購入").replace(/[\\/:*?"<>|]/g,"_");
  a.href=url;a.download="ERINA_申込書_"+String(order.date||"日付未設定")+"_"+name+".pdf";a.style.display="none";document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
 }catch(e){console.error("申込書PDF作成エラー",e);alert("申込書PDFを作成できませんでした。"+(e&&e.message?e.message:""));}
}
window.downloadERINAApplicationFormPDF=downloadPdf;
})();