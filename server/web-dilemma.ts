import {investmentDilemmaGuidance} from './decision-guidance';
import {wantsJudgment} from './judgment-passages';

/** A current decision, distinct from a general definition or a retrospective. */
export function currentDilemma(text:string){
 if(/(?:什么意思|名词解释|翻译|假设.{0,6}有人|别人问|朋友问|仅记录|只做记录|只记一下|换(?:部|台)?(?:手机|电脑|工作)|追(?:剧|星))/.test(text))return false;
 const change=/(?:要不要|该不该|是否该|想|犹豫.{0,4}要不要)(?:把[^。！？\n]{1,30})?(?:换|追|调仓|卖)|该换吗|有必要换|考虑(?:换|调仓)|手里.{0,8}(?:没动|不动)|涨的.{0,8}(?:别人|别的|其他)/;
 return change.test(text)&&(wantsJudgment(text)||/(?:要不要|该不该|是否该)把/.test(text));
}

export function dilemmaInstructions(text:string){
 return currentDilemma(text)?investmentDilemmaGuidance+'\n':'';
}

export function declinesDilemmaPrices(text:string){
 const decline='(?:不用|不需要|别|无需|先不|暂不|不要)(?:(?:你|帮我|再|另外|现在|去|主动|马上|额外)){0,3}';
 const price='(?:行情|价格|现价|股价|涨跌|涨幅|走势|报价)';
 return new RegExp(decline+'(?:联网|(?:查(?:询|看|一下)?|核实|核对|看|取)(?:两只的|它们的|新的|最新的?)?(?:'+price+'|(?=[，。！？；,!?]|$)))').test(text)||
  /只(?:想|要)?(?:先)?(?:聊|分析|讨论)(?:一下)?逻辑/.test(text);
}

const decision=/想换|考虑换|要.{0,3}换|该.{0,3}换|想追|要不要追|想卖|要不要卖|换仓|换到|换成|调仓|有点犹豫|有点动摇|怕踏空|要不要切|逻辑.{0,6}(还在|还成立|变了)|手里.{0,8}(没动|不动)/;
const past=/\d{4}\s*[-年/.]\s*\d{1,2}|\d{1,2}\s*月\s*\d{1,2}|(?:上|这)?(?:礼拜|星期|周)[一二三四五六日天]|那天|那时|彼时|那次|当年|历史|昨天|昨晚|上周|去年|上个月|当时|上次|此前|当初|之前|原来|复盘|过去|前天|曾经|后悔/;
const present=/现在|此刻|眼下|今天|这会儿|刚刚|眼看|此时|这次|眼前/;
const hypothetical=/如果|假如|假设|要是|举例|模拟|例如|假想|纯属设想/;
const future=/明天|明日|下周|到时候|以后/;

export function currentDecisionScope(input:string){
 // Quoted and attributed speech may supply context, but cannot authorize a lookup.
 const text=input.replace(/“[^”]*(?:”|$)|「[^」]*(?:」|$)|"[^"]*(?:"|$)/g,'');
 if(declinesDilemmaPrices(text)||/(?:不想|不希望|不必|不愿意).{0,6}(?:联网|查行情|查询行情)|(?:仅|只)(?:想|做|是|需|需要)?(?:回顾|复盘|举例|假设)|(?:请|帮我)(?:先|来)?复盘|(?:只是|其实是)(?:个|一个)?(?:例子|假设|反事实)/.test(text))return '';
 let frame:'actual'|'history'|'conditional'|'future'='actual';
 let newSentence=true,hasDecision=false;
 const active:string[]=[];
 for(const clause of text.match(/[^，,。；;！!？?\n]+[，,。；;！!？?\n]*/g)||[]){
  const isNewSentence=newSentence;
  newSentence=/[。；;！!？?\n]/.test(clause);
  if(hypothetical.test(clause)||/他说|她说|作者认为|群里说|朋友说/.test(clause))frame='conditional';
  else if(past.test(clause))frame='history';
  else if(future.test(clause))frame='future';
  else if(present.test(clause)&&(frame!=='conditional'||isNewSentence||/但|可是|然而|实际上|事实上/.test(clause)))frame='actual';
  if(frame!=='actual')continue;
  active.push(clause);
  if(decision.test(clause)&&!/(?:并不|并没|没(?:有)?|不)(?:想换|考虑换|想追|想卖|想调仓)/.test(clause))hasDecision=true;
 }
 return hasDecision?active.join(''):'';
}

/** A date/condition or an earlier episode never authorizes substituting the latest quote. */
export function webDilemmaQuoteScope(text:string){
 const active=currentDecisionScope(text);
 if(!active)return '';
 const ambiguous=past.test(text)||hypothetical.test(text)||future.test(text)||/[“「"]/.test(text);
 if(ambiguous){
  const currentPrice=/现在|此刻|眼下|今天|这会儿|刚刚|这次|眼前|现价|最新(?:价|报价|行情)/.test(active);
  const asksToCheck=/查|核实|核对|对比|比一比|比较|帮我看看|看一下|请看/.test(active);
  if(!currentPrice||!asksToCheck)return '';
 }
 return active;
}
export function requestedDilemmaPrices(text:string){
 if(!currentDilemma(text))return false;
 const active=webDilemmaQuoteScope(text);
 if(!active)return false;
 const price='(?:行情|股价|现价|涨幅|跌幅|涨跌|报价|走势|是否翻红|相对强弱)';
 const check='(?:查(?:查|一下|下|看)?|核实|核对|比较|对比|比一比|帮我看(?:看)?|看一下)';
 return new RegExp(check+'[^。！？\n]{0,30}'+price+'|'+price+'[^。！？\n]{0,10}'+check).test(active);
}
