import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Card, DatePicker, Drawer, Form, Input, Modal, Select, Space, Table, Tabs, Tag, Tooltip, Popover, message } from 'antd';
import dayjs from 'dayjs';
import './PersonalFinancePanel.css';
import { FinanceMark, LakeScene, billMark } from './FinanceArtwork';
import '../layout/EditorModal.css';
import '../layout/EditorDrawer.css';
import '../layout/EditorForm.css';
// @ts-ignore Presentation helpers do not change ledger decisions.
import { PROVIDERS, ISSUE_LABELS, accountLabel, accountGroup, evidenceLabel, trendGranularity, statisticsState, boundedObservationOptions, BILL_CATEGORIES, billCategory, billTimestamp } from './personalFinancePresentation';
import MortgageAccounts, {missingMortgageFields} from './MortgageAccounts';
import FinanceSecurities from './FinanceSecurities';
import FinanceBalanceGroups from './FinanceBalanceGroups';
import TuitionBillReview from './TuitionBillReview';
import BillRelatedAccounts,{relatedAccountsReady,relatedAccountSnapshot} from './BillRelatedAccounts';
// @ts-ignore Static display defaults contain no financial calculations.
import { emptyView, emptyRegister } from '../services/emptyFinanceProjection';
// @ts-ignore Shared validation keeps counterparty choices consistent with the server.
import { isSettlementAccount } from '../../shared/personal-finance/counterpartySettlements.js';
import { createPersonalFinanceClient, formatMinor as baseFormatMinor, parseMoney } from '../services/personalFinanceClient.mjs';

import { readDesktopAuthorizationSession } from '../services/desktopAuthorizationSession.mjs';
const formatMinor=(value:any)=>baseFormatMinor(value).replace(/^-/, '\u2212');
function availableBill(account:any, endDate?:string) {
  const bill=account.verifiedBalance;
  return bill?.balanceKind==='billed_debt' && bill.balanceMinor!=null && bill.asOf &&
    (!endDate || bill.asOf.slice(0,10)<=endDate) ? bill : undefined;
}
function billedAmount(bill:{balanceMinor:string}) {
  return formatMinor((-BigInt(bill.balanceMinor)).toString());
}
export function fundAccountTotals(valuations:any[],currency:string,endDate?:string) {
  const groups=new Map<string,{count:number;priced:number;value:bigint}>();
  for(const v of valuations){
    if(v.currency!==currency)continue;
    const group=groups.get(v.financialAccountId)||{count:0,priced:0,value:0n};
    group.count++;
    if(v.complete&&v.balanceMinor!=null&&v.latestNavDate&&(!endDate||v.latestNavDate<=endDate)){
      group.priced++;
      group.value+=BigInt(v.balanceMinor);
    }
    groups.set(v.financialAccountId,group);
  }
  return groups;
}
const TYPES: Record<string, string> = { cash: '现金', bank: '银行账户', savings: '储蓄', debit_card: '借记卡', credit_card: '信用卡', wallet: '电子钱包', loan: '贷款', investment: '证券与基金', insurance: '保险', receivable: '应收款', property: '不动产', precious_metal: '贵金属', retirement: '养老金', other: '其他资产' };
const KINDS: Record<string, string> = { expense: '消费', income: '收入', transfer: '转账', refund: '退款', loan_drawdown: '借款到账', debt_payment: '还款/月供', interest: '利息', fee: '手续费', unknown: '待分类' };
const client = createPersonalFinanceClient();
const empty = { accounts: [], observations: [], links: [], balanceSnapshots: [], imports: [], legacyRecords: [], revision: '0' };

type AccountFormValues = { label: string };

type BalanceFormValues = { balance: string; asOf: string; note?: string };
type BalanceEditor = {
  id: string;
  label: string;
  currency: string;
  owner: string;
  revision: string;
  open: boolean;
};
const STATUS:Record<string,string> = {completed:'已完成',pending:'处理中',failed:'未完成'};
const BALANCE_PATTERN = /^-?\d+(?:\.\d{1,2})?$/;

function SourceFields({fields}:{fields:Record<string,unknown>}) {
  const [open,setOpen]=useState(false);
  return <div className="finance-source-record__data"><Button size="small" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'收起原始字段':'原始字段'}</Button>{open&&<pre>{JSON.stringify(fields,null,2)}</pre>}</div>;
}

