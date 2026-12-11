// node tests/test_mini_dates.cjs : 실제 미니 화면의 날짜/색상 계산을 검사한다.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const node = () => ({append(){},replaceChildren(){},setAttribute(){},style:{setProperty(){}},disabled:false,textContent:''});
const storage = new Map();
const elements = new Map();
const element = key => {if(!elements.has(key))elements.set(key,node());return elements.get(key);};
const context = {document:{querySelectorAll:()=>[],querySelector:element,createElement:()=>node(),documentElement:{dataset:{}}},
  localStorage:{getItem:key=>storage.get(key) ?? null},window:{},addEventListener(){},
  setInterval(){},setTimeout(){},clearTimeout(){},console,Date};
vm.createContext(context);
vm.runInContext(fs.readFileSync('app/static/mini.js','utf8'),context);
const occurs=(event,day)=>context.occurs(event,day);
assert(occurs({allDay:true,start:'2026-12-08',end:'2026-12-10'},'2026-12-09'));
assert(!occurs({allDay:true,start:'2026-12-08',end:'2026-12-10'},'2026-12-10'));
assert(occurs({start:'2026-12-08T23:30:00',end:'2026-12-09T00:30:00'},'2026-12-09'));
assert(!occurs({start:'2026-12-08T23:00:00',end:'2026-12-09T00:00:00'},'2026-12-09'));
assert(occurs({start:'2026-12-08T00:00:00',end:'2026-12-08T00:00:00'},'2026-12-08'));
storage.set('calColors',JSON.stringify({'google|work':'#111111'}));
assert.equal(context.colorOf({source:'google',calendarId:'work',eventColor:'#dc2127'}),'#dc2127');
assert.equal(context.colorOf({source:'google',calendarId:'work',color:'#222222'}),'#111111');
assert.equal(context.colorOf({source:'naver',category:'22'}),'#4058b5');
storage.set('catSettings',JSON.stringify({'22':{color:'#123456'}}));
assert.equal(context.colorOf({source:'naver',category:'22'}),'#123456');
console.log('Mini calendar: 9 date/color checks passed');

const themeValues = {'--page':'#fbf1ef','--text':'#1f1b16','--muted':'#7b7266','--line':'rgba(31,27,22,0.09)','--accent':'#c07b7b','--raised':'#eee0de'};
const applied = {};
context.document.documentElement.style = {setProperty:(k,v)=>applied[k]=v};
context.window.parent = {document:{documentElement:{}},getComputedStyle:()=>({getPropertyValue:k=>themeValues[k],colorScheme:'light'})};
context.theme();
assert.equal(applied['--bg'],themeValues['--page']);
assert.equal(applied['--accent'],themeValues['--accent']);
themeValues['--page']='#191515';
themeValues['--text']='#efe9de';
context.theme();
assert.equal(applied['--bg'],'#191515');
assert.equal(applied['--text'],'#efe9de');
console.log('Mini theme: parent background/accent and theme changes passed');

(async()=>{
  const changes=[];
  context.window.parent.pywebview={api:{mini_agenda:async on=>changes.push(on)}};
  await context.selectDay('2026-12-08');
  assert.equal(vm.runInContext('agendaOpen',context),true);
  await context.selectDay('2026-12-09');
  assert.equal(vm.runInContext('agendaOpen',context),true);
  assert.deepEqual(changes,[true]);
  await context.selectDay('2026-12-09');             // 같은 날짜: 더블클릭인지 잠깐 기다린다 (아직 열림)
  assert.equal(vm.runInContext('agendaOpen',context),true);
  await context.selectDay('2026-12-09', true);       // 기다린 뒤 접기
  assert.equal(vm.runInContext('agendaOpen',context),false);
  assert.deepEqual(changes,[true,false]);
  console.log('Mini agenda: first click opens, different day stays open, repeated day closes');
  context.fetch=async()=>({ok:true,json:async()=>({events:[],errors:[]})});
  await context.load();
  assert.equal(element('#sync-warning').hidden,true);
  context.fetch=async()=>{throw Error('offline');};
  await context.load();
  assert.equal(element('#sync-warning').hidden,false);
  assert.equal(element('#sync-warning').disabled,false);
  context.fetch=async()=>({ok:true,json:async()=>({events:[],errors:['Google sync failed']})});
  await context.load();
  assert.equal(element('#sync-warning').hidden,false);
  let retried='';
  context.fetch=async url=>{retried=url;return {ok:true,json:async()=>({events:[],errors:[]})};};
  await element('#sync-warning').onclick();
  assert(retried.includes('fresh=1'));
  assert.equal(element('#sync-warning').hidden,true);
  assert.equal(element('#sync-warning').disabled,false);
  console.log('Mini sync: hidden on success, warning on offline/partial failure, click retries fresh and clears warning');
})().catch(e=>{console.error(e);process.exitCode=1;});
