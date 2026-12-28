// The budget on Spending (shared/budget.js), on made-up accounts: cycles, what is owed, payments on
// their way, subscriptions still to come, the second budget, and that the figures add up.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as B from '../shared/budget.js';

test('every figure of the budget box', () => {
  const eq=(a,b,m)=>assert.deepEqual(a,b,m);
  const O=b=>Math.round(b.cards.reduce((s,c)=>s+c.owed,0)*100)/100;
  const today='2026-12-27';
  const A=(id,type,current,o={})=>({account_id:id,itemId:'i',name:id,institutionName:o.inst||'Made-up Bank',type,subtype:'',balances:{current,available:o.available??null,limit:o.limit??null,iso_currency_code:'USD'}});
  let n=0; const T=(a,date,name,amount,o={})=>({transaction_id:'t'+ ++n,account_id:a,date,name,amount,pending:false,iso_currency_code:'USD',personal_finance_category:{primary:o.p||'GENERAL_MERCHANDISE',detailed:o.d||'GENERAL_MERCHANDISE_OTHER'},...o.x});
  const PAY={p:'LOAN_PAYMENTS',d:'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'}, P=(x={})=>({x:{pending:true,...x}});
  const S=(id,name,amount,next,cadence='monthly')=>({id,name,amount,next,cadence,kind:'subscription'});
  const L=(id,o)=>({account_id:id,last_statement_balance:o.s??null,last_statement_issue_date:o.on??null,next_payment_due_date:o.due??null,last_payment_amount:o.lp??null,last_payment_date:o.lpd??null});
  const run=(accounts,transactions,credit,list=[],set={},pays=[],t=today)=>B.budgetsOf({accounts,transactions,liabilities:{credit}},{payer:'chk',card:'m',day:null,...set},{list,pays,today:t})[0];
  // cycles
  eq(B.cycleOf({statementDate:'2026-12-12',today}),{start:'2026-12-13',end:'2027-01-12',from:'bank'});
  eq(B.cycleOf({statementDate:'2026-10-12',today}).end,'2027-01-12'); // stale date
  eq(B.cycleOf({statementDate:'2026-11-27',today}).end,today); eq(B.cycleOf({statementDate:today,today}).start,'2026-12-28');
  eq(B.cycleOf({day:31,today:'2027-02-10'}),{start:'2027-02-01',end:'2027-02-28',from:'typed'}); eq(B.cycleOf({today}),null);
  // unpaid statement 400 + 150 posted + 50 pending (not in balance)
  const base=(cur,o={})=>[A('chk','depository',3000,{available:3000}),A('m','credit',cur,{limit:5000,...o}),A('b','credit',200)];
  const tx=()=>[T('m','2026-12-15','Shop',120),T('m','2026-12-20','Netflix.com',20),T('m','2026-12-20','Cafe refund',10),T('m','2026-12-26','Lunch',50,P())];
  const bill=[L('m',{s:400,on:'2026-12-12',due:'2027-01-07'})];
  const subs=[S('n','Netflix',20,'2026-11-20'),S('g','Gymco',40,'2026-12-30'),S('w','Weeklybox',10,'2026-12-01','weekly'),S('y','Later',99,'2027-03-01','yearly'),S('s','Spotify',11,'2026-12-25')];
  let r=run(base(550),tx(),bill,subs);
  eq(O(r),800); eq(r.cards[0].counted,false); eq(r.spent+r.charged,200); eq(r.cards[0].unpaid,400); eq(r.cards[0].covered,true);
  eq(r.upcoming.map(x=>[x.id,x.on,x.late]),[['w','2026-12-22',true],['s','2026-12-25',true],['w','2026-12-29',false],['g','2026-12-30',false],['w','2027-01-05',false],['w','2027-01-12',false]]);
  eq(r.subs,91); eq(r.left,3000-800-91); eq(r.days,17);
  // balance already has pending: same answer
  r=run(base(600),tx(),bill,subs); eq(r.cards[0].counted,true); eq(O(r),800);
  // no statement data: day typed; pending added by default
  r=run(base(550),tx(),[],subs,{day:12}); eq(r.cycle.from,'typed'); eq(O(r),800); eq(run(base(550),tx(),[],subs).missing,'day');
  // subscription goes pending: moves from to-come to owed, left unchanged
  const before=run(base(550),tx(),bill,subs).left, after=run(base(550),[...tx(),T('m','2026-12-27','GYMCO',40,P())],bill,subs); eq(after.left,before); eq(O(after),840); assert(!after.upcoming.some(x=>x.id==='g'));
  // pending and its posted row both present: once
  r=run(base(550),[...tx(),T('m','2026-12-14','Dup',5,P({transaction_id:'pp'})),T('m','2026-12-15','Dup',5,{x:{pending_transaction_id:'pp'}})],[],[],{day:12}); eq(O(r),800);
  // payment left checking, not on card; then the other way; then both
  const names=(a)=>a.map(x=>x.account_id==='m'?{...x,institutionName:'Fernhill'}:x);
  r=run([A('chk','depository',2600,{available:2600}),...base(550).slice(1)],[...tx(),T('chk','2026-12-26','Card autopay',400,PAY)],bill,subs); eq(O(r),400); eq(r.left,before); eq(r.cards[0].unpaid,0);
  r=run(base(150),[...tx(),T('m','2026-12-26','Payment thank you',-400,PAY)],bill,subs); eq(r.coming,400); eq(r.left,before);
  r=run([A('chk','depository',2600),...base(150).slice(1)],[...tx(),T('m','2026-12-26','Payment thank you',-400,PAY),T('chk','2026-12-27','Card autopay',400,PAY)],bill,subs); eq(r.coming,0); eq(r.left,before);
  // a pending payment the balance does not show yet, with available equal to current
  r=run(base(550),[...tx(),T('chk','2026-12-27','Card autopay',400,{...PAY,...P()})],bill,subs); eq(O(r),800); eq(r.left,before);
  // ... and with no available figure: taken off both
  r=run([A('chk','depository',3000),...base(550).slice(1)],[...tx(),T('chk','2026-12-27','Card autopay',400,{...PAY,...P()})],bill,subs); eq(r.money,2600); eq(r.left,before);
  // a payment to a card that is not connected leaves the others alone
  r=run([A('chk','depository',2900),...base(550).slice(1)],[...tx(),T('chk','2026-12-26','OTHERCARD PMT',100,PAY)],bill,subs); eq(O(r),800);
  // a card in credit does not lower the rest; balance unknown is skipped
  r=run([...base(550),A('c','credit',-70),A('z','credit',null)],tx(),bill); eq(O(r),800); eq(r.skipped.length,1);
  // short: money runs out by due date order
  r=run([A('chk','depository',450),A('m','credit',400),A('b','credit',200)],[],[L('m',{s:400,on:'2026-12-12',due:'2027-01-07'}),L('b',{s:200,on:'2026-12-02',due:'2026-12-29'})]); eq(r.cards.map(c=>c.covered),[false,true]); eq(r.left,-150);
  // paydays
  eq(B.paydaysBefore([{date:'2026-12-18',perYear:26,parts:[{accountId:'chk',amount:900}]}],'chk',today,'2027-01-15').map(x=>x.on),['2027-01-01','2027-01-15']);
  eq(B.paydaysBefore([{date:'2026-12-15',perYear:24,parts:[{accountId:'chk',amount:900}]}],'chk',today,'2027-01-20').map(x=>x.on),['2026-12-30','2027-01-15']);
  eq(B.paydaysBefore([{date:'2026-12-15',perYear:12,parts:[{accountId:'sav',amount:900}]}],'chk',today,'2027-01-20'),[]);
  // ---- the additional pair
  const two=(accounts,transactions,credit,list=[],ex={})=>B.budgetsOf({accounts,transactions,liabilities:{credit}},{payer:'chk',card:'m',day:null,extra:{payer:'acc2',card:'x',day:null,...ex}},{list,pays:[],today});
  const ac2=(x,m2,o={})=>[...base(550),A('acc2','depository',m2,{available:m2}),A('x','credit',x,o)];
  const bx=[...bill,L('x',{s:100,on:'2026-12-20',due:'2027-01-14'})];
  const tx2=()=>[...tx(),T('x','2026-12-22','Vet',60),T('x','2026-12-26','Petshop',15,P()),T('x','2026-11-28','Petbox',25),T('m','2026-11-05','Both club',9),T('x','2026-12-05','Both club',9)];
  const s2=[...subs,S('p','Petbox',25,'2026-12-28'),S('bc','Both club',9,'2027-01-05')];
  let [a,b]=two(ac2(160,1000),tx2(),bx,s2);
  const solo=run(base(550),tx2().filter(t=>t.account_id!=='x'),bill,s2.filter(x=>x.id!=='p'));
  eq(O(a),800); eq(a.spent+a.charged,200); eq(a.cards.map(c=>c.id),['m','b']); assert(!a.upcoming.some(x=>x.id==='p')); assert(a.upcoming.some(x=>x.id==='bc')); eq(a.left,solo.left);
  eq(b.cycle,{start:'2026-12-21',end:'2027-01-20',from:'bank'}); eq(O(b),175); eq(b.spent+b.charged,75); eq(b.upcoming.map(x=>x.id),['p']); eq(b.left,1000-175-25); eq(b.cards[0].covered,true); eq(b.extra,true);
  // no extra: the additional card is one of the main ones, one budget
  const one=B.budgetsOf({accounts:ac2(160,1000),transactions:tx2(),liabilities:{credit:bx}},{payer:'chk',card:'m',day:null,extra:null},{list:s2,today}); eq(one.length,1); eq(O(one[0]),975);
  // 100 paid from the additional account, not on the card yet, with a name that says nothing: its card, not another of 200
  const ba=a.left,bb=b.left;
  [a,b]=two(ac2(160,900),[...tx2(),T('acc2','2026-12-26','ONLINE PMT',100,PAY)],bx,s2); eq(b.left,bb); eq(O(b),75); eq(b.cards[0].unpaid,0); eq(a.left,ba);
  // an odd amount too
  [a,b]=two(ac2(160,970),[...tx2(),T('acc2','2026-12-26','ONLINE PMT',30,PAY)],bx,s2); eq(b.left,bb); eq(a.left,ba);
  // on the card, not gone from its account: spoken for there, not in the main account
  [a,b]=two(ac2(60,1000),[...tx2(),T('x','2026-12-26','Payment thank you',-100,PAY)],bx,s2); eq(b.coming,100); eq(b.left,bb); eq(a.coming,0); eq(a.left,ba);
  // both sides, and the same amount paid on the main card the same day
  [a,b]=two([A('chk','depository',2900,{available:2900}),A('m','credit',450),A('b','credit',200),A('acc2','depository',900,{available:900}),A('x','credit',60)],[...tx2(),T('acc2','2026-12-26','PMT',100,PAY),T('x','2026-12-26','Payment thank you',-100,PAY),T('chk','2026-12-26','PMT',100,PAY),T('m','2026-12-26','Payment thank you',-100,PAY)],bx,s2); eq(b.left,bb); eq(a.left,ba); eq([a.coming,b.coming],[0,0]);
  // no statement date, day typed; short; gone
  [a,b]=two(ac2(160,50),tx2(),bill,s2); eq(b,{missing:'day',extra:true}); eq(O(a),800);
  [a,b]=two(ac2(160,50),tx2(),bx,s2,{day:9}); eq(b.left,-150); eq(b.cards[0].covered,false);
  [a,b]=two(ac2(160,50),tx2(),bill,s2,{day:9}); eq(b.cycle.end,'2027-01-09');
  [a,b]=two(ac2(160,50),tx2(),bx,s2,{payer:'gone'}); eq(b.missing,'payer');
  // ---- flexible
  const c=v=>Math.round(v*100), chk=(b)=>{ eq(c(b.flex),c(b.spent+b.left)); eq(c(b.money-b.before-b.charged-b.subs),c(b.flex)); eq(c(b.before),c(b.coming+O(b)-b.spent-b.charged)); };
  let z=run(base(550),tx(),bill,subs); chk(z); eq([z.charged,z.spent,z.before],[20,180,600]); eq(z.flex,3000-600-20-91);
  z=run([A('chk','depository',300),...base(550).slice(1)],tx(),bill,subs); chk(z); assert(z.left<0&&z.flex<0);
  z=run([A('chk','depository',650),A('m','credit',550)],tx(),bill,subs); chk(z); assert(z.left<0&&z.flex>0);
  z=run([A('chk','depository',3000),A('m','credit',50)],[...tx(),T('m','2026-12-26','Payment thank you',-500,PAY),T('chk','2026-12-26','PMT',500,PAY)],bill,subs); chk(z); eq(z.before,-100);
  [a,b]=two(ac2(160,1000),tx2(),bx,s2); chk(a); chk(b); eq([b.charged,b.spent,b.before,b.flex],[0,75,100,875]);
});

