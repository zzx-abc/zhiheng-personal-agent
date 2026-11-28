import {createHash} from 'node:crypto';
import {db,exec,one} from '../db';
import {checkByRun,type Check} from '../feishu/radar-checks';
import {permitted,type Scope} from '../feishu/unified-store';
import type {Rules} from './rules';
import {personalInputValid} from './personal-input';

db.exec(`CREATE TABLE IF NOT EXISTS personal_watch_proposals(
 watch_id TEXT PRIMARY KEY REFERENCES personal_watches(id) ON DELETE CASCADE,
 run_id TEXT NOT NULL UNIQUE,check_id TEXT NOT NULL,check_digest TEXT NOT NULL,
 body TEXT NOT NULL);
 CREATE TRIGGER IF NOT EXISTS withdrawn_market_proposal BEFORE DELETE ON personal_watch_proposals BEGIN
 UPDATE runs SET result=NULL,status='stale',error='草案及原始依据已删除。'
 WHERE (id=OLD.run_id OR json_extract(result,'$.feishu.marketProposal')=OLD.watch_id) AND result IS NOT NULL;
 END;
 CREATE TRIGGER IF NOT EXISTS clear_personal_strategy_source AFTER DELETE ON records BEGIN
 UPDATE runs SET status='stale',result=NULL,error='个人草案的依据已删除。' WHERE id IN (
 SELECT run_id FROM personal_watch_proposals WHERE json_extract(body,'$.sources[0].recordId')=OLD.id)
 OR json_extract(result,'$.feishu.marketProposal') IN (
 SELECT watch_id FROM personal_watch_proposals WHERE json_extract(body,'$.sources[0].recordId')=OLD.id);
 UPDATE personal_watch_proposals SET body=json_object('origin','personal','withdrawn',1)
 WHERE json_extract(body,'$.sources[0].recordId')=OLD.id;
 END;`);
// The audit row survives source deletion. It must never turn into a hand-authored plan.
export type ProposalSource={id:string;kind:'radar'|'quote'|'material'|'personal';symbol?:string;recordId?:string;recordHash?:string;title:string;asOf:string;text:string;url:string|null};
export type ProposalReason={label:string;text:string;sourceIds:string[]};
export type PersonalConstraint={field:string;value:number;quote:string};
export type MarketProposal={origin?:'market'|'personal';constraints?:PersonalConstraint[];watchId:string;createdAt:string;theme:string;checkRef:string;rules:Rules;reasons:ProposalReason[];sources:ProposalSource[]};
const digest=(check:Check)=>createHash('sha256').update(check.detail).update(check.payload).digest('hex');
export function storeMarketProposal(runId:string,check:Check|null,proposal:MarketProposal){
 exec('INSERT INTO personal_watch_proposals VALUES(?,?,?,?,?)',proposal.watchId,runId,check?.run_id??'',check?digest(check):'',JSON.stringify(proposal));
}
export function marketProposalValid(s:Scope,watchId:string){
 const row=one<{check_id:string;check_digest:string;owner:string;body:string}>(`SELECT p.check_id,p.check_digest,p.body,w.owner FROM personal_watch_proposals p
  JOIN personal_watches w ON w.id=p.watch_id WHERE p.watch_id=?`,watchId);
 if(!row)return true; // Existing manually authored watch; its caller checks its normal ownership.
 if(!permitted(s,true)||row.owner!==JSON.stringify([s.app,s.tenant,s.sender,s.chat,s.generation]))return false;
 if(!row.check_id){
  const body=JSON.parse(row.body) as Partial<MarketProposal>;
  const source=body.sources?.find(item=>item.kind==='personal');
  return body.origin==='personal'&&!!source&&personalInputValid(s,source);
 }
 const check=checkByRun(s,row.check_id);
 return !!check&&row.check_digest===digest(check);
}
export function readMarketProposal(s:Scope,watchId:string):MarketProposal|null{
 if(!permitted(s,true)||!marketProposalValid(s,watchId))return null;
 const row=one<{body:string}>('SELECT body FROM personal_watch_proposals WHERE watch_id=?',watchId);
 return row?JSON.parse(row.body) as MarketProposal:null;
}
export function proposalForRun(runId:string){return one<{watch_id:string}>('SELECT watch_id FROM personal_watch_proposals WHERE run_id=?',runId)?.watch_id;}
