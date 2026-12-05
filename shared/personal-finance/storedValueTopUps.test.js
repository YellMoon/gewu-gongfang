'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{buildFinanceView}=require('./ledger'),{findStoredValueTopUps,validateStoredValueTopUps}=require('./storedValueTopUps'),{createPersonalFinanceRepository}=require('../../cloud-business-api/src/personalFinanceRepository');
function fixture(){
 const source={id:'bank',label:'Cash',provider:'\u534e\u590f\u94f6\u884c',type:'debit_card',maskedIdentifier:'0900',currency:'CNY',status:'active',openingBalanceMinor:null,openingDate:null},target={id:'transport',label:'Transport stored value',provider:'\u534e\u4e3a\u94b1\u5305',type:'other',maskedIdentifier:'',currency:'CNY',status:'active',openingBalanceMinor:null,openingDate:null};
 const make=(id,date,amountMinor,rawAmount)=>({id,financialAccountId:source.id,sourceIdentity:id,sourceVersionOrdinal:1,sourceTransactionId:id,provider:'huaxia',date,occurredAt:date+'T23:59:59+08:00',amountMinor,currency:'CNY',direction:'debit',kind:'unknown',status:'completed',description:'\u94f6\u8054 ',counterparty:'(\u7279\u7ea6)\u534e\u4e3a\u652f\u4ed8(\u8baf\u8054\u667a\u4ed8)\u5546\u6237',category:'',paymentChannel:source.provider+'\u50a8\u84c4\u5361(0900)',paymentAccountHint:'',balanceMinor:null,principalMinor:null,interestMinor:null,feeMinor:null,relatedReference:'',statementFlow:{schema:'huaxia-debit-v1',timePrecision:'day',incomeMinor:'0',expenseMinor:amountMinor},rawFields:{'\u8bb0\u8d26\u65e5\u671f':date,'\u4ea4\u6613\u91d1\u989d':rawAmount,'\u6458\u8981':'\u94f6\u8054','\u5bf9\u65b9\u59d3\u540d':'(\u7279\u7ea6)\u534e\u4e3a\u652f\u4ed8(\u8baf\u8054\u667a\u4ed8)\u5546\u6237','\u5bf9\u65b9\u5361/\u8d26\u53f7':'','\u5bf9\u65b9\u5f00\u6237\u884c':'','\u9644\u8a00':' '}});
 const observations=[make('penny','2024-01-12','1','-0.01'),make('discounted','2024-11-03','4700','-47')];
 source.storedValueTopUps={schema:'stored-value-topups-v1',rules:observations.map(o=>({sourceTransactionId:o.sourceTransactionId,sourceDate:o.date,receivingAccountId:target.id,cashPaidMinor:o.amountMinor,creditedMinor:o.id==='penny'?'1':'5000',confirmedAt:'2026-10-24T00:00:00Z'}))};
 return{accounts:[source,target],observations,annotations:[],links:[],imports:[],balanceSnapshots:[]};
}

test('owner-confirmed transport topups separate bank cash, credited asset and noncash benefit without recording a ride expense',()=>{
 const l=fixture(),before=JSON.stringify(l),v=buildFinanceView(l),p=v.transactions.find(t=>t.id==='penny'),d=v.transactions.find(t=>t.id==='discounted');
 assert.equal(v.transactions.length,2);assert.equal(v.review.transactionCount,0);assert.equal(p.kind,'transfer');assert.deepEqual(p.cashEffects,{bank:'-1'});assert.deepEqual(p.balanceEffects,{bank:'-1',transport:'1'});assert.equal(p.incomeMinor,'0');assert.deepEqual(d.cashEffects,{bank:'-4700'});assert.deepEqual(d.balanceEffects,{bank:'-4700',transport:'5000'});assert.equal(d.incomeMinor,'300');assert.equal(d.consumptionMinor,'0');assert.equal(d.storedValueTopUp.nonCashBenefitMinor,'300');assert.equal(d.storedValueTopUp.receivingLeg,'owner_confirmed_derived');assert.equal(d.storedValueTopUp.reversible,true);assert.equal(v.currencyTotals.CNY.incomeMinor,'300');assert.equal(v.currencyTotals.CNY.consumptionMinor,'0');assert.equal(v.accountStats.transport.balanceMinor,null);assert.equal(v.accountStats.bank.balanceMinor,null);assert.equal(d.balanceEffectTimes.transport,d.occurredAt);assert.equal(d.sources[0].kind,'unknown');assert.equal(JSON.stringify(l),before);
 const asset=buildFinanceView(l,{accountIds:['transport']}),bank=buildFinanceView(l,{accountIds:['bank']});assert.equal(asset.currencyTotals.CNY.incomeMinor,'300');assert.equal(asset.currencyTotals.CNY.cashInMinor,'0');assert.equal(bank.currencyTotals.CNY.incomeMinor,'0');
});

