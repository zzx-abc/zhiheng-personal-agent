import test from 'node:test';
import assert from 'node:assert/strict';
import {periodicBrief} from '../server/observation/periodic-brief';
import {analyzeThemes} from '../server/observation/theme-engine';
import {observationConfigSchema} from '../server/observation/types';
import {fixture} from './fixtures/radar-frame';
import seeds from '../server/observation/theme-seeds.json';
const config=()=>observationConfigSchema.parse({observationMode:'theme_watch',frequencyMinutes:30,themes:seeds.map(t=>({id:t.id,version:1}))});
test('periodic group brief names the incomplete object and affected comparison without including private plans',()=>{
 const f=fixture(),c=config();
 delete f.points.sh688836;
 const r=analyzeThemes(f,c);
 const s=r.themes.flatMap(t=>t.stocks).find(s=>s.symbol==='sh688836')!;

 r.baseline=false;
 const summary=periodicBrief(r);
 assert.ok(summary.includes(r.unique.valid+'/'+r.unique.configured));
 assert.ok(summary.includes(s.name+'的历史比较待核验'));
 assert.ok(summary.includes(s.name+'的最新报价待核验'));
 assert.ok(summary.includes(r.themes.find(t=>t.stocks.includes(s))!.name+'的组合强弱暂缓比较'));
 assert.match(summary,/没有新增条件变化/);
 assert.doesNotMatch(summary,/仓位|我当时|入场规则|机会优先|量能未验证/);
 assert.ok(summary.length<230);
});
test('periodic changes come only from enabled events and rank actual risk transitions before strengthening',()=>{
 const c=config(),r=analyzeThemes(fixture(),c);
 const event={id:'synthetic-1',objectId:'sample',themeIds:[r.themes[0].id],names:['样例甲'],kind:'strengthening',phase:r.phase,episode:2,change:'观察中 → 连续满足观察条件',evidence:[],next:'',notify:true};
 r.baseline=false;
 r.events=[event,{...event,id:'synthetic-2',names:['样例乙'],kind:'risk',change:'原增强条件连续失效'},{...event,id:'synthetic-3',names:['静默对象'],notify:false}];
 const result=periodicBrief(r);
 assert.match(result,/本轮新增 2 项变化/);
 assert.ok(result.indexOf('样例乙')>=0&&result.indexOf('样例乙')<result.indexOf('样例甲'));
 assert.match(result,/原增强条件连续失效/);
 assert.doesNotMatch(result,/静默对象|没有新增条件变化/);
});
