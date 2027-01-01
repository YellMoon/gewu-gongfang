import React, {useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Input,Modal,Select,Table,Tag,message} from 'antd';
import {createPersonalFinanceClient,formatMinor} from '../services/personalFinanceClient.mjs';
import {readDesktopAuthorizationSession} from '../services/desktopAuthorizationSession.mjs';
import BillRelatedAccounts,{relatedAccountsReady,relatedAccountSnapshot} from './BillRelatedAccounts';
import {billMailboxMonitor,billFileKey} from '../services/billMailboxMonitor.mjs';
import '../layout/EditorModal.css';
import './DesktopBillMailbox.css';
const client={getMetadata:()=>createPersonalFinanceClient().getMetadata(),previewMailbox:(input:any)=>createPersonalFinanceClient().previewMailbox(input),importMailbox:(input:any,key:string)=>createPersonalFinanceClient().importMailbox(input,key)};
const errorText=(code:string)=>({FINANCE_SESSION_CHANGED:'登录状态已刷新，请重新验证这份文件',BILL_MAIL_OFFLINE:'当前离线，未重新检查收件箱；如有上次检测结果，会保留其检测时间。',BILL_PDF_ENCRYPTED:'等待输入这份 PDF 文件的打开密码',BILL_PDF_PASSWORD_INVALID:'PDF 打开密码不正确，请核对此行文件',BILL_EXCEL_ENCRYPTED:'等待输入这份 Excel 文件的打开密码',BILL_EXCEL_PASSWORD_INVALID:'Excel 打开密码不正确或加密格式不支持，请核对此行文件',BILL_ZIP_ENCRYPTED:'等待输入这份文件的解压密码',BILL_ZIP_PASSWORD_INVALID:'密码不正确或文件损坏，请核对此行文件对应的账单通知',BILL_MAIL_LINK_EXPIRED:'账单下载链接已失效，请重新导出并发送',BILL_MAIL_ACCESS_DENIED:'当前账号无权读取专用邮箱',BILL_MAIL_NOT_CONFIGURED:'专用邮箱尚未配置',BILL_MAIL_PREVIEW_DEFERRED:'尚未预览，请点击验证',BILL_MAIL_DOWNLOAD_FAILED:'账单下载失败，请重试',BILL_MAIL_PROVIDER_UNAVAILABLE:'邮箱暂不可用，请联网后重试',CLOUD_PERSONAL_FINANCE_IMPORT_SOURCE_CHANGED:'账单文件已变化，请重新验证和预览',CLOUD_PERSONAL_FINANCE_REVISION_CONFLICT:'云端数据已更新，请重新预览后再导入',CLOUD_PERSONAL_FINANCE_RELATED_ACCOUNT_SELECTION_REQUIRED:'关联产品存在多个账户，请确认后重新验证',CLOUD_PERSONAL_FINANCE_ACCOUNT_RESOLUTION_CHANGED:'来源账户已变化，请重新验证',CLOUD_PERSONAL_FINANCE_ACCOUNT_SELECTION_REQUIRED:'同一来源存在多个账户，请确认使用哪一个'} as Record<string,string>)[code]||`暂未完成：${code}`;
const diagnostics=(items:any[]=[])=>{const unique=[...new Set(items.map((item:any)=>item.message||errorText(item.code)))];return unique.slice(0,5).join('；')+(unique.length>5?`；另有 ${unique.length-5} 类提示`:'');};
const accountHint=(resolution:any)=>resolution?.status==='create'?`所属账户：${resolution.account.label} · ${resolution.account.currency}（确认导入时自动创建）`:resolution?.status==='matched'?`所属账户：${resolution.account.label||resolution.account.id} · ${resolution.account.currency||''}（已匹配）`:resolution?.status==='ambiguous'?'同一来源有多个账户，请在下方确认一个':resolution?.status==='archived'?'匹配账户已归档，请恢复账户或选择其他账户':resolution?.status==='manual'?'此格式无法唯一识别账户，请选择一次所属账户':'解锁后自动按账单来源匹配账户，缺少时创建，无需提前填写。';
const accountOptions=(accounts:any[],row:any)=>{const proposal=row.accountResolution?.account;const values=proposal&&!accounts.some(a=>a.id===proposal.id)?[...accounts,proposal]:accounts;return values.map(a=>({value:a.id,label:a.label+' · '+a.currency+(proposal?.id===a.id&&row.accountResolution?.status==='create'?' · 将自动创建':'')}));};
export default function DesktopBillMailbox(){
 const [state,setState]=useState<any>(()=>billMailboxMonitor.snapshot()),[open,setOpen]=useState(false),[accounts,setAccounts]=useState<any[]>([]),[imports,setImports]=useState<any[]>([]),[rows,setRows]=useState<Record<string,any>>({}),[working,setWorking]=useState(false),[failure,setFailure]=useState('');
 const active=useRef(true),scope=()=>{try{const s=readDesktopAuthorizationSession();return JSON.stringify([s.authContext.userId,s.authContext.activeRole,s.authContext.sessionId||s.authorization]);}catch{return '';}};
 const ownerRef=useRef(''),seen=useRef(''),operation=useRef(0),probed=useRef(new Set<string>()),latest=useRef(rows);latest.current=rows;
 const change=(key:string,patch:any)=>setRows(old=>({...old,[key]:{...old[key],...patch}}));
 useEffect(()=>{active.current=true;billMailboxMonitor.synchronize();const unsubscribe=billMailboxMonitor.subscribe((next:any)=>{if(!active.current)return;if(ownerRef.current!==next.scope){ownerRef.current=next.scope;operation.current++;latest.current={};setRows({});setAccounts([]);setImports([]);setFailure('');setWorking(false);setOpen(false);seen.current='';probed.current.clear();}setState(next);if(next.result){const signature=next.result.attachments.map(billFileKey).join('|');if(signature&&signature!==seen.current){seen.current=signature;setOpen(true);}}});
  const tick=()=>void billMailboxMonitor.tick();const show=()=>{setOpen(true);void billMailboxMonitor.check();};const refresh=()=>void billMailboxMonitor.check();window.addEventListener('bill-mailbox-open',show);window.addEventListener('bill-mailbox-check',refresh);window.addEventListener('online',tick);const timer=window.setInterval(tick,5000);tick();return()=>{active.current=false;operation.current++;unsubscribe();window.clearInterval(timer);window.removeEventListener('online',tick);window.removeEventListener('bill-mailbox-open',show);window.removeEventListener('bill-mailbox-check',refresh);billMailboxMonitor.reset();};},[]);
 useEffect(()=>{if(!open)return;const owner=scope();void client.getMetadata().then((data:any)=>{if(active.current&&scope()===owner){setAccounts(data.metadata.accounts.filter((a:any)=>a.status==='active'));setImports(data.metadata.imports||[]);}}).catch(()=>{if(active.current&&scope()===owner)setFailure('无法读取账户列表，请联网后重新打开窗口。');});},[open,state.scope,state.result?.checkedAt]);
 useEffect(()=>{if(!state.result||!imports.length)return;setRows(old=>{let next=old;for(const item of state.result.attachments){const hash=item.preview?.fileHash;if(!hash)continue;const key=billFileKey(item),row=old[key];if(row?.imported||row?.reviewed)continue;const prior=imports.find((entry:any)=>entry.fileHash===hash&&(!row?.accountId||row.accountId===entry.financialAccountId));if(prior){if(next===old)next={...old};next[key]={...row,accountId:prior.financialAccountId,imported:true,password:'',reviewed:null,preview:null,error:''};}}return next;});},[imports,state.result]);
 useEffect(()=>{if(!open||!imports.length||!state.result)return;const owner=scope();let cancelled=false;const jobs=state.result.attachments.filter((item:any)=>{const key=billFileKey(item),row=latest.current[key];return !item.preview?.fileHash&&!row?.sourceHash&&!row?.imported&&!probed.current.has(owner+key);}).slice(0,10);
  void (async()=>{for(const item of jobs){if(cancelled||!active.current||scope()!==owner)break;const key=billFileKey(item);probed.current.add(owner+key);change(key,{probing:true});try{const data=await client.previewMailbox({messageId:item.messageId,attachmentId:item.attachmentId});if(cancelled||!active.current||scope()!==owner)break;const hash=data.preview?.fileHash,accountId=latest.current[key]?.accountId;const prior=hash&&imports.find((entry:any)=>entry.fileHash===hash&&(!accountId||entry.financialAccountId===accountId));if(prior)change(key,{probing:false,sourceHash:hash,accountId:prior.financialAccountId,imported:true,password:'',reviewed:null,preview:null,error:''});else change(key,{probing:false,sourceHash:hash});}catch(e:any){if(!cancelled&&active.current&&scope()===owner)change(key,{probing:false,error:errorText(e.code)});}}})();return()=>{cancelled=true;for(const item of jobs)probed.current.delete(owner+billFileKey(item));};},[open,imports,state.scope,state.result?.checkedAt]);
 const items=state.result?.attachments||[];
 const verify=async(targets:any[])=>{const owner=scope(),n=++operation.current;const current=()=>active.current&&scope()===owner&&operation.current===n;setWorking(true);setFailure('');try{for(const item of targets){if(!current())break;const key=billFileKey(item),row={...latest.current[key]},password=row.password||undefined;change(key,{checking:true,error:'',reviewed:null,preview:null});try{const result=await client.previewMailbox({messageId:item.messageId,attachmentId:item.attachmentId,password,financialAccountId:row.accountId||undefined,relatedFinancialAccountIds:row.relatedAccountIds});if(!current())break;const resolution=result.preview.accountResolution||(row.accountId?{status:'matched',account:accounts.find(a=>a.id===row.accountId)||{id:row.accountId}}:{status:'manual'});const related=result.preview.relatedAccountResolutions||[];const valid=relatedAccountsReady(related)&&!result.preview.errors?.length&&!!result.preview.records?.length&&['matched','create'].includes(resolution.status);change(key,{checking:false,preview:result.preview,accountResolution:resolution,relatedAccountResolutions:related,error:valid?'':diagnostics(result.preview.errors)||(!result.preview.records?.length?'账单没有可导入记录':!relatedAccountsReady(related)?'请确认关联账户后重新验证':accountHint(resolution)),reviewed:valid?{password,financialAccountId:row.accountId||undefined,expectedFinancialAccountId:resolution.account.id,relatedFinancialAccountIds:row.relatedAccountIds,expectedRelatedFinancialAccountIds:relatedAccountSnapshot(related),fileHash:result.preview.fileHash,key:crypto.randomUUID()}:null});}catch(e:any){if(current())change(key,{checking:false,error:errorText(e.code)});}}}finally{if(current())setWorking(false);}};
 const importReviewed=async()=>{const owner=scope(),n=++operation.current;const current=()=>active.current&&scope()===owner&&operation.current===n;const selected=items.filter((item:any)=>latest.current[billFileKey(item)]?.selected!==false&&!latest.current[billFileKey(item)]?.imported);if(!selected.length)return;
  if(selected.some((item:any)=>{const row=latest.current[billFileKey(item)];return !row?.reviewed||row.reviewed.financialAccountId!==(row.accountId||undefined);})){setFailure('所选文件必须逐份验证成功并确认自动匹配的账户；请先处理未通过的文件，或取消勾选后再导入。');return;}
  setWorking(true);setFailure('');try{for(const item of selected){if(!current())break;const key=billFileKey(item),row=latest.current[key],reviewed={...row.reviewed};try{const result=await client.importMailbox({messageId:item.messageId,attachmentId:item.attachmentId,financialAccountId:reviewed.financialAccountId,expectedFinancialAccountId:reviewed.expectedFinancialAccountId,relatedFinancialAccountIds:reviewed.relatedFinancialAccountIds,expectedRelatedFinancialAccountIds:reviewed.expectedRelatedFinancialAccountIds,password:reviewed.password,expectedFileHash:reviewed.fileHash},reviewed.key);if(!current())break;if(result?.receipt?.mortgageAccountsCreated&&!result.receipt.replayed)message.info('已自动建立房贷账户，可在「总览与账户」补充资料');change(key,{imported:true,password:'',reviewed:null,preview:null,error:''});window.dispatchEvent(new Event('personal-finance-imported'));}catch(e:any){if(current()){change(key,{error:errorText(e.code)});setFailure('本批导入已暂停；已完成的文件已保留，请处理出错文件后重试。');}break;}}}finally{if(current())setWorking(false);}};
 const probing=items.some((item:any)=>rows[billFileKey(item)]?.probing);
 const selected=items.filter((item:any)=>rows[billFileKey(item)]?.selected!==false&&!rows[billFileKey(item)]?.imported);
 return (
  <Modal
   title="账单收件与逐份解锁"
   className="editor-modal bill-mailbox"
   open={open}
   centered
   width={800}
   onCancel={()=>{if(!working)setOpen(false);}}
   maskClosable={!working}
   keyboard={!working}
   closable={!working}
   footer={
    <div className="bill-mailbox__footer">
     <span className="bill-mailbox__selection">已选 {selected.length} 份账单</span>
     <div className="bill-mailbox__actions">
      <Button disabled={working} onClick={()=>setOpen(false)}>稍后处理</Button>
      <Button disabled={working||probing||!selected.length} onClick={()=>void verify(selected)}>验证所选文件</Button>
      <Button aria-label="确认导入所选文件" type="primary" disabled={working||probing||!selected.length}
       loading={working} onClick={()=>void importReviewed()}>确认导入所选文件</Button>
     </div>
    </div>
   }
  >
   <div className="bill-mailbox__toolbar">
    {state.result&&<p className="bill-mailbox__status">
     <strong>发现 {items.length} 份账单</strong>
     <span>本次已读取 {state.result.messageCount} 封邮件{state.result.mailboxTotal!=null?`，邮箱共 ${state.result.mailboxTotal} 封`:''}</span>
     <span>检测时间 {new Date(state.result.checkedAt).toLocaleString('zh-CN')}</span>
    </p>}
    <Button loading={state.loading} disabled={working||state.loading||probing} onClick={()=>void billMailboxMonitor.check()}>重新检查收件箱</Button>
   </div>
   <details className="bill-mailbox__help">
    <summary>账单解锁与导入说明</summary>
    <p>请对照账单通知逐份输入密码，验证并预览后再导入。密码仅在本次登录会话内使用，不写入日志或本地存储。</p>
    <p>系统自动匹配所属账户，缺少时随导入创建。同一来源有多个账户时，请确认对应账户。</p>
   </details>
   {(failure||state.error)&&<Alert type="warning" showIcon message={failure||errorText(state.error?.code)}/>}
   {state.result&&!state.error&&!items.length&&!state.loading&&<p>本次没有发现账单附件或支持的微信账单下载链接。</p>}
   <div className="bill-mailbox__files">
    {items.map((item:any,index:number)=>{
     const key=billFileKey(item),row=rows[key]||{},initialErrors=item.preview?.errors||[];
     const needsPassword=initialErrors.some((e:any)=>['BILL_ZIP_ENCRYPTED','BILL_EXCEL_ENCRYPTED','BILL_PDF_ENCRYPTED','BILL_PDF_PASSWORD_INVALID'].includes(e.code))||/\.(zip|xlsx?|xls|pdf)$/i.test(item.filename);
     const disabled=working||row.imported||row.probing;
     const hint=row.accountResolution?accountHint(row.accountResolution):null;
     return (
      <section key={key} className="bill-mailbox__file" aria-label={`文件 ${index+1}`}>
       <header className="bill-mailbox__file-header">
        <Checkbox aria-label={`选择文件 ${index+1}`} checked={row.selected!==false&&!row.imported}
         disabled={disabled} onChange={e=>change(key,{selected:e.target.checked})}/>
        <strong>文件 {index+1} · {item.filename}</strong>
        <Tag color={row.imported?'green':row.reviewed?'blue':'default'}>
         {row.imported?'已导入':row.probing?'核对导入状态':row.reviewed?'已验证':'待处理'}
        </Tag>
       </header>
       <div className="bill-mailbox__file-body">
        <dl className="bill-mailbox__metadata">
         <div><dt>邮件主题</dt><dd>{item.subject||'未提供'}</dd></div>
         <div><dt>邮件时间</dt><dd>{item.receivedAt?new Date(item.receivedAt).toLocaleString('zh-CN'):'未提供'}</dd></div>
         <div><dt>发件人</dt><dd>{item.sender||'未提供'}</dd></div>
         <div><dt>来源</dt><dd>{item.source==='wechat-download-link'?'微信官方账单下载链接':'邮件附件'}</dd></div>
        </dl>
        <div className="bill-mailbox__controls">
         <div className="bill-mailbox__control">
          <label htmlFor={`mailbox-account-${index+1}`}>所属账户</label>
          <Select id={`mailbox-account-${index+1}`} aria-label={`文件 ${index+1} 所属账户`} allowClear placeholder="自动按来源匹配（可更改）"
           disabled={disabled} value={row.accountId||row.accountResolution?.account?.id} options={accountOptions(accounts,row)}
           popupMatchSelectWidth={false}
           onChange={accountId=>change(key,{accountId,accountResolution:null,reviewed:null,preview:null,error:''})}/>
         </div>
         {needsPassword&&<div className="bill-mailbox__control">
          <label htmlFor={`mailbox-password-${index+1}`}>文件密码</label>
          <Input.Password id={`mailbox-password-${index+1}`} aria-label={`文件 ${index+1} 解压密码`} autoComplete="new-password" maxLength={256}
           placeholder={/\.pdf$/i.test(item.filename)?'此 PDF 文件的打开密码':/\.xlsx?$/i.test(item.filename)?'此 Excel 文件的打开密码':'此文件对应的解压密码'}
           disabled={disabled} value={row.password||''} onChange={e=>change(key,{password:e.target.value,reviewed:null,preview:null,error:''})}/>
         </div>}
         <Button loading={row.checking} disabled={disabled} onClick={()=>void verify([item])}>验证并预览此文件</Button>
        </div>
        {hint&&<p className="bill-mailbox__note">{hint}</p>}
        <BillRelatedAccounts items={row.relatedAccountResolutions} selected={row.relatedAccountIds} disabled={disabled}
         onChange={(relatedAccountIds:any)=>change(key,{relatedAccountIds,reviewed:null,preview:null,error:''})}/>
        {(row.error||(!row.reviewed&&!row.imported&&item.code))&&<Alert type="warning" message={row.error||errorText(item.code)} showIcon/>}
        {row.preview&&<div className="bill-mailbox__preview">
         <p>预览记录 {row.preview.records?.length||0} 条 · 错误 {row.preview.errors?.length||0} 项。{diagnostics(row.preview.warnings)}</p>
         <Table size="small" rowKey="previewRowKey" pagination={{pageSize:5}} scroll={{x:420}}
          dataSource={row.preview.records?.slice(0,50).map((record:any,index:number)=>({...record,previewRowKey:(record.sourceTransactionId||'preview')+':'+index}))}
          columns={[{title:'日期',dataIndex:'date',width:110},{title:'说明',dataIndex:'description'},
           {title:'币种',dataIndex:'currency',width:66,align:'center'},{title:'金额',dataIndex:'amountMinor',width:116,align:'right',render:formatMinor}]}/>
        </div>}
       </div>
      </section>
     );
    })}
   </div>
   {state.result?.nextPageToken&&<Button disabled={working||state.loading||probing} onClick={()=>void billMailboxMonitor.check({pageToken:state.result.nextPageToken})}>继续读取更早邮件</Button>}
  </Modal>
 );

}