test('merchant name or cash amount alone never invents credited face value or a coupon',()=>{
 for(const mutate of[l=>delete l.accounts[0].storedValueTopUps,l=>l.accounts[0].storedValueTopUps.rules.splice(1,1),l=>l.accounts[0].storedValueTopUps.rules[1].sourceTransactionId='other',l=>l.accounts[0].storedValueTopUps.rules[1].sourceDate='2024-11-04',l=>l.accounts[0].storedValueTopUps.rules[1].cashPaidMinor='4600']){const l=fixture();mutate(l);const v=buildFinanceView(l);assert(!v.transactions.find(t=>t.id==='discounted').storedValueTopUp);assert(v.review.groups.some(g=>g.transactionIds.includes('discounted')));assert.equal(v.currencyTotals.CNY.incomeMinor,'0');}
});

test('asset register links the two original bank sources without treating credited face value as a current balance',()=>{
 const l=fixture(),before=JSON.stringify(l),register=require('./assetRegister').buildAssetRegister(l),a=register.accounts.find(a=>a.id==='transport');assert.equal(a.evidenceCount,2);assert.equal(a.firstDate,'2024-01-12');assert.equal(a.lastDate,'2024-11-03');assert.deepEqual(a.channels,['huaxia']);assert.equal(a.verifiedBalance,null);assert.equal(a.bankStatementCoverage.recordCount,0);assert.equal(a.openingBalanceMinor,null);assert.equal(JSON.stringify(l),before);
});
test('supplemental native-network evidence cannot erase confirmed transport top-up evidence',()=>{
 const l=fixture(),register=require('./assetRegister').buildAssetRegister(l),{syntheticCapture}=require('./fixtures/unionpayNetwork.synthetic'),{parseUnionpayNetworkCapture,bindUnionpayNetworkAccounts}=require('./unionpayNetworkStatement');
 const capture=syntheticCapture([{date:'2024-11-03',bank:l.accounts[0].provider,tail:'0900',amount:'47.00',title:l.observations[1].counterparty}]);capture.transactions[0].recordId='UI-2024-00001';capture.transactions[0].sourceYearSection=2024;
 const parsed=parseUnionpayNetworkCapture(capture);assert.deepEqual(parsed.errors,[]);const bound=bindUnionpayNetworkAccounts(parsed.records,l.accounts);assert.deepEqual(bound.errors,[]);l.observations.push({...bound.records[0],id:'native-network-copy',provider:'unionpay',financialAccountId:'bank',sourceIdentity:'network-copy',sourceVersionOrdinal:1});const before=JSON.stringify(l),actual=require('./assetRegister').buildAssetRegister(l);
 assert.deepEqual(actual.accounts.find(a=>a.id==='transport'),register.accounts.find(a=>a.id==='transport'));const cash=actual.accounts.find(a=>a.id==='bank');assert.equal(cash.evidenceCount,register.accounts.find(a=>a.id==='bank').evidenceCount+1);assert(cash.channels.includes('unionpay'));assert.deepEqual(actual.products,register.products);assert.deepEqual(actual.conversions,register.conversions);assert.deepEqual(actual.proposals,register.proposals);assert.equal(JSON.stringify(l),before);
});

test('native date, debit, payee, raw amount and account identities constrain every confirmed order',()=>{
 for(const mutate of[l=>l.observations[1].rawFields['\u4ea4\u6613\u91d1\u989d']='-46.99',l=>l.observations[1].rawFields['\u8bb0\u8d26\u65e5\u671f']='2024-11-04',l=>l.observations[1].rawFields['\u9644\u8a00']='Other purpose',l=>l.observations[1].rawFields['\u5bf9\u65b9\u59d3\u540d']='Other',l=>l.observations[1].counterparty='Other',l=>l.observations[1].statementFlow.expenseMinor='4699',l=>l.observations[1].status='failed',l=>l.observations[1].direction='credit',l=>l.observations[1].kind='refund',l=>l.observations[1].currency='USD',l=>l.observations[1].paymentChannel='Other bank',l=>l.accounts[0].status='archived',l=>l.accounts[0].type='wallet',l=>l.accounts[1].status='archived',l=>l.accounts[1].currency='USD',l=>l.accounts[1].type='wallet',l=>l.accounts[1].provider='Other']){const l=fixture();mutate(l);assert(!findStoredValueTopUps(l.observations,l.accounts).has('discounted'));}
});