// Every day of 26 months for each closing day: the cycle must be the real one.
const iso = (t) => new Date(t).toISOString().slice(0, 10), DAY = 86400_000;
const closes = (day) => Array.from({ length: 33 }, (_, i) => iso(Date.UTC(2026, i - 3, Math.min(day, new Date(Date.UTC(2026, i - 2, 0)).getUTCDate()))));
function wrongDays(day, set) {
  let wrong = 0;
  for (let t = Date.UTC(2026, 0, 5); t < Date.UTC(2028, 2, 5); t += DAY) {
    const today = iso(t), last = closes(day).filter((c) => c < today).at(-1), next = closes(day).find((c) => c >= today);
    const c = B.cycleOf({ statementDate: last, today, ...set });
    if (c.end !== next || c.start !== iso(Date.parse(last) + DAY)) wrong++;
  }
  return wrong;
}
test('a card closing on the 1st to the 28th needs nothing typed in', () => {
  for (let day = 1; day <= 28; day++) assert.equal(wrongDays(day, {}), 0, `closing on the ${day}`);
});
test('a card closing on the 29th, 30th or 31st is right once that day is typed in', () => {
  for (const day of [29, 30, 31]) assert.equal(wrongDays(day, { day }), 0, `closing on the ${day}`);
});
test('a typed day that does not fit the bank\'s own statement date is left out', () => {
  assert.deepEqual(B.cycleOf({ statementDate: '2026-12-12', day: 5, today: '2026-12-27' }), { start: '2026-12-13', end: '2027-01-12', from: 'bank' });
  assert.equal(B.cycleOf({ statementDate: '2026-11-30', day: 29, today: '2026-12-27' }).end, '2026-12-30');
});

// a purchase from a company there is also a subscription with
const buy = (date, amount, name = 'Fernflix') => ({ transaction_id: `${date}:${amount}:${name}`, account_id: 'm', date, name, amount, iso_currency_code: 'USD' });
const sub = (o = {}) => ({ id: 's', name: 'Fernflix', amount: 10, cadence: 'monthly', next: '2026-12-05', kind: 'subscription', ...o });
test('another purchase at the same company does not use up the subscription still to come', () => {
  const due = (rows) => B.stillToCome([sub()], rows, '2026-12-29', '2027-01-12').map((x) => x.on);
  assert.deepEqual(due([buy('2026-12-05', 10)]), ['2027-01-05']);
  assert.deepEqual(due([buy('2026-12-05', 10), buy('2026-12-28', 9)]), ['2027-01-05']);
});