export function settlementAccountField(o:any,t:any,accounts:any[]){
  const existing=t.appliedAnnotations?.filter((a:any)=>a.observationId===o.id&&!a.reset).sort((a:any,b:any)=>BigInt(a.revision)>BigInt(b.revision)?-1:1)[0]?.patch?.settlementAccountId;
  const proof=t.cashPostingEvidence?.find((p:any)=>p.sourceObservationId===o.id&&p.financialAccountId===o.financialAccountId&&p.confidence==='explicit_original_cash_posting'&&p.preservesUnclassifiedMerchantPurpose&&p.deltaMinor===o.amountMinor);
  if(!existing&&!(['credit','debit'].includes(o.direction)||o.direction==='neutral'&&proof))return null;
  const choices=accounts.filter(a=>a.status==='active'&&a.currency===o.currency&&a.id!==o.financialAccountId&&isSettlementAccount(a));
  if(!choices.length&&!existing)return null;
  return <label style={{display:'block',margin:'12px 0'}}>{'\u5f80\u6765\u5bf9\u8c61\uff08\u8f6c\u8d26\u65f6\u53ef\u9009\uff09'}<select name="settlementAccountId" defaultValue={existing||''} style={{display:'block',width:'100%',marginTop:6}}><option value="">{'\u4e0d\u6307\u5b9a\u5f80\u6765\u5bf9\u8c61'}</option>{choices.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select><span style={{display:'block',marginTop:6}}>{'\u5f80\u6765\u6b3e\u4e0d\u8ba1\u4e2a\u4eba\u6536\u652f\uff1b\u8d26\u6237\u671f\u521d\u4f59\u989d\u672a\u77e5\u65f6\uff0c\u4e0d\u636e\u6b64\u8ba4\u5b9a\u5df2\u7ed3\u6e05\u3002'}{proof&&' \u539f\u4ef6\u8bc1\u660e\u5230\u8d26\u65e5\u671f\uff1a'+proof.date}</span></label>;
}
export function FinanceTrend({rows,currency,onSelect,granularity}:{rows:any[];currency:string;onSelect?:(date:string)=>void;granularity?:string}) {
  const [tableOpen,setTableOpen]=useState(false);
  if(!rows.length)return <p>所选期间暂无账单记录。</p>;
  const values=rows.flatMap(r=>[BigInt(r.values[currency]?.incomeMinor||'0'),BigInt(r.values[currency]?.consumptionMinor||'0')]);
  const low=values.reduce((a,b)=>a<b?a:b,0n),high=values.reduce((a,b)=>a>b?a:b,0n),range=high-low||1n;
  // Only the final pixel ratio uses floating point; monetary totals stay exact.
  const y=(v:string)=>220-Number((BigInt(v)-low)*18000n/range)/100;
  const x=(i:number)=>rows.length===1?465:90+i*760/Math.max(rows.length-1,1);
  const series=[{key:'incomeMinor',label:'\u6536\u5165',color:'#1677ff'},{key:'consumptionMinor',label:'\u652f\u51fa\uff08\u6263\u9664\u9000\u6b3e\uff09',color:'#c7511f'}];
  return <figure>
    <div className="finance-trend-view"><Button size="small" aria-pressed={tableOpen} onClick={()=>setTableOpen(!tableOpen)}>{tableOpen?'趋势图':'明细表'}</Button></div>
    {!tableOpen&&<><figcaption>{currency} {'\u6536\u652f\u8d8b\u52bf'} <span style={{color:'#1677ff'}}>{'\u2501'} {'\u6536\u5165'}</span> <span style={{color:'#c7511f'}}>{'\u2504'} {'\u652f\u51fa'}</span></figcaption>
    <svg role="img" aria-label={currency+'\u6536\u5165\u4e0e\u652f\u51fa\u8d8b\u52bf'} viewBox="0 0 920 270" style={{width:'100%',minHeight:190,maxHeight:340,fontFamily:'inherit',fontVariantNumeric:'tabular-nums'}}>
      {[0,1,2,3,4].map(i=>{const amount=low+range*BigInt(i)/4n;return <g key={i}><line x1="90" x2="880" y1={y(amount.toString())} y2={y(amount.toString())} stroke="#e5e7eb"/><text x="82" y={y(amount.toString())+4} textAnchor="end" fontSize="17">{formatMinor(amount.toString())}</text></g>;})}
      <line x1="90" x2="880" y1={y('0')} y2={y('0')} stroke="#8c8c8c"/>
      {series.map(s=><g key={s.key}><polyline fill="none" stroke={s.color} strokeWidth="2.5" strokeDasharray={s.key==='consumptionMinor'?'7 4':undefined} points={rows.map((r,i)=>x(i)+','+y(r.values[currency]?.[s.key]||'0')).join(' ')}/>{rows.map((r,i)=><circle key={r.date} cx={x(i)} cy={y(r.values[currency]?.[s.key]||'0')} r={rows.length>180?1.5:3} fill={s.color}><title>{r.date+' '+s.label+' '+formatMinor(r.values[currency]?.[s.key]||'0')}</title></circle>)}</g>)}
      {rows.map((r,i)=>{const step=Math.max(1,Math.ceil(rows.length/6));return i===0||i===rows.length-1||i%step===0&&i<=rows.length-1-step?<text key={r.date} x={x(i)} y="250" textAnchor="middle" fontSize="17">{granularity==='month'?r.date.slice(0,7):r.date}</text>:null;})}
    </svg>
    </>}
    {tableOpen&&<Table size="small" rowKey="date" dataSource={rows.map(r=>({date:r.date,...r.values[currency]}))} pagination={{hideOnSinglePage:true,pageSize:12}} columns={[{title:'日期',dataIndex:'date',render:(v:string)=><Button type="link" size="small" onClick={()=>onSelect?.(v)}>{v}</Button>},{title:'\u6536\u5165',dataIndex:'incomeMinor',align:'right',render:formatMinor},{title:'\u652f\u51fa',dataIndex:'consumptionMinor',align:'right',render:formatMinor}]}/>}
  </figure>;
}
export function FinanceFundValuations({valuations,startDate,endDate,emptyText='暂无基金每日估值数据。'}:{valuations:any[];startDate:string;endDate:string;emptyText?:string}) {
  const [expandedFunds, setExpandedFunds] = useState<readonly React.Key[]>([]);
  const fundKey = (v:any) => v.financialAccountId+'|'+v.fundCode;
  if(!valuations.length)return emptyText?<p className="finance-muted">{emptyText}</p>:null;
  return <>
    <Table rowClassName="finance-detail-row" rowKey={fundKey} dataSource={valuations} pagination={{hideOnSinglePage:true,pageSize:8,showSizeChanger:false}} scroll={{x:850}} expandable={{showExpandColumn:false, expandRowByClick:true, expandedRowKeys:expandedFunds, onExpandedRowsChange:setExpandedFunds, expandedRowRender:(v:any)=><div>
      {v.issues?.length>0&&<p>有 {v.issues.length} 项估值依据缺口；以下仅展示能够计算的历史区间，不延续为当前持仓。</p>}
      <Table rowKey="date" size="small" dataSource={(v.daily||[]).filter((d:any)=>(!startDate||d.date>=startDate)&&(!endDate||d.date<=endDate))} pagination={{hideOnSinglePage:true,pageSize:12,showSizeChanger:false}} scroll={{x:800}} columns={[
        {title:'净值日期',dataIndex:'date'},{title:'单位净值',dataIndex:'unitNav',align:'right'},{title:'份额',dataIndex:'units',align:'right'},
        {title:'批次估值',dataIndex:'balanceMinor',align:'right',render:formatMinor},{title:'本日净收益',dataIndex:'netReturnMinor',align:'right',render:formatMinor},{title:'本日费用',dataIndex:'feeMinor',align:'right',render:formatMinor},
        {title:'依据',render:(_:any,d:any)=>d.valuationEstimated?'含推算转换份额':'确认份额与公开净值'}
      ]}/></div>}} columns={[
      {title:'基金',render:(_:any,v:any)=><><button type="button" className="finance-transaction-toggle" aria-expanded={expandedFunds.includes(fundKey(v))}>{v.fundName||v.fundCode}</button><div className="finance-muted">{v.fundCode} · {v.currency}</div></>},
      {title:'净值日期',dataIndex:'latestNavDate',render:(v:any)=>v||'未知'},
      {title:'已识别批次估值',dataIndex:'balanceMinor',align:'right',render:formatMinor},{title:'批次累计净收益',dataIndex:'cumulativeNetReturnMinor',align:'right',render:formatMinor},
      {title:'估值依据',render:(_:any,v:any)=>v.complete?(v.unitsInferred?'含推算转换份额':'确认份额与公开净值'):v.issues?.some((i:any)=>i.reason==='official_nav_unavailable')?'缺少净值':'待补估值依据'}
    ]}/></>;
}
export function nativeAssociationDateExplanation(a:any){
  if(a.method!=='unionpay_native_existing_cash_evidence'||!a.evidence?.dateEvidence?.length)return '';
  return a.evidence.dateEvidence.map((e:any)=>'\u4e91\u95ea\u4ed8\u663e\u793a '+e.nativeVisibleDate+'\uff0c\u94f6\u884c\u5165\u8d26 '+e.bankPostingDate+'\uff0c\u94f6\u884c\u539f\u4ea4\u6613\u65e5 '+e.originalBankTradeDate+'\u3002').join(' ')+'\u4f9d\u636e\u5361\u7247\u3001\u91d1\u989d\u548c\u539f\u4ef6\u5546\u6237\u63a8\u7b97\u5173\u8054\uff0c\u4e09\u4e2a\u65e5\u671f\u5747\u4fdd\u7559\uff1b\u672a\u4f7f\u7528\u5206\u949f\u65f6\u95f4\u5224\u65ad\u3002';
}
export function AutomaticFinanceAssociations({transaction,busy,onReject}:{transaction:any;busy:boolean;onReject:(ids:string[],type?:string)=>void}) {
  const nativeUnique=(a:any)=>a.method==='unionpay_native_existing_cash_evidence'&&a.evidence?.networkObservationIds?.length===1&&a.evidence?.existingObservationIds?.length>0;
  const associations=(transaction.automaticAssociations||[]).filter((a:any)=>a.confidence==='inferred'&&Array.isArray(a.observationIds)&&(a.observationIds.length===2||nativeUnique(a))).map((a:any)=>nativeUnique(a)?{...a,rejectObservationIds:[a.evidence.networkObservationIds[0],a.evidence.existingObservationIds[0]]}:a);
  const batchAssociations=(transaction.automaticAssociations||[]).filter((a:any)=>a.method==='balanced_channel_group'&&a.confidence==='inferred');
  return <>{batchAssociations.map((a:any)=><div key={a.id} className="finance-group-evidence"><Tag color="gold">{'\u6574\u7ec4\u6838\u5bf9'}</Tag><span>{a.evidence.count}{' \u7b14\u5e73\u53f0\u8ba2\u5355\u4e0e\u540c\u6837\u7b14\u6570\u7684\u94f6\u884c\u6d41\u6c34\u4e00\u81f4\uff1a\u4ed8\u6b3e\u5361\u3001\u65e5\u671f\u3001\u91d1\u989d\u3001\u5e01\u79cd\u548c\u6e20\u9053\u5747\u76f8\u540c\u3002\u6d88\u8d39\u6309\u5e73\u53f0\u9010\u7b14\u7edf\u8ba1\uff0c\u94f6\u884c\u539f\u4ef6\u4fdd\u7559\u8d44\u91d1\u6d41\uff1b\u7ec4\u5185\u94f6\u884c\u5e8f\u53f7\u5bf9\u5e94\u5173\u7cfb\u672a\u786e\u5b9a\u3002'}</span><Button disabled={busy} onClick={()=>onReject(a.observationIds,'group_distinct')}>{'\u64a4\u9500\u6574\u7ec4\u6838\u5bf9'}</Button></div>)}{associations.map((a:any)=><Space wrap key={a.observationIds.join('|')} style={{marginBottom:12,...(a.evidence?.dateEvidence?.length?{display:'flex',maxWidth:'calc(100vw - 120px)',textAlign:'left' as const}:{})}}><Tag color="gold">{'\u63a8\u7b97\u5339\u914d'}</Tag><span style={{display:'inline-block',maxWidth:'min(620px, calc(100vw - 160px))',whiteSpace:'normal',lineHeight:1.8}}>{nativeAssociationDateExplanation(a)|| (a.method==='inferred_native_credit_repayment_pair'?'\u4e91\u95ea\u4ed8\u5217\u8868\u4e2d\u7684\u8fd8\u6b3e\u51fa\u8d26\u4e0e\u4fe1\u7528\u5361\u5165\u8d26\u65e5\u671f\u3001\u91d1\u989d\u548c\u5e01\u79cd\u76f8\u540c\uff0c\u5df2\u5bfc\u5165\u7684\u4e91\u95ea\u4ed8\u8fd8\u6b3e\u8bb0\u5f55\u4e2d\u53cc\u65b9\u5019\u9009\u552f\u4e00\u3002\u8d26\u6237\u95f4\u5173\u7cfb\u4e3a\u63a8\u7b97\uff1b\u539f\u4ef6\u672a\u62ab\u9732\u5bf9\u624b\u5361\u53f7\uff0c\u672a\u4f7f\u7528\u5206\u949f\u65f6\u95f4\u5224\u65ad\u3002':a.method==='unique_card_funding'?'\u94f6\u884c\u672a\u62ab\u9732\u652f\u4ed8\u5e73\u53f0\uff1b\u4ed8\u6b3e\u5361\u3001\u65e5\u671f\u3001\u91d1\u989d\u3001\u5e01\u79cd\u548c\u65b9\u5411\u4e00\u81f4\uff0c\u5019\u9009\u53cc\u65b9\u552f\u4e00\u3002':a.method==='statement_payer_card'?'\u4fe1\u7528\u5361\u5165\u8d26\u539f\u4ef6\u62ab\u9732\u4ed8\u6b3e\u5361\u5c3e\u53f7\uff0c\u65e5\u671f\u3001\u91d1\u989d\u548c\u5e01\u79cd\u4e00\u81f4\uff0c\u5019\u9009\u53cc\u65b9\u552f\u4e00\u3002':a.method==='product_statement_time'?'\u540c\u4e00\u7406\u8d22\u4ea7\u54c1\u3001\u91d1\u989d\u3001\u65b9\u5411\u53ca\u76f8\u90bb\u539f\u59cb\u65f6\u95f4\u5339\u914d\uff0c\u5019\u9009\u53cc\u65b9\u552f\u4e00\uff1b\u94f6\u884c\u539f\u4ef6\u62ab\u9732\u8d44\u91d1\u5361\u3002':a.method==='wechat_withdrawal_net_receipt'&&a.evidence?.matchBasis==='precise_bank_receipt_time'?'\u5fae\u4fe1\u63d0\u73b0\u6307\u5411\u540c\u4e00\u94f6\u884c\u5361\uff0c\u94f6\u884c\u539f\u59cb\u5230\u8d26\u65f6\u95f4\u5728 2 \u79d2\u5185\uff0c\u5019\u9009\u53cc\u65b9\u552f\u4e00\uff1b\u5b9e\u9645\u6263\u6b3e\u4e0e\u51c0\u5230\u8d26\u5dee\u989d\u5355\u5217\u624b\u7eed\u8d39\u3002':a.method==='wechat_withdrawal_net_receipt'?'\u63d0\u73b0\u76ee\u6807\u5361\u3001\u65e5\u671f\u548c\u6e20\u9053\u4e00\u81f4\uff0c\u5019\u9009\u53cc\u65b9\u552f\u4e00\uff1b\u539f\u91d1\u989d\u4e0e\u51c0\u5230\u8d26\u989d\u7684\u5dee\u989d\u5355\u5217\u4e3a\u624b\u7eed\u8d39\u3002':'\u4ed8\u6b3e\u5361\u3001\u65e5\u671f\u3001\u91d1\u989d\u548c\u6e20\u9053\u4e00\u81f4\uff0c\u5019\u9009\u53cc\u65b9\u552f\u4e00\uff1b\u5546\u6237\u540d\u79f0\u53ef\u80fd\u4e0d\u540c\u3002')}</span><Button disabled={busy} onClick={()=>onReject(a.rejectObservationIds||a.observationIds)}>{'\u64a4\u9500\u63a8\u7b97\u5339\u914d'}</Button></Space>)}</>;
}
function billImportProblem(issue:any) {
  const code=issue?.code || issue?.message;
  const labels:Record<string,string>={
    BILL_HEADER_UNRECOGNIZED:'未识别账单表头，请指定日期和金额对应的列名。',
    BILL_DIRECTION_UNKNOWN:'请指定收支方向对应的列名，或检查该行的收支类型。',
    BILL_MAPPING_INVALID:'请检查文件列名和金额格式。', INVALID_MAPPING:'请检查自定义字段的格式。',
    BILL_BANK_SOURCE_REQUIRED:'请在账单来源中选择浦发银行 Excel 明细。',
    BILL_EXCEL_ENCRYPTED:'请输入 Excel 文件的打开密码。', BILL_ZIP_ENCRYPTED:'请输入压缩包的解压密码。', BILL_PDF_ENCRYPTED:'请输入 PDF 的打开密码。',
    BILL_EXCEL_PASSWORD_INVALID:'请核对 Excel 的打开密码。', BILL_ZIP_PASSWORD_INVALID:'请核对解压密码和文件。', BILL_PDF_PASSWORD_INVALID:'请核对 PDF 的打开密码。',
  };
  return labels[code] || (issue?.message && /[\u4e00-\u9fff]/.test(issue.message) ? issue.message : '请检查账单文件后重试。');
}

function useFinanceScope() {
  const [selected,setSelected]=useState<string[]>([]);
  const [period,setPeriod]=useState<any>(null);
  const [currency,setCurrency]=useState('CNY');
  return {selected,setSelected,period,setPeriod,currency,setCurrency};
}

export default function PersonalFinancePanel({ renderNavigation }: { renderNavigation?: (tabs: React.ReactElement) => React.ReactNode } = {}) {
  const [scopeOpen, setScopeOpen] = useState(false);
  const [tuitionReviewOpen,setTuitionReviewOpen]=useState(false);
  const [rawLedger, setLedger] = useState<any>(empty);
  const ledgerScope=useFinanceScope();
  const fundScope=useFinanceScope();
  const securitiesScope=useFinanceScope();
  const [granularity, setGranularity] = useState('auto');
  const [busy, setBusy] = useState(false), [failure, setFailure] = useState('');
  const [loading,setLoading]=useState(true),[loaded,setLoaded]=useState(false),[ledgerOwner,setLedgerOwner]=useState('');
  const [analysis,setAnalysis]=useState<any>(),[analysisPhase,setAnalysisPhase]=useState('');
  const priorOwner=useRef<string>();
  const background=true;
  const [transactionPage,setTransactionPage]=useState(1);
  const [transactionSort,setTransactionSort]=useState({sortField:'time',sortOrder:'descend'});
  const [chooseAccounts,setChooseAccounts]=useState(false);
  const [expandedConfirmations, setExpandedConfirmations] = useState<readonly React.Key[]>([]);
  const [expandedTransactionIds, setExpandedTransactionIds] = useState<readonly React.Key[]>([]);
  const [transactionDetails,setTransactionDetails]=useState<Record<string,any>>({});
  const projectionPoll=useRef<ReturnType<typeof setTimeout>>();
  const projectionQueryKey=useRef<string>();
  const latestReload=useRef<(retry?:boolean)=>Promise<void>>();
  const currentRevision=useRef('0');
  const attemptedAccountDiscovery=useRef<string>();
  const [accountDiscoveryFailure,setAccountDiscoveryFailure]=useState('');
  currentRevision.current=rawLedger.revision;
  const [searchedObservations,setSearchedObservations]=useState<any[]>([]);
  const [accountEditor, setAccountEditor] = useState<{ owner: string; open: boolean; id: string; revision: string }>();
  const [form] = Form.useForm<AccountFormValues>();
  const [balanceEditor, setBalanceEditor] = useState<BalanceEditor>();
  const [balanceForm] = Form.useForm<BalanceFormValues>();
  const [importAccount, setImportAccount] = useState<string>(), [file, setFile] = useState<any>(), [preview, setPreview] = useState<any>();
  const [relatedAccountIds,setRelatedAccountIds] = useState<any>({});
  const [bankSource,setBankSource]=useState('auto');
  const [mapping, setMapping] = useState(''), [mailStatus, setMailStatus] = useState<any>();
  const [mailLoading, setMailLoading] = useState(true), [mailFailure, setMailFailure] = useState('');
  const [accountTableOpen,setAccountTableOpen] = useState(false);
  const [fundingOpen,setFundingOpen] = useState(false);
  const [mappingOpen,setMappingOpen] = useState(false);
  const [mappingAdvanced,setMappingAdvanced] = useState(false);
  const [linkEditor,setLinkEditor] = useState<{owner:string;sourceId?:string}>();
  const [passwordModal,setPasswordModal] = useState(false);
  const [linkIds, setLinkIds] = useState<string[]>([]), [linkType, setLinkType] = useState('duplicate');
  const [reviewGroup,setReviewGroup]=useState<string>();
  const [reviewTransactionId,setReviewTransactionId]=useState<string>();
  const [reviewCandidateIds,setReviewCandidateIds]=useState<string[]>([]);
  const [activeTab,setActiveTab]=useState('transactions');
  const investing=activeTab==='funds'||activeTab==='securities';
  const {selected,setSelected,period,setPeriod,currency,setCurrency}=activeTab==='funds'?fundScope:activeTab==='securities'?securitiesScope:ledgerScope;
  const [accountSearch,setAccountSearch]=useState(''),[expandedGroups,setExpandedGroups]=useState<string[]>([]);
  const [trendReturnPeriod,setTrendReturnPeriod]=useState<any>(undefined);
  const [search,setSearch]=useState(''),[transactionFilter,setTransactionFilter]=useState('all'),[categoryFilter,setCategoryFilter]=useState('');
  const [billCategoryFilter, setBillCategoryFilter] = useState<string[]>([]);
  const [linkSearch,setLinkSearch]=useState(''),[accountDetail,setAccountDetail]=useState<string>(),[categoryDisplay,setCategoryDisplay]=useState('chart');
  const sequence = useRef(0), fileSequence = useRef(0), mounted = useRef(true), fileRef = useRef<HTMLInputElement>(null);
  // UTF-8: reconnect before requesting finance data; coalesce repeated clicks and online events.
  const reconnecting = useRef<Promise<void> | null>(null);
  const scope = () => { try { const s = readDesktopAuthorizationSession(); return JSON.stringify([s.authContext.userId, s.authContext.activeRole]); } catch { return ''; } };
  const currentOwnerScope=scope(),ledger=ledgerOwner===currentOwnerScope?rawLedger:empty;
  const projectionInput=()=>({accountIds:selected.length?selected:undefined,startDate:period?.[0]?.format('YYYY-MM-DD'),endDate:period?.[1]?.format('YYYY-MM-DD'),currency,granularity,search,category:categoryFilter,billCategories:billCategoryFilter,...transactionSort,kind:transactionFilter,reviewGroupId:reviewGroup,page:transactionPage,pageSize:50});
  const reload = async (retry=false) => {
    clearTimeout(projectionPoll.current);
    const n=++sequence.current,owner=scope();setFailure('');setLoading(true);
    try {
      const requestedInput=projectionInput();
      const {projection:p}=await client.queryProjection({...requestedInput,...(retry?{retry:true}:{})});
      if(!mounted.current||n!==sequence.current||scope()!==owner)return;
      if(p.status!=='ready'){
        if(p.revision!==currentRevision.current)setAnalysis(undefined);
        setAnalysisPhase('cloud');
        if(p.status==='failed'){setAnalysisPhase('');setFailure(p.errorCode||'FINANCE_MATERIALIZATION_FAILED');setLoading(false);return;}
        projectionPoll.current=setTimeout(()=>void latestReload.current?.(),Math.max(1000,Math.min(p.retryAfterMs||3000,10000)));return;
      }
      setLedger(p.ledger);setLedgerOwner(owner);setLoaded(true);setAnalysis({ledger:p.ledger,key:filterKey,owner,query:requestedInput,result:{...p,view:{...p.view,transactions:p.transactions.items}}});setAnalysisPhase('');setLoading(false);
    }catch(e:any){if(mounted.current&&n===sequence.current&&scope()===owner){setFailure(typeof e.code==='string'?e.code:'FINANCE_REQUEST_FAILED');setLoading(false);}}
  };
  latestReload.current=reload;
  const loadTransactionDetails=async(t:any)=>{
    const owner=scope(),revision=ledger.revision;
    try{const response=await client.transactionDetails(t.id);if(mounted.current&&scope()===owner&&currentRevision.current===revision&&(!response.projection?.revision||response.projection.revision===revision)&&response.projection?.transaction)setTransactionDetails(old=>({...old,[t.id]:response.projection.transaction}));}
    catch(e:any){if(mounted.current&&scope()===owner)message.error('无法读取原始记录，请重试。');}
  };
  useEffect(()=>{
    setTransactionDetails({});
  },[rawLedger.revision,currentOwnerScope]);
  useEffect(()=>{
    setExpandedTransactionIds([]);
    setExpandedConfirmations([]);
  },[currentOwnerScope]);
  useEffect(()=>{if(reviewTransactionId)void loadTransactionDetails({id:reviewTransactionId});else setReviewCandidateIds([]);},[reviewTransactionId,rawLedger.revision]);
  const loadMailbox = async () => {
    const owner = scope(); setMailLoading(true); setMailFailure(''); setMailStatus(undefined);
    try { const value = await client.mailboxStatus(); if (mounted.current && scope() === owner) setMailStatus(value.mailbox); }
    catch (e: any) { if (mounted.current && scope() === owner) setMailFailure(e.code === 'BILL_MAIL_ACCESS_DENIED' ? '当前账号无权使用专用收件邮箱，可选择账单文件导入。' : e.code === 'BILL_MAIL_NOT_CONFIGURED' ? '专用收件邮箱尚未配置，请联系管理员；也可选择账单文件导入。' : '暂时无法读取收件邮箱，请联网后点击“查看邮箱”重试。'); }
    finally { if (mounted.current && scope() === owner) setMailLoading(false); }
  };
  const reconnect = () => {
    if (reconnecting.current) return reconnecting.current;
    attemptedAccountDiscovery.current=undefined;
    setLoading(true);
    reconnecting.current = (async () => {
      try {
        await (window as any).desktopIdentitySessionProvider?.ensureOnline?.();
        if (mounted.current) await Promise.all([latestReload.current?.(true), loadMailbox()]);
      } catch (e: any) {
        if (mounted.current) { setFailure(e.code || 'FINANCE_REQUEST_FAILED'); setLoading(false); }
      }
    })().finally(() => { reconnecting.current = null; });
    return reconnecting.current;
  };
  useEffect(()=>()=>clearTimeout(projectionPoll.current),[]);
  useEffect(() => { mounted.current = true; void reload(); void loadMailbox(); const imported = () => void latestReload.current?.(); window.addEventListener('personal-finance-imported', imported); return () => { window.removeEventListener('personal-finance-imported', imported); mounted.current = false; sequence.current++; }; }, []);
  useEffect(() => {
    // UTF-8: 断网启动或云端失联后，联网恢复与身份会话就绪都要自动重新拉取，不等用户手动刷新。
    const reloadAll = () => { if (!reconnecting.current) { void latestReload.current?.(); void loadMailbox(); } };
    const onOnline = () => { void reconnect(); };
    window.addEventListener('desktop-authority-drafts-changed', reloadAll);
    window.addEventListener('desktop-identity-session-ready', reloadAll);
    window.addEventListener('online', onOnline);
    window.addEventListener('personal-finance-refresh', onOnline);
    return () => {
      window.removeEventListener('desktop-authority-drafts-changed', reloadAll);
      window.removeEventListener('desktop-identity-session-ready', reloadAll);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('personal-finance-refresh', onOnline);
    };
  }, []);
  const run = async (work: (current: () => boolean) => Promise<any>) => {
    const owner = scope(); setBusy(true);
    const current = () => mounted.current && scope() === owner;
    try { const value = await work(current); if (!current()) return; await reload(); if (!current()) return; message.success(value?.receipt?.mortgageAccountsCreated&&!value.receipt.replayed
        ? '已自动建立房贷账户，可在「总览与账户」补充资料'
        : '云端已处理'); return value; }
    catch (e: any) { if (mounted.current && scope() === owner) message.error(e.code === 'CLOUD_PERSONAL_FINANCE_REVISION_CONFLICT' ? '云端已更新，请刷新后重试。' : '操作未完成，请重试。'); }
    finally { if (mounted.current && scope() === owner) setBusy(false); }
  };
  const ownerScope=currentOwnerScope,filterKey=JSON.stringify([currency,selected.length?[...selected].sort():null,period?.[0]?.format('YYYY-MM-DD')||null,period?.[1]?.format('YYYY-MM-DD')||null]);
  useEffect(()=>{const previous=priorOwner.current;priorOwner.current=ownerScope;if(previous===undefined||previous===ownerScope)return;sequence.current++;fileSequence.current++;setLedger(empty);setLoaded(false);setAnalysis(undefined);for(const entry of [ledgerScope,fundScope,securitiesScope]){entry.setSelected([]);entry.setPeriod(null);entry.setCurrency('CNY');}setPreview(null);setFile(null);setRelatedAccountIds({});setPasswordModal(false);setLinkEditor(undefined);setLinkIds([]);setLinkSearch('');setMappingOpen(false);setMappingAdvanced(false);setMapping('');setAccountDetail(undefined);setAccountEditor(undefined);form.resetFields();setBalanceEditor(undefined);balanceForm.resetFields();setReviewGroup(undefined);setReviewTransactionId(undefined);void reload();void loadMailbox();},[ownerScope]);
  const projectionKey=JSON.stringify(projectionInput());
  const pageScope=JSON.stringify({...projectionInput(),page:undefined});
  useEffect(()=>{setTransactionPage(1);},[pageScope]);
  useEffect(()=>{if(projectionQueryKey.current===projectionKey)return;const first=projectionQueryKey.current===undefined;projectionQueryKey.current=projectionKey;if(first)return;const timer=setTimeout(()=>void reload(),200);return()=>clearTimeout(timer);},[projectionKey]);
  const analysisReady=analysis?.owner===ownerScope&&analysis?.key===filterKey,financeReady=loaded&&ledgerOwner===ownerScope&&analysisReady,reviewReady=financeReady;
  const view=analysisReady?analysis.result.view:emptyView;
  const review=analysis?.owner===ownerScope?analysis.result.globalReview:emptyView.review;
  const accountMap = useMemo(()=>new Map<string,any>(ledger.accounts.map((a:any)=>[a.id,a])),[ledger.accounts]);
  const availableObservations=[...(analysis?.owner===ownerScope?analysis.result.sourceScopes||[]:[]),...ledger.observations,...searchedObservations,...Object.values(transactionDetails).flatMap((t:any)=>t.sources||[])];
  const observationMap = useMemo(()=>new Map<string,any>(availableObservations.map((o:any)=>[o.id,o])),[availableObservations]);
  useEffect(()=>{
    setSearchedObservations([]);let live=true;const owner=scope();
    if(!linkSearch.trim()&&!linkIds.length&&!reviewCandidateIds.length)return;
    const timer=setTimeout(()=>{
      const ids=[...new Set([...linkIds,...reviewCandidateIds])];
      const batches=Array.from({length:Math.max(1,Math.ceil(ids.length/40))},(_,index)=>ids.slice(index*40,(index+1)*40));
      void Promise.all(batches.map(batch=>client.searchObservations({search:linkSearch,ids:batch}))).then(results=>{
        if(live&&mounted.current&&scope()===owner)setSearchedObservations([...new Map(results.flatMap(r=>r.observations).map(o=>[o.id,o])).values()]);
      }).catch(()=>{});
    },200);
    return()=>{live=false;clearTimeout(timer);};
  },[linkSearch,JSON.stringify(linkIds),JSON.stringify(reviewCandidateIds),ownerScope,rawLedger.revision]);
  const accounts = ledger.accounts.map((a: any) => ({ value: a.id, label: `${a.label} · ${a.currency} · ${TYPES[a.type] || a.type}` }));
  const changeMapping=(value:string)=>{fileSequence.current++;setMapping(value);setPreview(null);};
  const options = () => {
    const value=mapping.trim()?JSON.parse(mapping):{};
    if(!value||Array.isArray(value)||typeof value!=='object')throw new Error('INVALID_MAPPING');
    if(bankSource==='spdb')value.provider='spdb';else if(value.provider==='spdb')delete value.provider;
    return Object.keys(value).length?value:undefined;
  };
  const chooseFile = async (f?: File) => {
    if(!f)return;
    const n = ++fileSequence.current;
    setPreview(null); setFile(null); setMappingOpen(false); setMappingAdvanced(false); setMapping(''); setRelatedAccountIds({});
    if (f.size > 20 * 1024 * 1024) { message.error('文件最大 20 MB'); return; }
    const owner = scope();
    const base64 = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(f); });
    if (mounted.current && scope() === owner && n === fileSequence.current) setFile({ filename: f.name, base64, idempotencyKey: crypto.randomUUID() });
  };
  const requestPassword=(error:any)=>{
    const code=error?.code||error?.message||'';
    if(!/^BILL_(EXCEL|PDF|ZIP)_(ENCRYPTED|PASSWORD_INVALID)$/.test(code)&&!/密码/.test(billImportProblem(error)))return false;
    if(file?.password)message.error(billImportProblem(error));
    setFile((old:any)=>old?{...old,needsPassword:true}:old);
    setPasswordModal(true);
    return true;
  };
  const doPreview = async () => {
    const owner = scope(), n = ++fileSequence.current; setBusy(true); setPreview(null);
    try { const input = { filename: file.filename, base64: file.base64, financialAccountId: importAccount, relatedFinancialAccountIds: relatedAccountIds, fieldMapping: options(), password: file.password || undefined }, key = file.idempotencyKey; const data = await client.previewFile(input); if (mounted.current && scope() === owner && n === fileSequence.current) {
      if(data.preview.errors?.some(requestPassword))return;
      setPreview({ ...data.preview, reviewedInput: { ...input, expectedFinancialAccountId:data.preview.accountResolution?.account?.id, expectedRelatedFinancialAccountIds:relatedAccountSnapshot(data.preview.relatedAccountResolutions) }, reviewedKey: key });
    } }
    catch (e: any) { if (mounted.current && scope() === owner && n === fileSequence.current&&!requestPassword(e)) message.error(billImportProblem(e)); }
    finally { if (mounted.current && scope() === owner) setBusy(false); }
  };
  const assetRegister=analysis?.owner===ownerScope?analysis.result.assetRegister:emptyRegister;
  const hasAccountProposals=assetRegister.proposals.accounts.length>0;
  const accountDiscoveryKey=financeReady&&ownerScope&&hasAccountProposals?JSON.stringify([ownerScope,ledger.revision]):'';
  useEffect(()=>{
    if(!accountDiscoveryKey||loading||busy||attemptedAccountDiscovery.current===accountDiscoveryKey)return;
    attemptedAccountDiscovery.current=accountDiscoveryKey;
    setAccountDiscoveryFailure('');
    const current=()=>mounted.current&&scope()===ownerScope;
    void (async()=>{
      try{
        await client.discoverAccounts({expectedRevision:ledger.revision});
        if(current())await latestReload.current?.();
      }catch(e:any){
        if(!current())return;
        if(e.code==='CLOUD_PERSONAL_FINANCE_REVISION_CONFLICT')await latestReload.current?.();
        else setAccountDiscoveryFailure(accountDiscoveryKey);
      }
    })();
  },[accountDiscoveryKey,ownerScope,ledger.revision,loading,busy]);
  const mortgageNeedsDetails=ledger.accounts.map((account:any)=>({account,missing:missingMortgageFields(account)})).filter(({missing}:any)=>missing.length);
  const activeBalance = balanceEditor?.owner === ownerScope ? balanceEditor : undefined;
  const verifyBalance = (account?: { id: string; label: string; currency: string }) => {
    if (!account) return;
    balanceForm.resetFields();
    balanceForm.setFieldsValue({ asOf: dayjs().format('YYYY-MM-DDTHH:mm') });
    setBalanceEditor({
      id: account.id, label: account.label, currency: account.currency,
      owner: ownerScope, open: true, revision: ledger.revision,
    });
  };
  const closeBalanceEditor = () => setBalanceEditor(editor => editor && { ...editor, open: false });
  const saveBalance = (values: BalanceFormValues) => {
    if (!activeBalance?.open || busy || scope() !== activeBalance.owner) return;
    return run(async current => {
      if (!current()) return;
      const saved = await client.createBalanceSnapshot({
        expectedRevision: activeBalance.revision,
        snapshot: {
          financialAccountId: activeBalance.id,
          currency: activeBalance.currency,
          balanceMinor: parseMoney(values.balance),
          asOf: new Date(values.asOf).toISOString(),
          source: 'manual',
          balanceConvention: 'signed',
          note: values.note || '',
        },
      });
      if (saved && current()) closeBalanceEditor();
      return saved;
    });
  };
  const previousCategories = view.comparison?.previous.categoryTotals || {};
  const categoryRows = [...new Set([...Object.keys(view.categoryTotals), ...Object.keys(previousCategories)])].flatMap(currency => [...new Set([...Object.keys(view.categoryTotals[currency] || {}), ...Object.keys(previousCategories[currency] || {})])].map(category => ({ id: currency + category, currency, category: category || '未分类', amount: view.categoryTotals[currency]?.[category] || '0', previous: previousCategories[currency]?.[category] || '0' })));
  const observationLabel = (o: any) => `${o.date} ${accountLabel(accountMap.get(o.financialAccountId)) || o.financialAccountId} ${PROVIDERS[o.provider]||o.provider} ${o.currency || ''} ${formatMinor(o.amountMinor)} ${o.description} · 交易号 ${o.sourceTransactionId || '无'} · 资金尾号 ${o.paymentAccountHint || '无'}`;
  const balanceEndDate=period?.[1]?.format('YYYY-MM-DD');
  const selectedCurrency=currency;
  const fundTotals=fundAccountTotals(view.fundValuations||[],selectedCurrency,balanceEndDate);
  const totals=view.currencyTotals[selectedCurrency]||{incomeMinor:'0',consumptionMinor:'0'},balances=view.portfolioBalances[selectedCurrency];
  const accountRows=useMemo(()=>assetRegister.accounts.filter((a:any)=>(!selected.length||selected.includes(a.id))&&a.currency===selectedCurrency).map((a:any)=>({...a,...view.accountStats[a.id],group:accountGroup(a)})).sort((a:any,b:any)=>a.group.localeCompare(b.group,'zh-CN')||accountLabel(a).localeCompare(accountLabel(b),'zh-CN')),[assetRegister,selected,selectedCurrency,view.accountStats]);
  // UTF-8: brokerage cash is a cloud fact, separate from portfolio market value.
  const accountGroups=useMemo(()=>['储蓄账户','信用账户','理财账户','其他账户'].map(group=>({group,accounts:assetRegister.accounts.filter((a:any)=>a.currency===selectedCurrency&&accountGroup(a)===group&&(!accountSearch.trim()||[accountLabel(a),a.maskedIdentifier].some(v=>String(v||'').includes(accountSearch.trim())))).map((a:any)=>({...a,...view.accountStats[a.id],securities:(view.securities||[]).find((r:any)=>r.financialAccountId===a.id)}))})).filter(g=>g.accounts.length),[assetRegister,selectedCurrency,accountSearch,view.accountStats,view.securities]);
  const dateBounds=analysis?.result.dateBounds||{start:'',end:''};
  const startDate=period?.[0]?.format('YYYY-MM-DD')||dateBounds.start,endDate=period?.[1]?.format('YYYY-MM-DD')||dateBounds.end;
  const effectiveGranularity=trendGranularity(startDate,endDate,granularity);
  const trend=analysis?.owner===ownerScope?analysis.result.trend||[]:[];
  const issueReasons=useMemo(()=>{const result=new Map<string,string[]>();for(const issue of view.unresolvedAssociations)for(const id of [issue.observationId,...(issue.observationIds||[])].filter(Boolean))result.set(id,[...(result.get(id)||[]),issue.reason]);return result;},[view.unresolvedAssociations]);
  const reviewDetail=review.groups.find((g:any)=>g.id===reviewGroup);
  const reasonsFor=(t:any)=>[...new Set(t.observationIds.flatMap((id:string)=>issueReasons.get(id)||[]))];

  const transactionRows = view.transactions;
  const selectedObservation=(o:any)=>!selected.length||selected.includes(o.financialAccountId)||(o.accountRelations||[]).some((r:any)=>selected.includes(r.financialAccountId));
  const productRows=useMemo(()=>assetRegister.products.filter((p:any)=>p.currency===selectedCurrency&&(!selected.length||selected.includes(p.financialAccountId)||p.sourceObservationIds.some((id:string)=>selectedObservation(observationMap.get(id)||{})))),[assetRegister,selected,selectedCurrency,observationMap]);
  const conversionRows=assetRegister.conversions.filter((c:any)=>{const o=observationMap.get(c.id);return o&&o.currency===selectedCurrency&&selectedObservation(o)&&(!startDate||o.date>=startDate)&&(!endDate||o.date<=endDate);});
  const investmentRows=(view.investmentTrades||[]).filter((t:any)=>{const o=observationMap.get(t.id);return !o||o.currency===selectedCurrency;});
  const categories=categoryRows.filter((r:any)=>r.currency===selectedCurrency).sort((a:any,b:any)=>BigInt(a.amount)===BigInt(b.amount)?0:BigInt(a.amount)>BigInt(b.amount)?-1:1);
  const categoryMax=categories.reduce((m:bigint,r:any)=>{const v=BigInt(r.amount);return (v<0n?-v:v)>m?(v<0n?-v:v):m;},1n);
  useEffect(()=>{
    if(!financeReady)return;
    if(activeTab==='transactions'&&expandedTransactionIds.length){
      const rows=transactionRows.filter((t:any)=>expandedTransactionIds.includes(t.id));
      if(rows.length!==expandedTransactionIds.length)setExpandedTransactionIds(rows.map((t:any)=>t.id));
      for(const row of rows)if(!transactionDetails[row.id])void loadTransactionDetails(row);
    }
    if(activeTab==='funds'&&expandedConfirmations.length){
      const keys=expandedConfirmations.filter(id=>investmentRows.some((t:any)=>t.id===id));
      if(keys.length!==expandedConfirmations.length)setExpandedConfirmations(keys);
    }
  },[activeTab,financeReady,analysis,rawLedger.revision]);
  const detailAccount=assetRegister.accounts.find((a:any)=>a.id===accountDetail);
  const detailStats=detailAccount && view.accountStats[detailAccount.id];
  const associationOptions=useMemo(()=>boundedObservationOptions([...observationMap.values()].filter(o=>o.amountMinor!==undefined),linkSearch,linkIds).map((o:any)=>({value:o.id,label:observationLabel(o)})),[observationMap,linkSearch,linkIds,accountMap]);
  const openTransactions=(category='',filter='all')=>{setCategoryFilter(category);setBillCategoryFilter([]);setTransactionFilter(filter);setSearch('');setActiveTab('transactions');};
  const returnAccount=useRef<{id:string;selection:string[]}>();
  const returnReview=useRef<{id:string;index:number}>();
  useEffect(()=>{returnAccount.current=undefined;returnReview.current=undefined;setChooseAccounts(false);},[currentOwnerScope]);
  const showAccountTransactions=(id:string)=>{
    returnAccount.current={id,selection:selected};
    setSelected([id]);
    openTransactions();
  };
  useEffect(()=>{
    if(!financeReady||typeof document==='undefined'||!document.querySelectorAll)return;
    let target:HTMLElement|undefined;
    if(activeTab==='overview'&&returnAccount.current){
      const {id,selection}=returnAccount.current;
      if(selected.length===1&&selected[0]===id&&selection!==selected)setSelected(selection);
      target=Array.from(document.querySelectorAll<HTMLElement>('[data-finance-account]')).find(row=>row.dataset.financeAccount===id);
      returnAccount.current=undefined;
    }
    if(activeTab==='review'&&returnReview.current&&!reviewDetail){
      const {id,index}=returnReview.current;
      const buttons=Array.from(document.querySelectorAll<HTMLElement>('[data-finance-review]'));
      target=buttons.find(row=>row.dataset.financeReview===id)||buttons[Math.min(index,buttons.length-1)];
      returnReview.current=undefined;
      if(reviewGroup)setReviewGroup(undefined);
    }
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'nearest'});
  },[activeTab,financeReady,reviewDetail,reviewGroup,selected]);
  const showPeriodTransactions=(date:string)=>{const from=dayjs(date),to=effectiveGranularity==='month'?from.endOf('month'):effectiveGranularity==='week'?from.add(6,'day'):from;setTrendReturnPeriod(period);setPeriod([from,to.isAfter(dayjs())?dayjs():to]);openTransactions();};
  const activeAccountEditor = accountEditor?.owner === ownerScope ? accountEditor : undefined;
  const openAccountEditor = (account: { id: string; label: string }) => {
    form.resetFields();
    form.setFieldsValue({ label: account.label });
    setAccountEditor({ owner: ownerScope, open: true, id: account.id, revision: ledger.revision });
  };
  const closeAccountEditor = () => setAccountEditor(editor => editor && { ...editor, open: false });
  const saveAccount = (values: AccountFormValues) => {
    if (!activeAccountEditor?.open || busy || scope() !== activeAccountEditor.owner) return;
    void run(async current => {
      if (!current()) return;
      await client.updateAccount(activeAccountEditor.id, {
        expectedRevision: activeAccountEditor.revision,
        patch: { label: values.label.trim() },
      });
      if (current()) closeAccountEditor();
    });
  };
  const accountEffects=(t:any,compact=false)=>{
    const entries=Object.entries(t.balanceEffects||{});
    if(compact&&entries.length===1&&['expense','income'].includes(t.kind)&&statisticsState(t,reasonsFor(t)).key==='counted'){
      const [id,value]=entries[0],amount=BigInt(t.amountMinor);
      if(amount>0n&&BigInt(value as string)===(t.kind==='income'?amount:-amount))return accountLabel(accountMap.get(id));
    }
    return entries.length?<div>{entries.map(([id,value]:any)=><div key={id}>{accountLabel(accountMap.get(id))} <span className="finance-number">{BigInt(value)>0n?'+':''}{formatMinor(value)}</span></div>)}</div>:<span className="finance-muted">{t.coveredEffects?.length?'账户账单已记录变动，来源未重复入账':'暂无可确认账户变动'}</span>;
  };
  const openReviewGroup = (group:any) => {
    setSelected([]); setPeriod(null); setSearch(''); setCategoryFilter('');
    setBillCategoryFilter([]); setTransactionFilter('all'); setTransactionPage(1);
    setCurrency(accountMap.get(group.financialAccountId)?.currency || 'CNY');
    const index=review.groups.findIndex((row:any)=>row.id===group.id);
    returnReview.current={id:group.id,index:Math.max(0,index)};
    setReviewGroup(group.id);
  };
  const reviewCandidates = (transaction:any) => [...new Set<string>((reviewDetail?.issues||[])
    .filter((issue:any)=>transaction.observationIds.includes(issue.observationId))
    .flatMap((issue:any)=>issue.candidateObservationIds||[]))];
  const openReviewTransaction = (transaction:any) => {
    const candidates=reviewCandidates(transaction);
    setReviewTransactionId(transaction.id); setReviewCandidateIds(candidates);
    setLinkType('duplicate'); setLinkSearch('');
    setLinkIds(candidates.length===1?[transaction.observationIds[0],candidates[0]]:transaction.observationIds.slice(0,1));
  };
  const openTransactionCorrection = (t: any, observation: any) => {
    Modal.confirm({
      zIndex: 2000,
      title: '校正类别与贷款拆分',
      className: 'editor-modal finance-correction',
      centered: true,
      width: 480,
      icon: null,
      okText: '保存核对',
      cancelText: '取消',
      content: (
        <Form id="finance-annotation" layout="vertical" className="editor-form finance-correction__form">
          <section className="editor-form__details" aria-label="交易分类">
            <Form.Item label="分类名称" htmlFor="finance-correction-category" className="editor-form__details-row">
              <Input id="finance-correction-category" name="category" aria-label="分类名称" defaultValue={t.category}/>
            </Form.Item>
            <Form.Item label="统计类型" htmlFor="finance-correction-kind" className="editor-form__details-row">
              <select id="finance-correction-kind" className="ant-input finance-correction__select" name="kind" aria-label="统计类型" defaultValue={t.kind}>
                {Object.entries(KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </Form.Item>
            {settlementAccountField(observation, t, ledger.accounts)}
          </section>
          <fieldset className="finance-correction__split">
            <legend>还款拆分</legend>
            <div className="finance-correction__amounts">
              {([
                ['principal', '本金', t.principalMinor],
                ['interest', '利息', t.interestMinor],
                ['fee', '费用', t.feeMinor],
              ] as const).map(([name, label, amount]) => (
                <label key={name} className="finance-correction__amount">
                  <span>{label}</span>
                  <Input name={name} aria-label={label} inputMode="decimal" suffix={t.currency==='CNY'?'元':t.currency}
                    placeholder="未知" defaultValue={amount == null ? '' : formatMinor(amount)}/>
                </label>
              ))}
            </div>
          </fieldset>
        </Form>
      ),
      onOk: async () => {
        const el = document.getElementById('finance-annotation') as HTMLFormElement;
        const f = new FormData(el), patch: any = { category: String(f.get('category') || ''), kind: String(f.get('kind')) };
        for (const [field, name] of [['principalMinor', 'principal'], ['interestMinor', 'interest'], ['feeMinor', 'fee']]) {
          const value = String(f.get(name) || '');
          if (value && !/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error('本金、利息与费用请填非负金额，最多两位小数');
          if (value || t[field] != null) patch[field] = value ? parseMoney(value) : null;
        }
        const settlement = f.get('settlementAccountId');
        if (settlement !== null) {
          patch.settlementAccountId = String(settlement) || null;
          if (patch.settlementAccountId && patch.kind !== 'transfer') throw new Error('指定往来对象时，交易类型请选择转账');
        }
        const result = await run(() => client.annotateObservation(observation.id, { patch, expectedRevision: ledger.revision }));
        if (!result) throw new Error('校正未提交成功，请重试');
        setReviewTransactionId(undefined);
      },
    });
  };
  const openLinks = (sourceId?:string) => {
    setLinkSearch('');
    setLinkIds(sourceId ? [sourceId] : []);
    setLinkType('duplicate');
    setLinkEditor({owner:ownerScope,sourceId});
  };
  const closeLinks = () => {setLinkEditor(undefined);setLinkSearch('');setLinkIds([]);};
  const existingLinks = ledger.links.filter((link:any)=>link.status!=='deleted');
  const visibleLinks = linkEditor?.sourceId ? existingLinks.filter((link:any)=>link.observationIds.includes(linkEditor.sourceId)) : existingLinks;
  const renderTransactionEvidence = (t: any, explanation?:string) => (
    <div>
      <p className="finance-evidence-meta">{dayjs(billTimestamp(t)).format('YYYY-MM-DD HH:mm:ss')} · {KINDS[t.kind]||t.kind} · {t.billCategory||billCategory(t)} · {[...new Set(t.sources.map((source:any)=>PROVIDERS[source.provider]||source.provider))].join(' / ')}</p>
      {explanation&&<p className="finance-muted">{explanation}</p>}
      <AutomaticFinanceAssociations transaction={t} busy={busy}
        onReject={(ids,type='distinct')=>void run(()=>client.createLink({expectedRevision:ledger.revision,link:{type,observationIds:ids}}))}/>
      {t.sources.map((o: any) => (
        <div className="finance-source-record" key={o.id}>
          <p className="finance-source-record__name">{observationLabel(o)}</p>
          <p>{[o.relatedReference && '关联参考：'+o.relatedReference, o.category && '原始分类：'+o.category, o.status && '状态：'+(STATUS[o.status] || o.status)].filter(Boolean).join(' · ')}</p>
          {Object.keys(o.rawFields||{}).length>0 && <SourceFields fields={o.rawFields}/>}
          <Space wrap>
          {activeTab==='transactions' && <Button onClick={()=>openLinks(o.id)}>关联原始记录</Button>}
          <Button onClick={()=>openTransactionCorrection(t,o)}>校正统计分类/还款拆分</Button>
          {t.appliedAnnotations?.some((a:any)=>a.observationId===o.id)&&
            <Button disabled={busy} onClick={()=>void run(()=>client.annotateObservation(o.id,{patch:{},expectedRevision:ledger.revision}))}>恢复自动分类</Button>}
          </Space>
        </div>
      ))}
    </div>
  );
  const currencies=[...new Set<string>(ledger.accounts.map((a:any)=>a.currency))];
  const investmentAccounts=activeTab==='securities'&&financeReady ? accounts.filter((a:any)=>selected.includes(a.value)||(view.securities||[]).some((r:any)=>r.financialAccountId===a.value)) : accounts;
  const investmentRange=period ? startDate+' 至 '+endDate : '';
  const investmentFilters = investing && <Popover key={activeTab} trigger="click" placement="bottomRight" content={<div className="finance-investment-filters">
    <label>{activeTab==='funds'?'交易所属账户':'证券账户'}<Select mode="multiple" allowClear showSearch optionFilterProp="label" placeholder="不限账户" value={selected} onChange={setSelected} options={investmentAccounts}/></label>
    <label>{activeTab==='funds'?'基金交易与净值日期':'入金、出金和收益期间'}<DatePicker.RangePicker value={period} onChange={setPeriod} allowClear/></label>
    {(currencies.length>1||!currencies.includes(currency))&&<label>币种<Select value={currency} options={currencies.map(value=>({value,label:value}))} onChange={setCurrency}/></label>}
  </div>}><Button className="finance-nav-filter" size="small" icon={<FinanceMark name="filters"/>} title={activeTab==='funds'?'筛选理财记录':'筛选证券记录'}><span>{activeTab==='funds'?'筛选理财记录':'筛选证券记录'}</span>{(selected.length>0||period||currency!=='CNY')?' · 已筛选':''}</Button></Popover>;
  const tabs = <Tabs className="finance-page-tabs" tabBarGutter={18} tabBarExtraContent={<Space wrap>
      {investmentFilters}
      {(activeTab==='transactions'||activeTab==='review')&&<Button size="small" className="finance-nav-tuition" title="账单学费核对" aria-label="账单学费核对" icon={<FinanceMark name="receipt"/>} disabled={!financeReady||busy} onClick={()=>setTuitionReviewOpen(true)}><span>账单学费核对</span></Button>}
    </Space>} activeKey={activeTab} onChange={setActiveTab} items={[{key:'transactions',label:'全部流水',children:null},{key:'overview',label:'总览与账户',children:null},{key:'funds',label:'理财产品',children:null},{key:'securities',label:'证券账户',children:null},{key:'review',label:'待核对'+(reviewReady&&review.transactionCount>0?'（'+review.transactionCount+'）':''),children:null},{key:'import',label:'导入账单',children:null}]}/>;
  const singleProduct=productRows.length===1&&!conversionRows.length&&productRows[0].status!=='conversion_units_pending'?productRows[0]:undefined;
  const reviewItem=(group:any)=>group.transactionCount===1?transactionRows.find((t:any)=>t.id===group.transactionIds?.[0]):undefined;
  const detailFiltered=!!(billCategoryFilter.length||categoryFilter||search||transactionFilter!=='all');
  const moneyUnit=selectedCurrency==='CNY'?'¥':selectedCurrency+' ';
  const summaryDates=startDate&&endDate ? (startDate===endDate?startDate:startDate+' 至 '+endDate) : '';
  const showAside=activeTab==='transactions'&&financeReady&&!detailFiltered&&transactionRows.length>0;
  return <Card className="personal-finance-panel" data-finance-page={activeTab}>
    {tuitionReviewOpen&&<TuitionBillReview key={ownerScope} open={tuitionReviewOpen} onClose={()=>setTuitionReviewOpen(false)} revision={ledger.revision} scopeKey={ownerScope} client={client}/>}
    {failure&&<Alert type="warning" showIcon message="账单加载失败" description={/DEVICE_NOT_ACTIVE|IDENTITY|SESSION|AUTH/.test(failure)?'请重新登录。':'请检查网络后重试。'} action={<Button size="small" loading={loading} onClick={()=>void reconnect()}>重试</Button>} />}


    {loading&&!loaded&&analysisPhase!=='cloud'&&<Alert type="info" showIcon message="正在加载账单…"/>}
    {/* UTF-8: cloud owns preparation and persisted financial results. */}
    {(analysisPhase==='cloud'||loaded&&!analysisReady)&&<Alert type="info" showIcon message="正在更新统计…"/>}
    {renderNavigation ? renderNavigation(tabs) : tabs}
    {(activeTab==='transactions'||activeTab==='overview')&&<>
    <div className="finance-view-tools">
      <Button icon={<FinanceMark name="filters"/>} className="finance-scope-toggle" aria-expanded={scopeOpen} aria-controls="finance-scope-options" onClick={() => setScopeOpen(open => !open)}>
        {selected.length===1?accountLabel(accountMap.get(selected[0])):selected.length?'已选 '+selected.length+' 个账户':activeTab==='overview'?'统计范围':'筛选流水'}{selectedCurrency!=='CNY'&&' · '+selectedCurrency}{(period||activeTab==='overview')&&startDate&&endDate&&' · '+startDate+' 至 '+endDate}
      </Button>
        {activeTab === 'transactions' && <>
        <Input prefix={<FinanceMark name="search"/>} aria-label="搜索流水" placeholder="搜索事项、对方或交易号" allowClear style={{width:235}} value={search} onChange={e=>setSearch(e.target.value)}/>
        <Select aria-label="生活账单分类" mode="multiple" allowClear placeholder="全部分类" style={{width:166,maxWidth:'100%'}} value={billCategoryFilter} onChange={setBillCategoryFilter} options={BILL_CATEGORIES.map((value:string)=>({value,label:value}))}/>
        <Select aria-label="流水统计处理" value={transactionFilter} onChange={setTransactionFilter} style={{width:200}} options={[{value:'all',label:'全部记录（含零金额）'},{value:'counted',label:'计入收入或支出'},{value:'neutral',label:'不计收支 / 确认凭证'},{value:'zero',label:'原账单零金额'},{value:'review',label:'待核对 / 待分类'},{value:'incomplete',label:'交易未完成或处理中'},{value:'outside',label:'不归入所选账户'}]}/>
        {(billCategoryFilter.length > 0 || categoryFilter || search || transactionFilter !== 'all') && <Button onClick={()=>{setBillCategoryFilter([]);setCategoryFilter('');setSearch('');setTransactionFilter('all');}}>清除明细筛选</Button>}
        {categoryFilter&&<Tag closable onClose={()=>setCategoryFilter('')}>分类：{categoryFilter==='Uncategorized'?'未分类':categoryFilter}</Tag>}{financeReady && <span className="finance-row-count">{analysis?.result.transactions?.total||0} 条</span>}
        </>}
    {trendReturnPeriod!==undefined&&<Button className="finance-return-period" onClick={()=>{setPeriod(trendReturnPeriod);setTrendReturnPeriod(undefined);setActiveTab('overview');}}>返回原统计期间</Button>}
    </div>
    <div hidden={!scopeOpen} id="finance-scope-options" className="finance-filters" aria-label="生活账单筛选">
      <Select className="finance-account-select" aria-label="统计账户" mode="multiple" showSearch optionFilterProp="label" allowClear maxTagCount="responsive" placeholder="全部账户（可多选）" style={{width:240}} options={accounts} value={selected} onChange={setSelected}/><Button onClick={()=>setSelected([])}>全部账户</Button>
      <Select aria-label="统计币种" value={selectedCurrency} style={{width:90}} onChange={setCurrency} options={[...new Set<string>(ledger.accounts.map((a:any)=>a.currency))].map(v=>({value:v,label:v}))}/>
      <DatePicker.RangePicker aria-label="收支统计期间" placeholder={['开始日期','结束日期']} value={period} onChange={setPeriod} allowClear/>
      <Button onClick={()=>{const year=dayjs();setPeriod([year.startOf('year'),year.endOf('year')]);}}>当年</Button>
      <Button onClick={()=>{const year=dayjs().subtract(1,'year');setPeriod([year.startOf('year'),year.endOf('year')]);}}>去年</Button>
      <Button onClick={()=>setPeriod([dayjs().startOf('month'),dayjs()])}>本月至今天</Button><Button onClick={()=>setPeriod(null)}>全部日期</Button>
    </div>
    </>}
    <section role="tabpanel" aria-label={({overview:'总览与账户',transactions:'全部流水',funds:'理财产品',securities:'证券账户',review:'待核对',import:'导入账单'} as any)[activeTab]} aria-busy={loading||background&&!analysisReady}>
    {accountDiscoveryKey&&accountDiscoveryFailure===accountDiscoveryKey&&<Alert type="warning" showIcon message="账户自动识别暂未完成" action={<Button size="small" onClick={()=>void reconnect()}>重试</Button>}/>}
    {activeTab==='overview'&&<>
      {financeReady&&mortgageNeedsDetails.length>0&&<Alert className="finance-account-notice" type="info" showIcon message="房贷账户已建立，请补充资料" description={<ul>{mortgageNeedsDetails.map(({account,missing}:any)=><li key={account.id}>{account.label} · {missing.join('、')}</li>)}</ul>} action={<Button size="small" onClick={()=>document.getElementById('finance-mortgage-accounts')?.focus()}>查看房贷账户</Button>}/>}
      <div role="region" className="finance-summary finance-overview" aria-label="账户收支与余额总览">
        <LakeScene/><div className="finance-overview-spent"><span>支出（扣除退款）</span><div className="finance-value" data-testid="expense-total">{financeReady?formatMinor(totals.consumptionMinor):'—'}</div>{financeReady&&view.fundingBreakdown?.[selectedCurrency]&&<Button size="small" onClick={()=>setFundingOpen(true)}>查看构成</Button>}</div>
        <div><span>收入</span><div className="finance-value" data-testid="income-total">{financeReady?formatMinor(totals.incomeMinor):'—'}</div></div>
        {reviewReady&&(review.pendingTransactionCount>0||review.pendingAccountIssueCount>0)&&<div className="finance-review-summary" role="status"><span><strong>待核对 {review.pendingTransactionCount} 笔</strong>{review.pendingAccountIssueCount>0&&<> · 账户异常 {review.pendingAccountIssueCount} 项</>}</span><Button type="link" onClick={()=>setActiveTab('review')}>查看原因与原件</Button></div>}
      </div>
      <div className="finance-toolbar"><div><h3 className="finance-section-title">我的账户</h3></div><Space wrap>
        {!accountTableOpen&&<Button type="text" size="small" aria-pressed={chooseAccounts} onClick={()=>setChooseAccounts(open=>!open)}>{chooseAccounts?'完成选择':'组合统计'}</Button>}<Button size="small" aria-pressed={accountTableOpen} onClick={()=>setAccountTableOpen(!accountTableOpen)}>{accountTableOpen?'返回账户列表':'账户明细表'}</Button>{!accountTableOpen&&<Input aria-label="查找账户" placeholder="账户名称或卡尾号" allowClear value={accountSearch} onChange={e=>setAccountSearch(e.target.value)}/>}</Space></div>

      <div hidden={accountTableOpen}><div className="finance-account-groups">{accountGroups.map(({group,accounts:items})=><section key={group} className="finance-account-group" aria-label={group}>
        <div className="finance-toolbar"><h4>{group} <span className="finance-muted">{items.length} 个</span></h4></div>
        <div className={'finance-account-grid'+(expandedGroups.includes(group)||accountSearch?' is-expanded':'')}>{(expandedGroups.includes(group)||accountSearch?items:items.slice(0,3)).map((a:any)=>{const included=!selected.length||selected.includes(a.id);
          const bill=availableBill(a,balanceEndDate);
          const fund=a.balanceMinor==null?fundTotals.get(a.id):undefined;
          const cashMovement=a.balanceMinor==null&&['bank','savings','debit_card'].includes(a.type)&&!a.balanceExcludedReason&&(BigInt(a.cashInMinor||0)>0n||BigInt(a.cashOutMinor||0)>0n);
          const showBill=a.balanceMinor==null && a.estimatedBalanceMinor==null && !!bill && !a.securities;
          return <article key={a.id} data-finance-account={a.id} tabIndex={-1} onClick={event=>{
            if(!(event.target as HTMLElement).closest('button,input,label'))setAccountDetail(a.id);
          }} className={'finance-account-card'+(included?' is-included':'')}>
          <div className="finance-account-identity"><FinanceMark name={a.type==='investment'?'trade':a.type==='credit_card'?'card':a.type==='loan'?'home':'wallet'}/><div><div className="finance-account-card-head"><Button type="link" onClick={()=>setAccountDetail(a.id)}>{accountLabel(a)}</Button>{chooseAccounts&&<label className="finance-combine"><input type="checkbox" aria-label={'加入组合 '+accountLabel(a)} checked={selected.includes(a.id)} onChange={e=>setSelected(ids=>e.target.checked?[...new Set([...ids,a.id])]:ids.filter(id=>id!==a.id))}/>选入</label>}</div>
          <div className="finance-muted">{TYPES[a.type]||a.type}{a.currency!=='CNY'&&' · '+a.currency}{a.maskedIdentifier?' · 尾号 '+a.maskedIdentifier:''}</div></div></div>
          <div className="finance-account-balance"><span className="finance-muted">{fund?'已识别基金批次估值':cashMovement?'期间净流入':a.securities?'证券现金余额':showBill?'已出账应还':'期末余额'}</span><strong className="finance-number">{!financeReady?'—':!included?'未纳入统计':fund?.priced?formatMinor(String(fund.value)):cashMovement?formatMinor(a.netCashFlowMinor):a.securities?a.securities.cashBalanceMinor==null?'待核对':formatMinor(a.securities.cashBalanceMinor):a.balanceMinor!=null?formatMinor(a.balanceMinor):a.estimatedBalanceMinor!=null?'估算 '+formatMinor(a.estimatedBalanceMinor):showBill?billedAmount(bill):'待核对'}</strong></div>
          {financeReady&&included&&<p className="finance-account-evidence">{cashMovement?'期初余额待补':fund?fund.count+' 只中 '+fund.priced+' 只可估值':a.securities?'现金截至 '+(a.securities.cashBalanceAsOf||'未知') :a.balanceAnchor?<>{a.balanceStatus==='derived'?'按流水推算':evidenceLabel(a.balanceAnchor)} · {dayjs(a.balanceAnchor.asOf).format('YYYY-MM-DD')}</>:a.estimatedBalanceMinor!=null?'估算 · '+(a.estimateAsOf||'日期待核对'):showBill?'账单截至 '+bill.asOf.slice(0,10)+' · 总欠款待核对':'缺少余额依据'}</p>}
          <Button type="link" size="small" className="finance-see-entries" onClick={()=>showAccountTransactions(a.id)}>看流水</Button>
        </article>;})}</div>
        {items.length>3&&!accountSearch&&<Button type="link" onClick={()=>setExpandedGroups(groups=>groups.includes(group)?groups.filter(g=>g!==group):[...groups,group])}>{expandedGroups.includes(group)?'收起'+group:'展开全部'+items.length+'个'+group}</Button>}
      </section>)}</div>
      {financeReady&&!accountGroups.length&&<p>没有符合名称、卡尾号及币种的账户。</p>}
      </div>
      <div hidden={!accountTableOpen}>
      <Table rowKey="id" aria-label="账户收支与余额" dataSource={accountRows} pagination={{hideOnSinglePage:true,pageSize:12,showSizeChanger:false}} scroll={{x:980}} columns={[
        {title:'账户',dataIndex:'label',width:240,render:(_:any,a:any)=><><Button type="link" size="small" onClick={()=>setAccountDetail(a.id)}>{accountLabel(a)}</Button><div className="finance-muted">{a.group} · {TYPES[a.type]||a.type}</div></>},
        {title:'期间收入',dataIndex:'incomeMinor',align:'right',render:formatMinor},{title:'期间支出',dataIndex:'consumptionMinor',align:'right',render:formatMinor},
        {title:'期末余额',dataIndex:'balanceMinor',align:'right',render:(v:any,a:any)=><span className="finance-number">{v==null&&fundTotals.get(a.id)?.priced?'基金批次 '+formatMinor(String(fundTotals.get(a.id)!.value)):v==null?(a.estimatedBalanceMinor!=null?<>估算 {formatMinor(a.estimatedBalanceMinor)}<br/><small>非银行确认余额</small></>:availableBill(a,balanceEndDate)?<>账单应还 {billedAmount(a.verifiedBalance)}<br/><small>总欠款待核对</small></>:'待核对'):formatMinor(v)}</span>},
        {title:'余额依据与时点',render:(_:any,a:any)=>a.balanceAnchor?<><div>{a.balanceStatus==='derived'?'余额依据与流水推算':evidenceLabel(a.balanceAnchor)}</div><div className="finance-muted">{dayjs(a.balanceAnchor.asOf).format('YYYY-MM-DD HH:mm')}</div></>:<span className="finance-muted">{fundTotals.has(a.id)?'按逐只基金净值日估算':availableBill(a,balanceEndDate)?'账单截至 '+a.verifiedBalance.asOf.slice(0,10):'尚无可用余额依据'}</span>},
        {title:'操作',render:(_:any,a:any)=><Space direction="vertical" size={0}><Button type="link" size="small" onClick={()=>{setSelected([a.id]);setAccountDetail(undefined);}}>仅看此账户</Button><Button type="link" size="small" onClick={()=>setAccountDetail(a.id)}>详情 / 核对余额</Button></Space>},
      ]}/>
      </div>
      <FinanceBalanceGroups mortgages={view.mortgages} accountStats={view.accountStats} accounts={assetRegister.accounts} endDate={balanceEndDate} groups={view.balanceGroups||[]} currency={selectedCurrency} ready={financeReady} onSelect={setSelected}/>
      {financeReady&&Array.from(fundTotals,([id,group])=><section key={id} className="finance-chart" aria-label="基金持仓估值">
        <div className="finance-toolbar"><h3>{accountLabel(accountMap.get(id))} · 已识别批次估值</h3><Button size="small" onClick={()=>{fundScope.setSelected([id]);fundScope.setPeriod(period);fundScope.setCurrency(selectedCurrency);setActiveTab('funds');}}>查看逐只基金</Button></div>
        <strong className="finance-value">{group.priced?formatMinor(String(group.value)):'待补净值'}</strong>
        <span className="finance-muted">　{selectedCurrency} · {group.count} 只中 {group.priced} 只可估值</span>
      </section>)}
      {financeReady&&<div className="finance-charts">
        <section className="finance-chart"><div className="finance-toolbar"><h3>收入与支出趋势</h3><Select aria-label="趋势粒度" value={granularity} style={{width:115}} onChange={setGranularity} options={[{value:'auto',label:'自动粒度'},{value:'day',label:'按日'},{value:'week',label:'按周'},{value:'month',label:'按月'}]}/></div><FinanceTrend rows={trend} currency={selectedCurrency} granularity={effectiveGranularity} onSelect={showPeriodTransactions}/></section>
        <section className="finance-chart"><div className="finance-toolbar"><h3>支出分类</h3><Button size="small" onClick={()=>setCategoryDisplay(categoryDisplay==='chart'?'table':'chart')}>{categoryDisplay==='chart'?'查看分类表':'查看分类图'}</Button></div>{categoryDisplay==='chart'?<>{categories.slice(0,7).map((r:any)=><button type="button" key={r.id} className="finance-category-row" onClick={()=>openTransactions(r.category)} aria-label={'查看分类 '+r.category+' 流水'}><span className="finance-category-label"><span>{r.category==='Uncategorized'?'未分类':r.category}</span><span className="finance-number">{formatMinor(r.amount)}</span></span><span className="finance-category-track"><span className="finance-category-fill" style={{width:Number((BigInt(r.amount)<0n?-BigInt(r.amount):BigInt(r.amount))*10000n/categoryMax)/100+'%',background:BigInt(r.amount)<0n?'#1677ff':undefined}}/></span></button>)}{!categories.length&&<p>所选期间暂无支出分类。</p>}<Button type="link" size="small" onClick={()=>setCategoryDisplay('table')}>全部分类及上期对比</Button></>:<Table size="small" rowKey="id" dataSource={categories} pagination={{hideOnSinglePage:true,pageSize:5,showSizeChanger:false}} columns={[{title:'类别',dataIndex:'category',render:(v:string)=><Button type="link" size="small" onClick={()=>openTransactions(v)}>{v==='Uncategorized'?'未分类':v}</Button>},{title:'本期',dataIndex:'amount',align:'right',render:formatMinor},{title:'上期同长度',dataIndex:'previous',align:'right',render:formatMinor}]}/>}</section>
      </div>
      }
      {financeReady&&ledger.accounts.some((a:any)=>a.mortgage||a.mortgageEvidence)&&<section id="finance-mortgage-accounts" tabIndex={-1} aria-label="房贷账户"><MortgageAccounts key={scope()} models={view.mortgages} accounts={ledger.accounts} busy={busy} onSave={(account:any)=>run(()=>client.updateAccount(account.id,{patch:{label:account.label,mortgage:account.mortgage},expectedRevision:ledger.revision}))}/></section>}
      <Modal title="消费与还款构成" open={fundingOpen} onCancel={()=>setFundingOpen(false)} width={900} footer={null}>
        <Table rowKey="currency" size="small" dataSource={Object.entries(view.fundingBreakdown||{}).filter(([c])=>c===selectedCurrency).map(([c,v]:any)=>({currency:c,...v}))} scroll={{x:780}} pagination={false} columns={[{title:'币种',dataIndex:'currency'},{title:'现金类消费',dataIndex:'cashFundedConsumptionMinor',align:'right',render:formatMinor},{title:'信用类消费',dataIndex:'creditFundedConsumptionMinor',align:'right',render:formatMinor},{title:'还款本金',dataIndex:'loanPrincipalPaidMinor',align:'right',render:formatMinor},{title:'利息',dataIndex:'interestPaidMinor',align:'right',render:formatMinor},{title:'费用',dataIndex:'feesPaidMinor',align:'right',render:formatMinor},{title:'待拆分还款',dataIndex:'unsplitDebtPaymentMinor',align:'right',render:formatMinor}]}/>
      </Modal>
    </>}
    {activeTab==='transactions'&&financeReady&&<>


      <div className={'finance-journal'+(showAside?' has-summary':'')}>
      <Table className="finance-transactions" size="small" rowKey="id" dataSource={transactionRows} onChange={(_pagination:any,_filters:any,sorter:any)=>{setTransactionSort({sortField:sorter.field==='amountMinor'?'amount':'time',sortOrder:sorter.order||'descend'});}} pagination={{hideOnSinglePage:true,current:transactionPage,pageSize:50,total:analysis?.result.transactions?.total||0,showSizeChanger:false,onChange:(page:number)=>setTransactionPage(page)}} rowClassName={(t:any)=>statisticsState(t,reasonsFor(t)).key==='zero'?'finance-detail-row finance-zero':'finance-detail-row'}
        expandable={{
          showExpandColumn: false,
          expandRowByClick: true,
          expandedRowKeys: expandedTransactionIds,
          onExpandedRowsChange: setExpandedTransactionIds,
          onExpand:(open:boolean,t:any)=>{if(open&&!transactionDetails[t.id])void loadTransactionDetails(t);},
          expandedRowRender:(t:any)=>transactionDetails[t.id]? renderTransactionEvidence(transactionDetails[t.id], statisticsState(t,reasonsFor(t)).detail):<p>{'\u6b63\u5728\u8bfb\u53d6\u539f\u59cb\u6765\u6e90\u2026'}</p>}} scroll={{x:730}} columns={[
        {title:'事项 / 对方',dataIndex:'description',render:(description:string,t:any)=>{
          const category=t.billCategory||billCategory(t);
          const title=description||t.counterparty||'流水详情';
          const secondary=[t.counterparty!==title?t.counterparty:null,category].filter(Boolean).join(' · ');
          return <div className="finance-entry">
            <FinanceMark name={billMark(category,title)}/>
            <div><button type="button" title={title} className="finance-transaction-toggle" aria-expanded={expandedTransactionIds.includes(t.id)}>{title}</button>
            <div className="finance-muted" title={secondary}>{secondary}</div></div>
          </div>;
        }},
        {title:'日期时间',dataIndex:'date',width:117,sorter:true,sortOrder:transactionSort.sortField==='time'?transactionSort.sortOrder as 'ascend'|'descend':null,render:(_:string,t:any,index:number)=>{
          const date=dayjs(billTimestamp(t));
          const repeat=transactionSort.sortField==='time'&&index>0&&date.isSame(dayjs(billTimestamp(transactionRows[index-1])),'day');
          return <time className="finance-date" data-short={repeat?'true':undefined} data-date-label={date.format('YYYY-MM-DD')} aria-label={date.format('YYYY-MM-DD HH:mm:ss')} dateTime={date.format()} title={date.format('YYYY-MM-DD HH:mm:ss')}>
            {!repeat&&date.format('YYYY-MM-DD')}<span>{date.format('HH:mm')}</span>
          </time>;
        }},
        {title:'账户变动',render:(_:any,t:any)=>accountEffects(t,true),width:165},
        {title:'流水类别',width:154,render:(_:any,t:any)=>{
          const state=statisticsState(t,reasonsFor(t));
          const income=t.selectedIncomeMinor??t.incomeMinor;
          const expense=t.selectedConsumptionMinor??t.consumptionMinor;
          const countedAmount=BigInt(income||0)!==0n?income:expense;
          const feeOnly=state.key==='counted'&&BigInt(income||0)===0n&&BigInt(expense||0)>0n&&
            investmentRows.some((trade:any)=>t.observationIds.includes(trade.id)&&trade.feeMinor===expense);
          return <div className="finance-stat" data-state={state.key}>
            {t.automaticAssociations?.some((a:any)=>a.confidence==='inferred')&&<Tag color="gold">推算匹配</Tag>}
            {feeOnly ? <span className="finance-number">仅手续费计入支出 {formatMinor(expense)}</span> : state.key==='review' ? <Tag color="gold">{state.label}</Tag> : <span>{state.label}</span>}
            {state.key==='review'&&state.detail&&<div className="finance-muted">{state.detail}</div>}
            {!feeOnly&&state.key==='counted'&&BigInt(countedAmount)!==BigInt(t.amountMinor)&&
              <div className="finance-number">{BigInt(income||0)!==0n?'收入 ':'支出 '}{formatMinor(countedAmount)}</div>}
          </div>;
        }},
        {title:'交易金额',dataIndex:'amountMinor',align:'right',className:'finance-amount-column',width:128,sorter:true,sortOrder:transactionSort.sortField==='amount'?transactionSort.sortOrder as 'ascend'|'descend':null,render:(v:string,t:any)=><div data-income={t.kind==='income'?'yes':undefined} className={t.isLargeBill?'finance-large-amount finance-number':'finance-number'}>{formatMinor(v)}{t.isLargeBill&&<div><Tooltip trigger={['hover','focus']} title="当前账户和期间内，同币种同类别至少有 5 笔已完成支出，本笔同时超过中位数的 3 倍和四分位上界加 1.5 倍四分位距。"><Tag tabIndex={0} bordered={false}>同类相对大额</Tag></Tooltip></div>}</div>},
      ]}/>
      {showAside&&<aside className="finance-journal-summary" aria-label="所选账户收支">
        <div className="finance-landscape">
          <div className="finance-ledger-period">{summaryDates||'账户收支'}</div>
          <div className="finance-spent">支出<span>扣除退款后</span></div>
          <strong><small>{moneyUnit}</small>{formatMinor(totals.consumptionMinor)}</strong>
          <div className="finance-assist">收入 <b>{moneyUnit}{formatMinor(totals.incomeMinor)}</b></div>
          <LakeScene/>
        </div>
        {!period&&!selected.length&&review.groups.length>0?<div className="finance-top-categories finance-tasks">
          <h3>待核对</h3>
          {review.groups.slice(0,3).map((group:any)=>{
            const item=reviewItem(group);
            return <button type="button" className="finance-task" key={group.id} onClick={()=>{setActiveTab('review');openReviewGroup(group);}}>
              <span>{item?.description||item?.counterparty||accountLabel(accountMap.get(group.financialAccountId))}</span>
              <span>{item?(item.currency==='CNY'?'¥':item.currency+' ')+formatMinor(item.amountMinor):group.startDate?group.transactionCount+' 笔':''}</span>
              <small>{ISSUE_LABELS[group.reason]||'关联依据待补充'}</small>
            </button>;
          })}
          {review.groups.length>3&&<Button type="link" onClick={()=>setActiveTab('review')}>全部待核对</Button>}
        </div>:categories.length>0&&<div className="finance-top-categories">
          <h3>支出分类</h3>
          {categories.slice(0,5).map((r:any)=><button type="button" key={r.id} className="finance-category-row" onClick={()=>openTransactions(r.category)}>
            <span className="finance-category-label"><span>{r.category==='Uncategorized'?'未分类':r.category}</span><span className="finance-number">{formatMinor(r.amount)}</span></span>
            <span className="finance-category-track"><span className="finance-category-fill" style={{width:Number((BigInt(r.amount)<0n?-BigInt(r.amount):BigInt(r.amount))*10000n/categoryMax)/100+'%',background:BigInt(r.amount)<0n?'#418682':undefined}}/></span>
          </button>)}
        </div>}
        <button className="finance-open-accounts" type="button" onClick={()=>setActiveTab('overview')}>查看账户与趋势</button>
      </aside>}
      </div>
    </>}
    {activeTab==='securities'&&financeReady&&<FinanceSecurities registers={(view.securities||[]).filter((r:any)=>r.currency===selectedCurrency&&(!selected.length||selected.includes(r.financialAccountId)))} periods={view.securitiesPeriodSummary||[]} accounts={ledger.accounts} startDate={period?.[0]?.format('YYYY-MM-DD')||''} endDate={period?.[1]?.format('YYYY-MM-DD')||''}/>}
    {activeTab==='funds'&&financeReady&&<>
      {(selected.length>0||currency!=='CNY')&&<p className="finance-muted">{[...selected.map(id=>accountLabel(accountMap.get(id))),currency!=='CNY'?currency:''].filter(Boolean).join(' · ')}</p>}
      <FinanceFundValuations emptyText={productRows.length || conversionRows.length || investmentRows.length ? '' : '当前范围暂无理财记录。'} valuations={(view.fundValuations||[]).filter((v:any)=>v.currency===selectedCurrency)} startDate={period?.[0]?.format('YYYY-MM-DD')||''} endDate={balanceEndDate||''}/>
      {singleProduct?<div className="finance-product">
        <div className="finance-entry"><FinanceMark name="trade"/><div><strong>{singleProduct.name}</strong><div className="finance-muted">{singleProduct.code}</div></div></div>
        <div><span>累计买入 · {singleProduct.count} 笔</span><strong>{moneyUnit}{formatMinor(singleProduct.grossMinor)}</strong></div>
        <div><span>累计买入确认份额</span><strong>{singleProduct.boughtUnits??'—'}</strong></div>
        <div><span>买入手续费</span><strong>{moneyUnit}{formatMinor(singleProduct.feeMinor)}</strong></div>
      </div>:productRows.length > 0 && <>
      <h3 className="finance-section-title">累计买入</h3>
      <Table rowKey="key" dataSource={productRows} pagination={{hideOnSinglePage:true,pageSize:10,showSizeChanger:false}} scroll={{x:conversionRows.length?1080:700}} columns={[
          {title:'基金产品',dataIndex:'name',render:(name:string,p:any)=><div className="finance-entry"><FinanceMark name="trade"/><div><strong>{name}</strong><div className="finance-muted">{p.code}</div></div></div>},{title:'买入笔数',dataIndex:'count',align:'right'},
          {title:'确认金额',dataIndex:'grossMinor',align:'right',render:(v:string)=><strong className="finance-product-value">{formatMinor(v)}</strong>},
          {title:'买入手续费',dataIndex:'feeMinor',align:'right',render:formatMinor},
          {title:'累计买入确认份额',dataIndex:'boughtUnits',align:'right'},
          ...(conversionRows.length?[
            {title:'转出申请份额',dataIndex:'conversionOutAppliedUnits',align:'right' as const},
            {title:'转入金额',dataIndex:'conversionInMinor',align:'right' as const,render:formatMinor},
          ]:[]),
          ...(productRows.some((row:any)=>row.status==='conversion_units_pending')?[
            {title:'转换状态',dataIndex:'status',render:(v:string)=>v==='conversion_units_pending'?'转换份额待补算':'—'},
          ]:[]),
        ]}/>
      </>}
      {conversionRows.length > 0 && <Table rowKey="id" dataSource={conversionRows} pagination={{hideOnSinglePage:true,pageSize:10,showSizeChanger:false}} scroll={{x:1000}} columns={[
          {title:'\u7533\u8bf7\u65f6\u95f4',dataIndex:'appliedAt',render:(v:string)=>dayjs(v).format('YYYY-MM-DD HH:mm')},
          {title:'\u8f6c\u51fa\u4ea7\u54c1',dataIndex:'sourceFundName',render:(v:string)=>v||'\u5f85\u5339\u914d'},{title:'\u8f6c\u5165\u4ea7\u54c1',dataIndex:'targetFundName',render:(v:string)=>v||'\u5f85\u5339\u914d'},
          {title:'\u8f6c\u6362\u91d1\u989d',dataIndex:'amountMinor',align:'right',render:formatMinor},{title:'\u7533\u8bf7\u8f6c\u51fa\u4efd\u989d',dataIndex:'appliedUnits'},
          {title:'\u8d26\u5355\u5217\u793a\u8d39\u7528',dataIndex:'feeMinor',align:'right',render:formatMinor},{title:'\u6700\u7ec8\u786e\u8ba4\u65e5\u671f',dataIndex:'confirmedAt',render:(v:string)=>v.slice(0,10)},
          {title:'\u5173\u8054\u4f9d\u636e',dataIndex:'status',render:(v:string)=>v==='products_matched'?'\u8ba2\u5355\u53f7\u3001\u91d1\u989d\u548c\u65e5\u671f\u4e00\u81f4':'\u5f85\u6838\u5bf9'},
        ]}/>}

      {(investmentRows.length > 0 || BigInt(analysis?.result.investmentFeeMinor||0)!==0n) && <section><div className="finance-confirmation-head"><h3 className="finance-section-title">交易确认{investmentRange&&<small> · {investmentRange}</small>}</h3>
        <span>确认记录 {investmentRows.length} 条</span><span>本期确认手续费 {formatMinor(analysis?.result.investmentFeeMinor||'0')} 元</span></div>
        <Table rowKey="id" rowClassName="finance-detail-row" dataSource={investmentRows} pagination={{hideOnSinglePage:true,pageSize:10}} scroll={{x:780}} expandable={{
          showExpandColumn:false, expandRowByClick:true, expandedRowKeys:expandedConfirmations, onExpandedRowsChange:setExpandedConfirmations,
          expandedRowRender:(t:any)=><div>原始订单：{t.orderId}<br/>原始交易类型：{t.sourceTradeType}<br/>申请金额：{t.appliedAmountMinor==null?'未提供':formatMinor(t.appliedAmountMinor)}<br/>申请份额：{t.appliedUnits??'未提供'}<br/>组合基金：{t.combination??'未提供'}<br/>凭证页码：{t.sourcePages.join('–')}</div>}} columns={[
          {title:'基金名称',dataIndex:'fundName',render:(v:any,t:any)=><><button type="button" className="finance-transaction-toggle" aria-expanded={expandedConfirmations.includes(t.id)}>{v??'转换记录'}</button><div className="finance-muted">{t.fundCode}</div></>},
          {title:'交易日期',dataIndex:'date'},
          {title:'交易类型',dataIndex:'tradeType',render:(v:string)=>v==='buy'?'买入确认':'转换记录'},{title:'确认金额',dataIndex:'confirmedAmountMinor',align:'right',render:(v:any,t:any)=><><strong>{v==null?'未提供':formatMinor(v)}</strong>{t.appliedAmountMinor!=null&&t.appliedAmountMinor!==v&&<div className="finance-muted">申请 {formatMinor(t.appliedAmountMinor)}</div>}</>},
          {title:'本笔确认份额',dataIndex:'confirmedUnits',align:'right',render:(v:any)=>v??'未提供'},{title:'手续费',dataIndex:'feeMinor',align:'right',render:formatMinor},{title:'确认日期',dataIndex:'confirmedAt',render:(v:string)=>v.slice(0,10)}
        ]}/>
      </section>}
    </>}
    {activeTab==='import'&&<>
        <div className="finance-import-choices">
          <Button icon={<FinanceMark name="file"/>} onClick={() => fileRef.current?.click()}>选择账单文件</Button>
          <Button icon={<FinanceMark name="mail"/>} loading={mailLoading} onClick={() => { void loadMailbox(); window.dispatchEvent?.(new Event('bill-mailbox-open')); }}>从邮箱导入</Button>
          <input ref={fileRef} type="file" accept=".csv,.txt,.xlsx,.xls,.zip,.pdf,.html,.htm" hidden onChange={e => {void chooseFile(e.target.files?.[0]);if(e.currentTarget)e.currentTarget.value='';}} />
        </div>
        <div className="finance-mail"><span>收件邮箱：</span>{mailLoading?<span>正在读取…</span>:mailStatus?.address?<><strong>{mailStatus.address}</strong><Button size="small" onClick={async()=>{try{await navigator.clipboard.writeText(mailStatus.address);message.success('收件邮箱已复制');}catch{message.warning('复制未完成，请选中邮箱地址复制');}}}>复制邮箱</Button></>:<span>{mailFailure||'暂未获取收件地址'}</span>}<Button type="link" size="small" onClick={()=>void loadMailbox()}>刷新邮箱</Button></div>
        <div hidden={!file} className="finance-import-file">
          <Space wrap>
            <strong>{file?.filename}</strong>
            <span>账单来源</span><Select aria-label="本地账单来源" value={bankSource} style={{width:230}} onChange={v=>{fileSequence.current++;setBankSource(v);setPreview(null);}} options={[{value:'auto',label:'自动识别'},{value:'spdb',label:'浦发银行 Excel 明细'}]}/>
            <Select allowClear aria-label="导入账户" placeholder="自动按来源匹配账户（可更改）" options={accounts} value={importAccount} onChange={v => { fileSequence.current++; setImportAccount(v); setPreview(null); }} style={{ minWidth: 280 }} />
            {file?.needsPassword&&<Button onClick={() => setPasswordModal(true)}>输入此文件解压密码</Button>}
            {file&&<Button size="small" aria-expanded={mappingOpen} onClick={()=>setMappingOpen(!mappingOpen)}>指定文件列名</Button>}
            <Button type="primary" disabled={!file || busy} onClick={() => void doPreview()}>解析预览</Button>
          </Space>
        </div>
        {file&&mappingOpen&&<section className="finance-file-columns">
          {mappingAdvanced ? <Input.TextArea aria-label="自定义字段映射" rows={3} value={mapping} onChange={e=>changeMapping(e.target.value)}/> :
            <Space wrap>{[['date','交易日期'],['amount','交易金额'],['direction','收支方向']].map(([key,label])=><label key={key}>{label}<Input aria-label={label+'对应的表头'} placeholder="文件中的列名" value={mapping?JSON.parse(mapping)[key]??'':''} onChange={e=>{const fields=JSON.parse(mapping||'{}');if(e.target.value)fields[key]=e.target.value;else delete fields[key];changeMapping(JSON.stringify(fields));}}/></label>)}</Space>}
          <Button size="small" onClick={()=>{if(mappingAdvanced){try{options();}catch{message.error('请先修正自定义字段格式');return;}}setMappingAdvanced(!mappingAdvanced);}}>{mappingAdvanced?'常用列名':'自定义字段'}</Button>
        </section>}
        {preview?.accountResolution && <p>所属账户：{preview.accountResolution.account?.label || '请确认所属账户'}{preview.accountResolution.status==='create'?'（确认导入时自动创建）':preview.accountResolution.status==='matched'?'（已自动匹配）':'（无法唯一识别，请手动选择一次后重新预览）'}</p>}
        <BillRelatedAccounts items={preview?.relatedAccountResolutions} selected={relatedAccountIds} disabled={busy} onChange={(ids:any)=>{fileSequence.current++;setRelatedAccountIds(ids);setPreview(null);}}/>
        {preview && <>{(preview.errors?.length>0||preview.warnings?.length>0)&&<Alert type={preview.errors?.length ? 'error' : 'warning'} message={[preview.errors?.length&&preview.errors.length+' 项错误',preview.warnings?.length&&preview.warnings.length+' 项提醒'].filter(Boolean).join(' · ')} description={[...(preview.errors || []), ...(preview.warnings || [])].slice(0, 10).map((e: any) => (e.line?'第'+e.line+'行：':'')+billImportProblem(e)).join('；')} />}
          <p>预览 {preview.records?.length || 0} 笔{preview.provider && ' · '+(PROVIDERS[preview.provider]||preview.provider)}</p>
          <Table rowKey={(_: any, i?: number) => String(i)} dataSource={preview.records?.slice(0, 100)} pagination={{hideOnSinglePage:true}} columns={[{ title: '日期', dataIndex: 'date' }, { title: '类型', dataIndex: 'kind', render: (v: string) => KINDS[v] }, { title: '币种', dataIndex: 'currency' }, { title: '金额', dataIndex:'amountMinor',align:'right', render: formatMinor }, { title: '说明', dataIndex: 'description' }]} />
          <Button type="primary" disabled={busy || !relatedAccountsReady(preview.relatedAccountResolutions) || !!preview.errors?.length || !preview.records?.length || !!preview.accountResolution&&!['matched','create'].includes(preview.accountResolution.status)} onClick={() => void run(async current => { const result=await client.importFile(preview.reviewedInput, preview.reviewedKey); if (!current()) return; fileSequence.current++; setFile(null); setPreview(null); return result; })}>确认整批导入</Button></>}


      <section><h3 className="finance-section-title">导入记录</h3><Table locale={{emptyText:'暂无导入记录'}} rowKey="id" dataSource={ledger.imports} pagination={{hideOnSinglePage:true,pageSize:10,showSizeChanger:false}} scroll={{x:650}} columns={[{title:'文件',dataIndex:'filename',render:(name:string)=><div className="finance-entry"><FinanceMark name="file"/><span>{name}</span></div>},{title:'所属账户',dataIndex:'financialAccountId',render:(id:string)=>accountLabel(accountMap.get(id))},{title:'导入时间',dataIndex:'createdAt',render:(v:string)=>v?dayjs(v).format('YYYY-MM-DD HH:mm'):'未提供'},{title:'笔数',dataIndex:'recordCount',align:'right'}]}/></section>
    </>}
    {activeTab==='review'&&reviewReady&&<>
      <div className="finance-review-tools">
        <span>待核对 <strong>{review.pendingTransactionCount}</strong> 笔{review.pendingAccountIssueCount>0&&<> · 账户异常 {review.pendingAccountIssueCount} 项</>}</span>
        {existingLinks.length>0&&<Button size="small" onClick={()=>openLinks()}>管理记录关联</Button>}
      </div>
      {assetRegister.proposals.unresolved.length>0&&<Alert type="warning" style={{marginTop:12}} message={'有 '+assetRegister.proposals.unresolved.length+' 项银行卡身份待核对'} description={assetRegister.proposals.unresolved.map((v:any)=>(v.bank||'账户')+' '+(v.tail||'')+'：'+(v.reason==='bank_type_unknown'?'账单未说明储蓄卡或信用卡':'已有账户存在歧义')).join('；')}/>}


      <Table locale={{emptyText:'没有待核对的账目'}} rowKey="id" dataSource={review.groups} pagination={{hideOnSinglePage:true,pageSize:10,showSizeChanger:false}} rowClassName="finance-detail-row"
        onRow={(group:any)=>({onClick:()=>openReviewGroup(group)})} columns={[
        {title:'待确认事项',dataIndex:'reason',render:(_:any,g:any)=>{
          const item=reviewItem(g);
          const reason=ISSUE_LABELS[g.reason]||'关联依据待补充';
          return <div className="finance-entry"><FinanceMark name="pending"/><div><button type="button" className="finance-transaction-toggle" data-finance-review={g.id} onClick={e=>{e.stopPropagation();openReviewGroup(g);}}>{item?.description||item?.counterparty||reason}</button>
            {(item?.description||item?.counterparty)&&<div className="finance-muted">{reason}</div>}</div></div>;
        }},
        {title:'账户',dataIndex:'financialAccountId',render:(id:string)=>accountLabel(accountMap.get(id))},
        {title:'日期',render:(_:any,g:any)=>g.startDate?(g.startDate===g.endDate||!g.endDate?g.startDate:g.startDate+' 至 '+g.endDate):'—'},
        {title:'金额 / 笔数',align:'right',render:(_:any,g:any)=>{
          const item=reviewItem(g);
          return item?<strong className="finance-number">{item.currency==='CNY'?'¥':item.currency+' '}{formatMinor(item.amountMinor)}</strong>:g.startDate?g.transactionCount+' 笔':'—';
        }},
      ]}/>
      {view.information.length>0&&<p className="finance-muted">{view.information.length} 笔退款缺少原消费凭证，已冲减支出。</p>}

    </>}
    </section>
    <Modal title="原始记录关联" width={780} open={!!linkEditor&&linkEditor.owner===ownerScope&&financeReady} onCancel={closeLinks} footer={null}>
      {linkEditor && <><Space className="finance-association-controls" wrap><Select aria-label="关联原始记录" mode="multiple" maxCount={2} showSearch filterOption={false} onSearch={setLinkSearch} className="finance-association-records" placeholder="搜索并选择两条原始记录" value={linkIds} onChange={setLinkIds} options={associationOptions}/><Select aria-label="关联方式" value={linkType} onChange={setLinkType} options={[{value:'duplicate',label:'同一笔交易'},{value:'transfer',label:'转账双腿'},{value:'refund',label:'退款与原消费'},{value:'distinct',label:'明确不同交易'}]}/><Button disabled={linkIds.length!==2||busy} onClick={()=>void run(()=>client.createLink({expectedRevision:ledger.revision,link:{type:linkType,observationIds:linkIds}})).then(saved=>{if(saved)closeLinks();})}>确认关联</Button></Space>{visibleLinks.length>0 && <Table rowKey="id" dataSource={visibleLinks} pagination={{hideOnSinglePage:true,pageSize:8,showSizeChanger:false}} columns={[{title:'关联方式',dataIndex:'type',render:(v:string)=>({duplicate:'同一笔交易',transfer:'转账双腿',refund:'退款与原消费',distinct:'明确不同交易',group_distinct:'撤销整组核对'} as any)[v]||v},{title:'记录',dataIndex:'observationIds',render:(ids:string[])=>ids.map(id=><p key={id}>{observationMap.has(id)?observationLabel(observationMap.get(id)):id}</p>)},{title:'操作',render:(_:any,l:any)=><Button onClick={()=>void run(()=>client.deleteLink(l.id,{expectedRevision:ledger.revision}))}>解除关联</Button>}]}/>}</>}
    </Modal>
    <Drawer rootClassName="editor-drawer finance-detail-drawer" title={detailAccount?accountLabel(detailAccount)+' · 账户详情':'账户详情'} open={!!detailAccount} onClose={()=>setAccountDetail(undefined)} width={560}>
      {detailAccount&&<div className="finance-account-detail editor-drawer__section"><Tag>{accountGroup(detailAccount)}</Tag><p>{detailAccount.currency} · {TYPES[detailAccount.type]||detailAccount.type} · 尾号 {detailAccount.maskedIdentifier||'未提供'}</p><dl><dt>所选期间期末余额</dt><dd>{!detailStats?'该账户未加入当前统计组合':detailStats.balanceMinor!=null?formatMinor(detailStats.balanceMinor):detailStats.estimatedBalanceMinor!=null?'估算 '+formatMinor(detailStats.estimatedBalanceMinor):'待核对'}</dd><dt>最近余额依据</dt><dd>{detailAccount.verifiedBalance?<><strong>{evidenceLabel(detailAccount.verifiedBalance)}：{detailAccount.verifiedBalance.balanceKind==='billed_debt'?billedAmount(detailAccount.verifiedBalance):formatMinor(detailAccount.verifiedBalance.balanceMinor)}</strong><br/>{dayjs(detailAccount.verifiedBalance.asOf).format('YYYY-MM-DD HH:mm')}{detailAccount.verifiedBalance.balanceKind==='billed_debt'&&<p>仅为该账期已出账应还款，不是当前全部欠款，不计入总余额。</p>}</>:'尚无可用余额证据'}</dd><dt>已导入来源与记录时间</dt><dd>{detailAccount.channels.map((v:string)=>PROVIDERS[v]||v).join(' / ')||'暂无来源'}<br/>{detailAccount.firstDate?detailAccount.firstDate+' 至 '+detailAccount.lastDate:'暂无记录'} · {detailAccount.evidenceCount} 条关联原始记录</dd>{detailAccount.type==='credit_card'&&!detailAccount.sourceProduct&&<><dt>{'\u94f6\u884c\u539f\u59cb\u660e\u7ec6\u8986\u76d6'}</dt><dd>{detailAccount.bankStatementCoverage?.recordCount?<>{detailAccount.bankStatementCoverage.firstTransactionDate}{' \u81f3 '}{detailAccount.bankStatementCoverage.lastTransactionDate}{' \u00b7 '}{detailAccount.bankStatementCoverage.recordCount}{' \u6761\u539f\u59cb\u660e\u7ec6'}<p>{'\u8d77\u6b62\u65e5\u671f\u4e0d\u4ee3\u8868\u4e2d\u95f4\u6708\u4efd\u7684\u8d26\u5355\u5df2\u5168\u90e8\u9f50\u5168\u3002'}</p></>:<>{'\u5c1a\u672a\u5bfc\u5165\u94f6\u884c\u539f\u59cb\u4ea4\u6613\u660e\u7ec6\uff1b\u76ee\u524d\u4ec5\u7531\u652f\u4ed8\u5e73\u53f0\u8bb0\u5f55\u8bc6\u522b\u8d26\u6237\u3002'}</>}</dd></>}</dl><Space wrap><Button onClick={()=>{setAccountDetail(undefined);showAccountTransactions(detailAccount.id);}}>查看此账户流水</Button><Button type="primary" disabled={busy} onClick={()=>verifyBalance(detailAccount)}>核对余额</Button><Button disabled={busy} onClick={() => openAccountEditor(detailAccount)}>改名</Button></Space></div>}
    </Drawer>
    <Drawer rootClassName="editor-drawer" title="待核对记录处理" open={!!reviewDetail} onClose={()=>setReviewGroup(undefined)} width={900}>
      {reviewDetail&&<>
        <section className="editor-drawer__section" aria-label="核对事项">
        <h3>{accountLabel(accountMap.get(reviewDetail.financialAccountId))} · {ISSUE_LABELS[reviewDetail.reason]||reviewDetail.reason}</h3>
        {reviewDetail.reason.startsWith('account_balance_')?<Button type="primary" disabled={busy} onClick={()=>verifyBalance(accountMap.get(reviewDetail.financialAccountId))} className="editor-drawer__actions">核对余额</Button>:null}
        </section>
        {!reviewDetail.reason.startsWith('account_balance_')&&
          <Table className="editor-drawer__table" rowKey="id" loading={analysis?.query?.reviewGroupId!==reviewGroup||loading} dataSource={analysis?.query?.reviewGroupId===reviewGroup?transactionRows:[]} pagination={{hideOnSinglePage:true,current:transactionPage,pageSize:50,total:analysis?.query?.reviewGroupId===reviewGroup?analysis.result.transactions.total:0,onChange:setTransactionPage,showSizeChanger:false}} columns={[
            {title:'日期',dataIndex:'date'}, {title:'事项',dataIndex:'description'},
            {title:'金额',dataIndex:'amountMinor',align:'right',render:(v:string,t:any)=><span className="editor-drawer__number">{formatMinor(v)}&nbsp;{t.currency}</span>},
            {title:'操作',render:(_:any,t:any)=><Button type="primary" disabled={busy} onClick={()=>void openReviewTransaction(t)}>处理这笔</Button>}
          ]}/>}
      </>}
    </Drawer>
    <Drawer rootClassName="editor-drawer finance-detail-drawer" title="处理待核对流水" open={!!reviewTransactionId&&analysis?.owner===ownerScope} onClose={()=>setReviewTransactionId(undefined)} width={850}>
      {reviewTransactionId&&analysis?.owner===ownerScope&&(transactionDetails[reviewTransactionId]?<>
        {renderTransactionEvidence(transactionDetails[reviewTransactionId])}
        <section className="editor-drawer__section">
        <h3>确认原始记录关联</h3>
        {reviewCandidates(transactionDetails[reviewTransactionId]).map(id=><p key={id}>{'候选原件 '+(observationMap.has(id)?observationLabel(observationMap.get(id)):'读取中…')}</p>)}
        <div className="editor-drawer__actions finance-association-controls">
          <Select aria-label="核对关联记录" mode="multiple" maxCount={2} showSearch filterOption={false} onSearch={setLinkSearch} className="finance-association-records" placeholder="搜索并选择两条原始记录" value={linkIds} onChange={setLinkIds} options={associationOptions}/>
          <Select aria-label="核对关联方式" value={linkType} onChange={setLinkType} options={[{value:'duplicate',label:'同一笔交易'},{value:'transfer',label:'转账双腿'},{value:'refund',label:'退款与原消费'},{value:'distinct',label:'明确不同交易'}]}/>
          <Button disabled={busy||linkIds.length!==2} onClick={()=>void run(()=>client.createLink({expectedRevision:ledger.revision,link:{type:linkType,observationIds:linkIds}})).then(saved=>{if(saved)setReviewTransactionId(undefined);})}>保存关联</Button>
        </div>
        </section>
      </>:<><p>正在读取原始来源…</p><Button onClick={()=>void loadTransactionDetails({id:reviewTransactionId})}>重试读取</Button></>)}
    </Drawer>
    <Modal
      title={activeBalance ? `${activeBalance.label} · 余额核对` : '余额核对'}
      open={activeBalance?.open === true}
      className="editor-modal editor-modal--form"
      width={460}
      zIndex={2000}
      centered
      forceRender
      confirmLoading={busy}
      closable={!busy}
      maskClosable={!busy}
      keyboard={!busy}
      cancelButtonProps={{ disabled: busy }}
      okButtonProps={{ 'aria-label': '保存核对' }}
      cancelText="取消"
      okText="保存核对"
      onCancel={closeBalanceEditor}
      onOk={() => balanceForm.submit()}
    >
      <Form form={balanceForm} layout="vertical" className="editor-form editor-form--compact" onFinish={saveBalance}>
        <section className="editor-form__details" aria-label="余额核对资料">
          <Form.Item name="balance" label="余额" rules={[
            { required: true, message: '请输入余额' },
            { pattern: BALANCE_PATTERN, message: '请输入有效金额，最多两位小数' },
          ]}>
            <Input
              inputMode="decimal"
              placeholder="欠款填负数"
              title="输入 0 表示确认余额为零"
              suffix={activeBalance?.currency === 'CNY' ? '元' : activeBalance?.currency}
            />
          </Form.Item>
          <Form.Item name="asOf" label="对应时间" className="editor-form__details-row" rules={[
            { required: true, message: '请选择余额对应时间' },
            { validator: (_, value) => !value || Number.isFinite(new Date(value).getTime())
              ? Promise.resolve() : Promise.reject(new Error('请选择有效时间')) },
          ]}>
            <Input type="datetime-local" style={{ maxWidth: 232 }} />
          </Form.Item>
          <Form.Item name="note" label="核对依据" className="editor-form__details-row">
            <Input placeholder="选填" />
          </Form.Item>
        </section>
      </Form>
    </Modal>
    <Modal title="账单解压密码" open={passwordModal} className="editor-modal editor-modal--form"
      centered width={420} cancelText="取消" okText="确定"
      onCancel={() => setPasswordModal(false)} onOk={() => setPasswordModal(false)}>
      <p className="finance-file-password__filename">{file?.filename}</p>
      <Form layout="vertical" className="editor-form editor-form--compact">
        <section className="editor-form__details" aria-label="账单解压密码">
          <Form.Item label="文件密码" htmlFor="finance-file-password" className="editor-form__details-row">
            <Input.Password id="finance-file-password" aria-label="本地账单解压密码" autoComplete="new-password" maxLength={256}
              value={file?.password||''} onChange={e => { fileSequence.current++; setPreview(null); setFile((old:any) => old ? {...old,password:e.target.value} : old); }} />
          </Form.Item>
        </section>
      </Form>
    </Modal>
    <Modal
      title="修改账户名称"
      open={activeAccountEditor?.open === true}
      className="editor-modal editor-modal--form"
      width={420}
      zIndex={1200}
      centered
      forceRender
      confirmLoading={busy}
      closable={!busy}
      maskClosable={!busy}
      keyboard={!busy}
      cancelButtonProps={{ disabled: busy }}
      okButtonProps={{ 'aria-label': '保存' }}
      cancelText="取消"
      okText="保存"
      onCancel={closeAccountEditor}
      onOk={() => form.submit()}
    >
      <Form form={form} layout="vertical" className="editor-form editor-form--compact" onFinish={saveAccount}>
        <section className="editor-form__details" aria-label="金融账户资料">
          <Form.Item name="label" label="账户名称" className="editor-form__details-row"
            rules={[{ required: true, whitespace: true, message: '请输入账户名称' }]}
          >
            <Input placeholder="输入账户名称" maxLength={128} />
          </Form.Item>
        </section>
      </Form>
    </Modal>
  </Card>;
}
