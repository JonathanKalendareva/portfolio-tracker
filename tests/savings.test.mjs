// The savings rates on Net worth (shared/paychecks.js), on made-up paychecks and accounts.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as p from '../shared/paychecks.js';
import * as F from '../shared/finance.js';
import { preTaxRate } from '../shared/income.js';

test('paychecks, the split, the savings rates and a change of pay', () => {
  const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}`);
  const A=(account_id,name,type,subtype)=>({account_id,itemId:'i1',name,mask:null,type,subtype,balances:{current:1000,iso_currency_code:'USD'}});
  const ac=[A('c1','Checking One','depository','checking'),A('c2','Checking Two','depository','checking'),A('inv','Brokerage','investment','brokerage'),A('cc','Card','credit','credit card')];
  let n=0; const T=(date,name,amount,pr,d,a,m=null)=>({transaction_id:'q'+ ++n,account_id:a,date,name,merchant_name:m,original_description:name,amount,iso_currency_code:'USD',pending:false,personal_finance_category:{primary:pr,detailed:d,confidence_level:'HIGH'}});
  const add=(d,k)=>new Date(Date.parse(d)+k*864e5).toISOString().slice(0,10);
  // biweekly, 2000 net: 60% checking one, 25% checking two (a day later, filed as a plain deposit), 15% invested
  const pay=(d,net,seenInv=false)=>[T(d,'ZENCO DES:PAYROLL ID:123',-net*.6,'INCOME','INCOME_SALARY','c1','Zenco'),T(add(d,1),'ZENCO DIR DEP',-net*.25,'TRANSFER_IN','TRANSFER_IN_DEPOSIT','c2'),...(seenInv?[T(d,'Direct deposit Zenco payroll',-net*.15,'INCOME','INCOME_SALARY','inv')]:[])];
  const days=(from,k)=>Array.from({length:k},(_,i)=>add(from,14*i));
  const old=days('2026-09-04',5), neu=days('2026-11-13',3); // to Oct 30; Nov 13, Nov 27, Dec 11
  const tx=[...old.flatMap(d=>pay(d,2000)),...neu.flatMap(d=>pay(d,2100)),
   ...['09','10','11','12'].flatMap(m=>[T(`2026-${m}-03`,'Rent',1000,'RENT_AND_UTILITIES','RENT_AND_UTILITIES_RENT','c1'),T(`2026-${m}-20`,'To brokerage',300,'TRANSFER_OUT','TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS','c1'),T(`2026-${m}-05`,'Zelle from Sam',-40,'TRANSFER_IN','TRANSFER_IN_DEPOSIT','c2')])];
  const T0='2026-12-24', C=p.paychecksOf(tx,ac);
  assert.equal(C.length,8); C.slice(0,5).forEach(c=>near(c.seen,1700)); near(C[7].seen,1785);
  // own moves
  ac.forEach(a=>{a.institutionName=a.account_id==='inv'?'Fernhill Investments':'Made-up Bank'; a.itemId=a.account_id==='inv'?'i2':'i1';});
  const mv=[T('2026-11-10','Wire out',700,'TRANSFER_OUT','TRANSFER_OUT_WIRE','c1'),T('2026-11-11','Wire in',-700,'TRANSFER_IN','TRANSFER_IN_WIRE','c2'),
   T('2026-11-12','Zelle to me',210,'TRANSFER_OUT','TRANSFER_OUT_TRANSFER_OUT_FROM_APPS','c1'),T('2026-11-12','Zelle from me',-210,'TRANSFER_IN','TRANSFER_IN_TRANSFER_IN_FROM_APPS','c2'),
   T('2026-11-13','WIRE FERNHILL ACCT',1500,'TRANSFER_OUT','TRANSFER_OUT_WIRE','c1'),
   T('2026-11-14','CARD PMT',333,'LOAN_PAYMENTS','LOAN_PAYMENTS_OTHER_PAYMENT','c1'),T('2026-11-15','PAYMENT THANK YOU',-333,'LOAN_PAYMENTS','LOAN_PAYMENTS_OTHER_PAYMENT','cc'),
   T('2026-11-16','Zelle to Sam',55,'TRANSFER_OUT','TRANSFER_OUT_TRANSFER_OUT_FROM_APPS','c1'),T('2026-11-17','Dinner',210,'FOOD_AND_DRINK','FOOD_AND_DRINK_RESTAURANT','cc'),
   T('2026-11-18','Car loan',250,'LOAN_PAYMENTS','LOAN_PAYMENTS_CAR_PAYMENT','c1'),T('2026-11-19','ATM',80,'TRANSFER_OUT','TRANSFER_OUT_WITHDRAWAL','c1')];
  near(F.spending(mv,ac,'2026-11').spent,700+210+1500+333+55+210+250+80); near(F.spending(F.markOwnMoves(mv,ac),ac,'2026-11').spent,55+210+250+80);
  assert.equal(F.markOwnMoves(mv,ac).filter(t=>t.ownMove).length,7); assert.ok(!mv.some(t=>t.ownMove));
  // checking two's part filed as an account transfer, and a move from checking one the same day is not pay
  const odd=F.markOwnMoves([T('2026-11-13','ZENCO DES:PAYROLL INDN:SAM ROE CO ID:9',-1200,'INCOME','INCOME_SALARY','c1'),T('2026-11-13','ZENCO ACH CREDIT',-500,'TRANSFER_IN','TRANSFER_IN_ACCOUNT_TRANSFER','c2')],ac);
  near(p.paychecksOf(odd,ac)[0].seen,1700);
  const own=F.markOwnMoves([odd[0],T('2026-11-13','ROE TRANSFER',300,'TRANSFER_OUT','TRANSFER_OUT_ACCOUNT_TRANSFER','c1'),T('2026-11-13','ROE TRANSFER ZENCO',-300,'TRANSFER_IN','TRANSFER_IN_ACCOUNT_TRANSFER','c2'),T('2026-11-14','FROM ROE',-90,'TRANSFER_IN','TRANSFER_IN_ACCOUNT_TRANSFER','c2')],ac);
  near(p.paychecksOf(own,ac)[0].seen,1200);
  // ---- four ways: 401(k) 10% before pay, 40% c1 (pays the cards), 25% c2, 20% c3, 15% invested
  ac.push({...A('c3','Savings Three','depository','savings'),institutionName:'Made-up Bank',itemId:'i1'});
  const four=(d,net)=>[T(d,'ZENCO DES:PAYROLL',-net*.4,'INCOME','INCOME_SALARY','c1','Zenco'),T(d,'ZENCO DES:PAYROLL',-net*.25,'INCOME','INCOME_SALARY','c2'),T(add(d,1),'ZENCO DIR DEP',-net*.2,'TRANSFER_IN','TRANSFER_IN_DEPOSIT','c3')];
  const card=T('2026-12-01','Card payment',900,'LOAN_PAYMENTS','LOAN_PAYMENTS_CREDIT_CARD_PAYMENT','c1');
  const t4=[...days('2026-09-04',8).flatMap(d=>four(d,2000)),card];
  const N=(t)=>p.payNow(p.paychecksOf(t,ac),{today:T0}), G=(t,o={})=>p.guessSplit(N(t),{transactions:t,accounts:ac,today:T0,...o});
  const mine=[['c1',40,'spending'],['c2',25,'saved'],['c3',20,'saved'],['inv',15,'saved']].map(([accountId,percent,role])=>({accountId,percent,role}));
  const P=(t,split=mine)=>p.savingsRates({split,pays:N(t),income:80000,preTax:.1});
  let q=P(t4); near(q.paycheck,2000); near(q.share,.85); near(q.rate,.6); near(q.takeHome,52000); near(q.saved,31200); near(q.total,.1+31200/80000);
  // a deposit missed altogether changes nothing; nor does the invested part being seen
  near(P(t4.filter(t=>t.account_id!=='c3')).takeHome,52000);
  near(P([...t4,...days('2026-09-04',8).map(d=>T(d,'Zenco payroll',-300,'INCOME','INCOME_SALARY','inv'))]).takeHome,52000);
  // the guess, with and without what the old form asked
  let g=G(t4); near(g.reduce((a,r)=>a+r.percent,0),100); assert.equal(g.length,3);
  g=G(t4.filter(t=>t!==card)); assert.ok(g.every(r=>r.role===null)); assert.equal(p.savingsRates({split:g,pays:N(t4)}).rate,null);
  assert.deepEqual(p.guessSplit([],{accounts:ac,today:T0}),[]); near(p.savingsRates({split:mine,pays:[]}).rate,.6);
  assert.ok(p.addsUp([33.3,33.3,33.3].map(percent=>({percent})))&&!p.addsUp([{percent:99}])&&!p.addsUp([{percent:101}]));
  assert.ok(!p.takesPay({type:'investment',subtype:'401k'})&&p.takesPay({type:'investment',subtype:'brokerage'})&&!p.takesPay({type:'credit'}));
  // pace
  const at=(l)=>p.payPerYear(l.map(date=>({date})));
  assert.equal(at(['2026-09-15','2026-09-30','2026-10-15','2026-10-30','2026-11-13','2026-11-30','2026-12-15']),24); assert.equal(at(['2026-09-15','2026-09-30','2026-10-15']),24);
  assert.equal(at(['2026-10-01','2026-11-02','2026-12-01']),12); assert.equal(at(['2026-12-04','2026-12-11','2026-12-18']),52); assert.equal(at(['2026-12-04']),null);
  assert.equal(at(['2026-10-02','2026-10-16','2026-10-20','2026-10-30','2026-11-13','2026-11-27']),26);
  // a bonus as the newest is passed over; one paycheck alone gives a rate but no total
  near(P([...t4,...four('2026-12-18',9000)]).paycheck,2000);
  q=P([...four('2026-12-11',2000),card]); near(q.rate,.6); near(q.paycheck,2000); assert.equal(q.total,null);
  near(P([...days('2026-09-04',6).flatMap(d=>four(d,2000)),...days('2026-11-27',2).flatMap(d=>four(d,2200)),card]).paycheck,2200);
  const orbit=(l)=>l.map(d=>T(d,'ORBIT PAYROLL',-850,'INCOME','INCOME_SALARY','c2'));
  q=P([...t4,...orbit(['2026-10-01','2026-11-02','2026-12-01'])]); near(q.takeHome,(1700*26+850*12)/.85); assert.equal(q.paycheck,null);
  near(P([...t4,...orbit(['2026-07-03','2026-07-17','2026-07-31'])]).takeHome,52000);
  // ---- a new income typed in: estimated until the paychecks follow
  const LV=(t,o)=>p.payLevel(p.paychecksOf(t,ac),{today:T0,...o}), rates=(l,income)=>p.savingsRates({split:mine,pays:l.pays,income,preTax:.1});
  const was={income:80000,on:'2026-12-14'};
  let l=LV(t4,{income:80000,asOf:'2026-11-01'}); assert.ok(!l.estimated&&l.since==='2026-11-01');
  l=LV(t4,{income:100000,was}); assert.ok(l.estimated&&l.since===null); q=rates(l,100000); near(q.takeHome,65000); near(q.paycheck,2500); near(q.total,.1+31200/80000);
  l=LV(t4,{income:60000,was}); near(rates(l,60000).takeHome,39000); near(rates(l,60000).total,.1+31200/80000);
  near(LV(t4,{income:80000,was}).pays[0].seen,1700);                                    // back to the old one
  const upTo=(k,net,first='2026-09-04',m=8)=>[...days(first,m).flatMap(d=>four(d,2000)),...days('2026-12-25',k).flatMap(d=>four(d,net)),card];
  const lvAt=(t,today,o={})=>p.payLevel(p.paychecksOf(t,ac),{today,income:100000,was:{income:80000,on:'2026-12-24'},...o});
  l=lvAt(upTo(1,2400),'2026-12-30'); assert.ok(l.estimated); near(l.pays[0].seen,1700*1.25);         // one new paycheck: not sure yet
  l=lvAt(upTo(2,2400),'2027-01-13'); assert.ok(!l.estimated); near(l.pays[0].seen,2040); assert.equal(l.since,'2027-01-08'); // real ones, less than in step (tax)
  assert.equal(p.payChange(p.paychecksOf(upTo(2,2400),ac),l.since,'2027-01-13'),null);
  l=lvAt(upTo(4,2400),'2027-02-10'); assert.ok(!l.estimated); assert.equal(p.payChange(p.paychecksOf(upTo(4,2400),ac),l.since,'2027-02-10'),null);
  l=lvAt(upTo(2,2000),'2027-01-13'); assert.ok(l.estimated); l=lvAt(upTo(3,2000),'2027-01-27'); assert.ok(!l.estimated); near(l.pays[0].seen,1700); // no raise came
  assert.deepEqual(p.payLevel([],{income:1,was:{income:2,on:'2026-12-01'},today:T0}).pays,[]);
  // a raise after that one is still noticed
  const later=[...upTo(4,2400),...days('2027-02-19',3).flatMap(d=>four(d,2640))]; l=lvAt(later,'2027-03-24'); near(p.payChange(p.paychecksOf(later,ac),l.since,'2027-03-24'),1.1);
  tx.length=0; tx.push(...t4,...mv,T('2026-12-12','Mystery deposit',-120,'OTHER','OTHER_OTHER','c2'));

  const S2=p.paychecksOf([...pay('2026-12-11',2000,true)],ac); assert.equal(S2.length,1); near(S2[0].seen,2000);
  // raise
  near(p.payChange(C,'2026-11-01',T0),1.05); assert.equal(p.payChange(C,'2026-12-24',T0),null); assert.equal(p.payChange(C,'2026-10-01',T0),1.05);
  const D=(l)=>p.paychecksOf(l.flatMap(([d,x])=>pay(d,x)),ac,null);
  const o=[['2026-10-02',2000],['2026-10-16',2000]];
  assert.equal(p.payChange(D([...o,['2026-10-30',2100]]),'2026-10-20',T0),null);                     // one only
  assert.equal(p.payChange(D([...o,['2026-10-30',5000],['2026-11-13',2000]]),'2026-10-20',T0),null); // a bonus
  assert.equal(p.payChange(D([...o,['2026-10-30',2040],['2026-11-13',2040]]),'2026-10-20',T0),null); // 2%
  near(p.payChange(D([...o,['2026-10-30',1800],['2026-11-13',1800]]),'2026-10-20',T0),.9);
  near(p.payChange(D([['2026-10-02',2000],['2026-10-16',2200],['2026-10-30',2200],['2026-11-13',2200],['2026-11-27',2420],['2026-12-11',2420]]),'2026-10-20',T0),1.1);   // raise just before typing
  assert.equal(p.payChange(D([['2026-10-02',2000],['2026-10-16',2200],['2026-10-30',2200],['2026-11-13',2200]]),'2026-10-20',T0),null);
  // late second half, still missing
  const late=[...o.flatMap(([d,x])=>pay(d,x)),pay('2026-12-09',2000),pay('2026-12-23',2000)[0]].flat();
  assert.equal(p.payChange(p.paychecksOf(late,ac),'2026-10-20',T0),null); assert.equal(p.payNow(p.paychecksOf(late,ac),{today:T0})[0].date,'2026-12-09');
  // two employers the same day stay apart
  assert.equal(p.paychecksOf([T('2026-12-11','ZENCO PAYROLL',-10,'INCOME','INCOME_SALARY','c1'),T('2026-12-11','ORBIT PAYROLL',-20,'INCOME','INCOME_SALARY','c1')],ac).length,2);
});

test('the 401(k) as a part of pre-tax income', () => {
  assert.equal(preTaxRate({ income: 100000, contribution: 10, basis: 'percent' }), 0.1);
  assert.equal(preTaxRate({ income: 104000, contribution: 400, basis: 'biweekly' }), 0.1);
  assert.equal(preTaxRate({ income: null, contribution: 400, basis: 'biweekly' }), null);
  assert.equal(preTaxRate({ income: 100000, contribution: null, basis: 'percent' }), null);
});