test('source versions, owner annotations and explicit link decisions prevent accidental policy overrides',()=>{
 for(const mutate of[l=>l.annotations.push({observationId:'discounted',revision:'1',patch:{category:'Keep'}}),l=>{l.observations.push({...structuredClone(l.observations[1]),id:'old',sourceVersionOrdinal:0});l.annotations.push({observationId:'old',revision:'1',patch:{category:'Keep'}});},l=>l.links.push({type:'distinct',observationIds:['discounted','other']}),l=>l.links.push({type:'group_distinct',observationIds:['discounted','other']}),l=>l.links.push({type:'duplicate',status:'deleted',observationIds:['discounted','other']}),l=>l.links.push({type:'transfer',observationIds:['discounted','other']})]){const l=fixture();mutate(l);const v=buildFinanceView(l);assert(!v.transactions.some(t=>t.storedValueTopUp?.sourceTransactionId==='discounted'));}
 const l=fixture();l.observations.push({...structuredClone(l.observations[1]),id:'latest',sourceVersionOrdinal:2});const v=buildFinanceView(l),t=v.transactions.find(t=>t.observationIds.includes('latest'));assert.equal(t.incomeMinor,'300');assert.deepEqual(t.balanceEffects,{bank:'-4700',transport:'5000'});assert.equal(v.transactions.length,2);
});

test('competing bank cash or later actual transport receipt prevents a second derived receiving leg',()=>{
 for(const target of[false,true]){const l=fixture(),p=l.observations[1],r={...structuredClone(p),id:'rival',sourceIdentity:'rival',sourceTransactionId:'rival',...(target?{financialAccountId:'transport',provider:'manual',direction:'credit',kind:'transfer',amountMinor:'5000',statementFlow:undefined,rawFields:{}}:{})};l.observations.push(r);l.annotations.push({observationId:r.id,revision:'1',patch:{category:'Keep'}});const plans=findStoredValueTopUps(l.observations,l.accounts,{annotatedIds:new Set(['rival'])});assert(!plans.has('discounted'));assert(!buildFinanceView(l).transactions.find(t=>t.id==='discounted')?.storedValueTopUp);}
});

test('stored value policy validation rejects ambiguous orders and invalid credited amounts',()=>{
 const p=fixture().accounts[0].storedValueTopUps;assert.deepEqual(validateStoredValueTopUps(p),p);
 for(const mutate of[x=>x.rules.push(structuredClone(x.rules[0])),x=>x.rules[1].creditedMinor='4699',x=>x.rules[0].cashPaidMinor=1,x=>x.rules[0].sourceDate='2024-02-30',x=>x.rules[0].sourceTransactionId='',x=>x.rules[0].confirmedAt='not a date',x=>x.rules[0].wildcard=true,x=>x.extra=true]){const bad=structuredClone(p);mutate(bad);assert.throws(()=>validateStoredValueTopUps(bad),/STORED_VALUE_TOP_UP_INVALID/);}
});

test('cloud stores and removes the exact order policy with revision and owner scoped target checks',async()=>{
 const l=fixture();let saved,missing=false,target=l.accounts[1];const q=async(sql,args)=>{if(sql.startsWith('SELECT revision'))return{rows:[{revision:'4'}]};if(sql.startsWith('UPDATE business.personal_finance_owners'))return{rows:[{revision:'5'}]};if(sql.startsWith('SELECT data FROM business.personal_finance_accounts')){assert.deepEqual(args.slice(0,2),['tenant','owner']);return{rows:missing?[]:[{data:args[2]==='bank'?l.accounts[0]:target}]};}if(sql.startsWith('INSERT INTO business.personal_finance_accounts'))saved=JSON.parse(args[3]);if(sql.startsWith('UPDATE business.personal_finance_accounts SET data='))saved=JSON.parse(args[3]);return{rows:[]};},repo=createPersonalFinanceRepository({query:q,transaction:async f=>f(q),parseBillFile:()=>({})}),input={tenantId:'tenant',actor:{accountId:'owner',roles:['teacher']},expectedRevision:'4',account:l.accounts[0]};
 await repo.createAccount(input);assert.deepEqual(saved.storedValueTopUps,l.accounts[0].storedValueTopUps);await repo.updateAccount({tenantId:'tenant',actor:input.actor,id:'bank',expectedRevision:'4',patch:{storedValueTopUps:null}});assert.equal(saved.storedValueTopUps,undefined);
 target={...target,currency:'USD'};await assert.rejects(repo.createAccount(input),/STORED_VALUE_TOP_UP_ACCOUNT_INVALID/);target=l.accounts[1];missing=true;await assert.rejects(repo.createAccount(input),/ACCOUNT_NOT_FOUND/);missing=false;await assert.rejects(repo.createAccount({...input,account:{...l.accounts[0],type:'wallet'}}),/INPUT_INVALID/);
});

test('transport cash payments remain expenses when the owner excludes stored value from balance tracking',()=>{
 const ledger=fixture();
 ledger.accounts[1].balanceTracking='expense_transit_topups';
 const view=buildFinanceView(ledger);
 assert.equal(view.currencyTotals.CNY.consumptionMinor,'4701');
 assert.equal(view.currencyTotals.CNY.incomeMinor,'0');
 assert.deepEqual(view.transactions.find(t=>t.id==='discounted').balanceEffects,{bank:'-4700'});
 const register=require('./assetRegister').buildAssetRegister(ledger);
 assert.deepEqual(register.accounts.map(a=>a.id),['bank']);
});
