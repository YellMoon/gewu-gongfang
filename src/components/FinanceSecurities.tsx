import React from 'react';
import { Table, Tag } from 'antd';
import { FinanceMark } from './FinanceArtwork';
import { formatMinor } from '../services/personalFinanceClient.mjs';
export default function FinanceSecurities({registers,periods,accounts,startDate,endDate}:{registers:any[];periods:any[];accounts:any[];startDate:string;endDate:string}){
 const money=(value:any)=>value==null?'—':formatMinor(value).replace(/^-/, '−');
 if(!registers.length)return <p>暂无证券账单。</p>;
 return <>{registers.map(register=>{
   const period=periods.find(p=>p.financialAccountId===register.financialAccountId);
   const account=accounts.find(a=>a.id===register.financialAccountId);
   const positions=register.positions||[];
   const unpriced=positions.filter((p:any)=>p.closePrice==null).length;
   return <section className="finance-portfolio" key={register.financialAccountId}>
     <div className="finance-portfolio-header"><h3 className="finance-section-title">{account?.label||'证券账户'}</h3>
     <p className="finance-muted">持仓 {register.holdingsAsOf||register.cashBalanceAsOf||register.cashLastStatementDate||'—'}
       {register.valuationAsOf&&' · 收盘价 '+register.valuationAsOf} {register.valuationStale&&<Tag>行情待更新</Tag>}
     </p></div>
     <div className="finance-summary finance-positions">
       <div><span>现金余额</span><div className="finance-value">{money(register.cashBalanceMinor)}</div>
         <span className="finance-muted">{!register.cashBalanceComplete?'现金记录不完整':register.cashBalanceAsOf&&'截至 '+register.cashBalanceAsOf}</span>
       </div>
       <div><span>持仓市值</span><div className="finance-value">{unpriced?'—':money(register.marketValueMinor)}</div>
         {!unpriced&&register.unrealizedGainMinor!=null&&<span className="finance-muted">浮盈浮亏 {money(register.unrealizedGainMinor)}</span>}
       </div>
       <div><span>账户总资产</span><div className="finance-value">{unpriced?'—':money(register.portfolioValueMinor)}</div>
         {unpriced>0&&<span className="finance-muted">{unpriced} 只证券缺收盘价</span>}
       </div>
     </div>
     <Table size="small" rowKey="securityCode" dataSource={positions} pagination={{pageSize:10,hideOnSinglePage:true,showSizeChanger:false}} scroll={{x:800}} locale={{emptyText:'暂无持仓记录'}} columns={[
       {title:'证券',dataIndex:'securityName',render:(name:string,row:any)=><div className="finance-entry"><FinanceMark name="trade"/><div><strong>{name}</strong><div className="finance-muted">{row.securityCode}</div></div></div>},
       {title:'数量',dataIndex:'units',align:'right',render:(v:any)=>v??'—'},
       {title:'持仓成本',dataIndex:'costMinor',align:'right',render:money},
       {title:'收盘价',dataIndex:'closePrice',align:'right',render:(v:any,row:any)=>v==null?<span className="finance-missing-price">缺收盘价</span>:<>{v}<div className="finance-muted">{row.quoteDate}</div></>},
       {title:'市值',dataIndex:'marketValueMinor',align:'right',render:(v:any,p:any)=>p.closePrice==null?'—':money(v)},
       {title:'浮盈浮亏',dataIndex:'unrealizedGainMinor',align:'right',render:(v:any,p:any)=>p.closePrice==null?'—':money(v)}
     ]}/>
     <div className="finance-period-figures">
       {(startDate||endDate)&&<span className="finance-muted">{startDate||'开始'} 至 {endDate||'最近'}</span>}
       <span>期间入金 {money(period?.depositMinor??'0')}</span><span>期间出金 {money(period?.withdrawalMinor??'0')}</span>
       <span>已实现收益 {money(period?.netRealizedMinor??'0')}</span><span>交易费用 {money(period?.expenseMinor??'0')}</span>
     </div>
   </section>;
 })}</>;
}
