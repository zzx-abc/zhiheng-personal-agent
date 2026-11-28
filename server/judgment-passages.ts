// Labels are search hints. Only exact spans of the owner's words may be quoted.
const dimensions=[
 {kind:'rotation',label:'方向与标的选择 资金轮动 换仓',pattern:/轮动|换仓|想换|调仓|切换|换到|换成|换去|转到|轮到|资金进|涨的.{0,8}(别的|别人|其他)|方向.{0,10}(没错|看好|没变)|手里.{0,8}(不动|没动)|国产替代流动/},
 {kind:'basis',label:'最初关注 买入依据 量价观察',pattern:/放量|成交量.{0,5}(放大|变大)|开始观察|当初.{0,12}(看中|关注)|最初.{0,8}(理由|看中)/},
 {kind:'fundamental',label:'产业假设 业务兑现 经营证据',pattern:/国产替代|行业景气|订单|收入兑现|客户验收|扩产/},
 {kind:'horizon',label:'验证周期 计划改变 失效条件',pattern:/中线|长线|短线|证伪|失效条件|等.{0,5}(季报|财报)/},
 {kind:'momentum',label:'异动 追涨 犹豫',pattern:/想追|追高|突然拉|怕踏空|又怕|错过行情/}
];
export const motives=(s:string)=>dimensions.filter(d=>d.pattern.test(s));

const ownerIntent=/^我(?:最近|这段时间|接下来|以后|一直|目前|现在)?(?:特别|比较|最)?(?:想|希望|打算|在|会)?(?:持续|长期|继续|重点|进一步)?(?:跟踪|追踪|跟进|关注|观察|留意|关心)/;
const personalVerification=/^我(?:想|希望|还想|打算|准备|还在|一直在|仍在|在)(?:继续)?(?:核实|验证|弄清|搞清|等待|等)/;
const definition=/(?<!为)什么是|是什么(?:意思|概念|含义)?[啊呢吗？?。]?\s*$|什么(?:意思|含义|概念)|(?:指|代表)什么|(?:如何|怎么)(?:计算|定义|理解这个词)|(?:解释|科普)(?:一下)?(?:这个)?(?:词|名词|概念)|名词解释|怎么读|翻译/;
const completed=/^(?:据此|所以|此前|当时|后来)?(?:我|我们)?(?:今天|已经|已|刚才|刚|曾经|之前|当时|终于|后来|也|才)*(?:观察(?:到|过|了)|注意到|发现|看到|证实(?:过|了)|(?:跟踪|核实|确认|验证)(?:过|了|完毕|完成)|已经(?:核实|确认|验证)|(?:弄|搞)清(?:楚)?了)/;

/** One known fact or a request for a definition is not a standing factual question. */
export function hasOpenVerificationIntent(sentence:string):boolean{
 if(definition.test(sentence))return false;
 return sentence.split(/[，,；;]/u).some(part=>{
  const clause=part.trim();
  if(/^(?:那|所以|接下来)?(?:我|我现在)?(?:应该|该)?(?:怎么办|怎么做|怎么操作|要不要换仓|要不要卖)[好呢吗？?。]*$/.test(clause))return false;
  if(!clause||completed.test(clause))return false;
  return ownerIntent.test(clause)||/[？?]|是否|有没有|能否|还没(?:弄|搞)清|(?:我|想|要|需|帮我|继续|还在|正在).{0,5}(?:等|核实|跟踪|验证|观察|确认|弄清|搞清)|(?:有待|等待|待)(?:核实|验证|确认)/.test(clause);
 });
}

/** Return a verbatim span for a concern explicitly owned by the speaker. */
export function openInvestmentQuestion(text:string):string|null{
 if(/^\s*(?:转发|摘录|引用|群聊记录|假设|举例|模拟|(?:我(?:的)?(?:朋友|同事|同学)|朋友|同事|作者|分析师|他|她|群里)(?:刚刚?|刚才|曾经)?(?:说|问|写道|提到|发来))/.test(text))return null;
 const indicator=/订单|签单|合同|需求|景气|交付|交货|出货|销量|产能|开工|库存|收入|营收|毛利|利润|成本|现金流|回款|验收|业绩|指引|供给|扩产|量产/;
 for(const sentence of text.match(/[^。！？!?；;\n]+[。！？!?；;]?/g)||[]){
  const quote=sentence.trim();
  if(!(ownerIntent.test(quote)||personalVerification.test(quote))||quote.length<8||quote.length>500||!indicator.test(quote)||!hasOpenVerificationIntent(quote))continue;
  const main=quote.split(/[，,（(]/,1)[0];
  if(/现价|报价|今天.{0,5}(?:价格|股价|涨幅)/.test(main)&&!indicator.test(main))continue;
  if(/[“”「」"]|(?:朋友|同事|作者|分析师|他|她)(?:说|认为)|(?:如果|假如|假设|举例)|(?:朋友|同事)的(?:情况|想法|问题)/.test(quote))continue;
  return quote;
 }
 return null;
}
export function judgmentPassages(text:string){
 if(/^(请核实|帮我查|请查询|转发|群里说|摘录)/.test(text.trim())||!/(?:我|当时|本来|原先|出来的资金|持有的原因)/.test(text))return [];
 const spans=(text.match(/[^。！？!?；\n]+[！？!?]?/g)||[])
  .filter(sentence=>!/[？?]$/.test(sentence)&&!/^\s*(如果|假设|假如|要是|听说|作者认为)/.test(sentence));
 return spans.flatMap(sentence=>{
  // Keep short adjacent clauses together, while allowing two different reasons in one paragraph.
  const parts=sentence.split(/(?<=[，,])(?=原因|后来|后面|但|可|我又|出来的资金|我把|于是)/);
  return parts.map(p=>p.trim().replace(/[，,]$/,'')).filter(p=>p.length>=6&&p.length<=500&&!/[“「]|他说|作者认为/.test(p))
   .map(quote=>({quote,dimensions:motives(quote)})).filter(x=>x.dimensions.length);
 });
}
export function wantsJudgment(text:string){
 if(/会计口径|会计准则|什么意思|名词解释|怎么计算|如何计算|翻译/.test(text)&&!/我当时|我之前/.test(text))return false;
 return /该不该换|要不要换|考虑换|该换吗|有必要换|要不要追|要不要卖|有点动摇|逻辑.{0,6}(变了|还在吗|还成立)|我当时|我之前|为什么.{0,4}关注|原来.{0,6}理由|当初.{0,8}(看中|关注|为什么)|又想|想换|想追|有点犹豫|涨的.{0,8}(别人|别的|其他)|手里.{0,8}(没动|不动)|我.{0,15}(换仓|换到|切换|调仓|踏空|要不要换)|方向.{0,8}(没错|还看好|没变|看好)/.test(text);
}
